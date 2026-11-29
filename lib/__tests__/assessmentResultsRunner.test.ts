import { readFileSync } from 'node:fs';
import path from 'node:path';
import { dispatchReadyAssessmentResults, type AssessmentDispatchDeps } from '../assessmentResultsRunner';
import type { AssessmentResultsRow } from '../assessmentResultsDispatch';
import { ASSESSMENT_RESULTS_TARGET, SERVER_OWNED_ASSESSMENT_WEBHOOK } from '../serverOwnedEmail';

const row: AssessmentResultsRow = {
  id: '22222222-2222-4222-8222-222222222222',
  target: ASSESSMENT_RESULTS_TARGET,
  webhook_url: SERVER_OWNED_ASSESSMENT_WEBHOOK,
  payload: {
    email: 'person@example.com',
    subject: 'Your Gut Check results are ready',
    text: 'Ready. This message does not include your results.',
  },
};

function deps(overrides: Partial<AssessmentDispatchDeps> = {}): AssessmentDispatchDeps {
  return {
    production: true,
    readControl: async () => ({ mode: 'live', assessment_results_after: '2026-11-28T00:00:00.000Z' }),
    claim: async () => [row],
    suppressionFor: async () => 'send',
    markSending: async () => true,
    markSent: async () => true,
    markTerminal: async () => true,
    request: jest.fn(async () => new Response(JSON.stringify({ id: 're_msg_2' }), { status: 200 })) as unknown as typeof fetch,
    ...overrides,
  };
}

describe('dispatchReadyAssessmentResults', () => {
  const prior = process.env.RESEND_API_KEY;
  beforeEach(() => { process.env.RESEND_API_KEY = 'test-key'; });
  afterAll(() => { process.env.RESEND_API_KEY = prior; });

  it('does not claim outside production, while control is off, or before the activation boundary', async () => {
    const claim = jest.fn(async () => [row]);
    expect((await dispatchReadyAssessmentResults(deps({ production: false, claim }))).wrongEnv).toBe(true);
    expect((await dispatchReadyAssessmentResults(deps({
      claim, readControl: async () => ({ mode: 'off', assessment_results_after: '2026-11-28T00:00:00.000Z' }),
    }))).inactive).toBe(true);
    expect((await dispatchReadyAssessmentResults(deps({
      claim, readControl: async () => ({ mode: 'live', assessment_results_after: null }),
    }))).inactive).toBe(true);
    expect((await dispatchReadyAssessmentResults(deps({ claim, readControl: async () => null }))).inactive).toBe(true);
    expect((await dispatchReadyAssessmentResults(deps({
      claim, readControl: async () => ({ mode: 'live', assessment_results_after: '2026-11-28T00:00:00.000Z', assessment_results_paused: true }),
    }))).inactive).toBe(true);
    expect(claim).not.toHaveBeenCalled();
  });

  it('claims at most one live row and records a provider receipt', async () => {
    const claim = jest.fn(async () => [row]);
    const markSent = jest.fn(async () => true);
    const summary = await dispatchReadyAssessmentResults(deps({ claim, markSent }));
    expect(claim).toHaveBeenCalledWith(expect.any(String), 1);
    expect(summary).toMatchObject({ processed: 1, sent: 1, failed: 0, errors: [] });
    expect(markSent).toHaveBeenCalledWith(row, expect.any(String), 're_msg_2');
  });

  it('keeps the legacy claim predicate and does not replace it', () => {
    const root = path.join(__dirname, '../..');
    const legacy = readFileSync(path.join(root, 'supabase/migrations/20261116190000_gate3b_marketing_delivery_ledger.sql'), 'utf8');
    const added = readFileSync(path.join(root, 'supabase/migrations/20261128234500_server_owned_assessment_results_claim.sql'), 'utf8');
    expect(legacy).toContain("target = 'n8n_email_capture'");
    expect(added).not.toContain('CREATE OR REPLACE FUNCTION public.claim_assessment_webhook_outbox');
    expect(added).toContain('claim_server_owned_assessment_results');
    expect(added).toContain("v_target text := 'resend_assessment_results'");
  });
});
