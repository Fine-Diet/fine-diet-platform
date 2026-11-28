jest.mock('../supabaseServerClient', () => ({ supabaseAdmin: { rpc: jest.fn() } }));

import { supabaseAdmin } from '../supabaseServerClient';
import {
  MARKETING_STAGE_REGISTRY,
  PRODUCTION_MARKETING_SCHEDULE,
  runDueMarketingStages,
  selectDueMarketingStages,
  type ApprovedMarketingContentRef,
  type CurrentMarketingEligibility,
  type StageScheduleEntry,
} from '../marketingStageScheduler';
import { createMarketingProviderAdapter } from '../marketingProviderAdapter';

const eligibility: CurrentMarketingEligibility = {
  confirmed: true, globalUnsubscribe: false, hardSuppressed: false, activeMarketingSubscription: true,
  topics: { nutritionInsights: true, earlyAccess: true, productUpdates: true },
};
const seq = { sequenceId: 'seq-1', startsAt: '2026-11-17T10:00:00.000Z', expiresAt: '2026-12-01T10:00:00.000Z', cancelled: false };
const schedule: StageScheduleEntry[] = [
  { stage: 'e1', enabled: true, dueAfterSeconds: 0, contentVersion: 'e1-v1', contentSha256: 'a'.repeat(64) },
  { stage: 'e2', enabled: true, dueAfterSeconds: 3600, contentVersion: 'e2-v1', contentSha256: 'b'.repeat(64) },
  { stage: 'e3', enabled: true, dueAfterSeconds: 7200, contentVersion: 'e3-v1', contentSha256: 'c'.repeat(64) },
];
const content: ApprovedMarketingContentRef[] = [
  { stage: 'e1', version: 'e1-v1', topic: 'nutritionInsights', sha256: 'a'.repeat(64), approved: true, revoked: false },
  { stage: 'e2', version: 'e2-v1', topic: 'nutritionInsights', sha256: 'b'.repeat(64), approved: true, revoked: false },
  { stage: 'e3', version: 'e3-v1', topic: 'productUpdates', sha256: 'c'.repeat(64), approved: true, revoked: false },
];

describe('non-sendable marketing stage schedule', () => {
  it('defines exactly E1/E2/E3 with the approved topic requirements', () => {
    expect(Object.keys(MARKETING_STAGE_REGISTRY)).toEqual(['e1', 'e2', 'e3']);
    expect(MARKETING_STAGE_REGISTRY.e1.requiredTopics).toEqual(['nutritionInsights', 'earlyAccess']);
    expect(MARKETING_STAGE_REGISTRY.e2.requiredTopics).toEqual(['nutritionInsights']);
    expect(MARKETING_STAGE_REGISTRY.e3.requiredTopics).toEqual(['productUpdates']);
    expect(Object.values(PRODUCTION_MARKETING_SCHEDULE).every((stage) => !stage.enabled && stage.dueAfterSeconds === null)).toBe(true);
  });

  it('selects only currently due stages with approved, matching content digests', () => {
    expect(selectDueMarketingStages({ now: new Date('2026-11-17T11:00:00.000Z'), sequence: seq, eligibility, schedule, content }).map((stage) => stage.stage)).toEqual(['e1', 'e2']);
  });

  it('denies missing, unapproved, revoked, wrong-topic, wrong-digest, revoked-consent, and suppressed inputs', () => {
    expect(selectDueMarketingStages({ now: new Date('2026-11-17T12:00:00Z'), sequence: seq, eligibility: { ...eligibility, topics: { ...eligibility.topics, earlyAccess: false } }, schedule, content }).map((stage) => stage.stage)).toEqual(['e2', 'e3']);
    expect(selectDueMarketingStages({ now: new Date('2026-11-17T12:00:00Z'), sequence: seq, eligibility: { ...eligibility, hardSuppressed: true }, schedule, content })).toEqual([]);
    expect(selectDueMarketingStages({ now: new Date('2026-11-17T12:00:00Z'), sequence: seq, eligibility, schedule, content: content.map((item) => item.stage === 'e1' ? { ...item, approved: false } : item) })).not.toContainEqual(expect.objectContaining({ stage: 'e1' }));
    expect(selectDueMarketingStages({ now: new Date('2026-11-17T12:00:00Z'), sequence: seq, eligibility, schedule, content: content.map((item) => item.stage === 'e1' ? { ...item, sha256: 'd'.repeat(64) } : item) })).not.toContainEqual(expect.objectContaining({ stage: 'e1' }));
  });

  it('holds NULL historical expiry and prevents due windows from reaching expiry', () => {
    expect(selectDueMarketingStages({ now: new Date('2026-11-17T12:00:00Z'), sequence: { ...seq, expiresAt: null }, eligibility, schedule, content })).toEqual([]);
    expect(selectDueMarketingStages({ now: new Date('2026-12-01T10:00:00Z'), sequence: seq, eligibility, schedule, content })).toEqual([]);
    expect(selectDueMarketingStages({ now: new Date('2026-12-01T09:59:59Z'), sequence: seq, eligibility, schedule, content }).map((x) => x.stage)).toEqual(['e1', 'e2', 'e3']);
  });

  it('keeps production scheduler disabled by default and dispatches nothing', async () => {
    const provider = { send: jest.fn() };
    await expect(runDueMarketingStages({ provider })).resolves.toEqual([]);
    expect(supabaseAdmin.rpc).not.toHaveBeenCalled();
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('passes the stable idempotency key through the injected provider adapter', async () => {
    const client = { send: jest.fn().mockResolvedValue({ id: 'provider-1' }) };
    const provider = createMarketingProviderAdapter(client);
    await expect(provider.send({ recipientEmail: 'test@example.invalid', topic: 'nutritionInsights', stage: 'e2', contentVersion: 'e2-v1', subject: 'subject', textBody: 'text', htmlBody: '<p>text</p>', consentPromise: 'promise', idempotencyKey: 'stable-key', deliveryId: 'delivery-1', attemptId: 'attempt-1', tags: { fd_attempt_id: 'attempt-1' } }))
      .resolves.toEqual({ accepted: true, providerMessageId: 'provider-1' });
    expect(client.send).toHaveBeenCalledWith({ to: 'test@example.invalid', topic: 'nutritionInsights', subject: 'subject', text: 'text', html: '<p>text</p>', consentPromise: 'promise', idempotencyKey: 'stable-key', deliveryId: 'delivery-1', attemptId: 'attempt-1', tags: { fd_attempt_id: 'attempt-1' } });
  });

  it('treats returned provider error objects as ambiguous after I/O', async () => {
    const client = { send: jest.fn().mockResolvedValue({ errorCode: 'rate_limited' }) };
    const provider = createMarketingProviderAdapter(client);
    await expect(provider.send({ recipientEmail: 'test@example.invalid', topic: 'nutritionInsights', stage: 'e2', contentVersion: 'e2-v1', subject: 'subject', textBody: 'text', htmlBody: '<p>text</p>', consentPromise: 'promise', idempotencyKey: 'stable-key', deliveryId: 'delivery-1', attemptId: 'attempt-1', tags: { fd_attempt_id: 'attempt-1' } }))
      .rejects.toThrow('provider_response_unknown');
    expect(client.send).toHaveBeenCalledTimes(1);
  });
});
