jest.mock('../supabaseServerClient', () => ({ supabaseAdmin: { rpc: jest.fn() } }));

import { createHash } from 'crypto';
import { dispatchMarketingDelivery, type MarketingLedgerAdapter, type MarketingProvider } from '../marketingDeliveryLedger';

const content = { subject: 'Offline approved subject', textBody: 'Offline approved text', htmlBody: '<p>Offline approved text</p>', consentPromise: 'Offline consent promise' };
const contentSha256 = createHash('sha256').update(JSON.stringify({
  subject: content.subject, text: content.textBody, html: content.htmlBody, consentPromise: content.consentPromise,
})).digest('hex');

function ledger(overrides: Partial<MarketingLedgerAdapter> = {}) {
  const calls: string[] = [];
  const adapter: MarketingLedgerAdapter = {
    claim: async () => { calls.push('claim'); return true; },
    beginAttempt: async () => { calls.push('begin-persisted'); return {
      attemptId: 'attempt-1', idempotencyKey: 'fd-marketing-delivery-1-1',
      recipientEmail: 'person@example.test', topic: 'programOffers',
      stage: 'e1', contentVersion: 'e1-v1', contentSha256, ...content,
      providerAccountBindingRef: null, expectedSender: null, requestFingerprint: 'offline-fingerprint',
    }; },
    finishAttempt: async (_id, outcome) => { calls.push(`finish-${outcome}`); return true; },
    ...overrides,
  };
  return { adapter, calls };
}

describe('dispatchMarketingDelivery', () => {
  it('persists the attempt before the provider call and records acceptance truthfully', async () => {
    const { adapter, calls } = ledger();
    const provider: MarketingProvider = { send: async ({ idempotencyKey }) => {
      calls.push(`provider-${idempotencyKey}`);
      return { accepted: true, providerMessageId: 're_123' };
    } };

    const result = await dispatchMarketingDelivery('delivery-1', 'worker-1', adapter, provider);

    expect(result).toEqual({ status: 'provider_accepted', providerMessageId: 're_123' });
    expect(calls).toEqual(['claim', 'begin-persisted', 'provider-fd-marketing-delivery-1-1', 'finish-provider_accepted']);
  });

  it('does not call the provider when the final policy read denies the attempt', async () => {
    const { adapter, calls } = ledger({ beginAttempt: async () => { calls.push('denied'); return null; } });
    const provider: MarketingProvider = { send: async () => { calls.push('provider'); return { accepted: true, providerMessageId: 're_123' }; } };

    const result = await dispatchMarketingDelivery('delivery-1', 'worker-1', adapter, provider);

    expect(result).toEqual({ status: 'denied' });
    expect(calls).toEqual(['claim', 'denied']);
  });

  it('moves an unknown provider response to reconciliation without retrying', async () => {
    const { adapter, calls } = ledger();
    const provider: MarketingProvider = { send: async () => { calls.push('provider'); throw new Error('timeout'); } };

    const result = await dispatchMarketingDelivery('delivery-1', 'worker-1', adapter, provider);

    expect(result).toEqual({ status: 'reconcile_required' });
    expect(calls).toEqual(['claim', 'begin-persisted', 'provider', 'finish-reconcile_required']);
  });

  it('treats an error-shaped response as ambiguous after provider I/O', async () => {
    const { adapter, calls } = ledger();
    const provider: MarketingProvider = { send: async () => {
      calls.push('provider');
      return { accepted: false, errorCode: 'rate_limited' };
    } };
    await expect(dispatchMarketingDelivery('delivery-1', 'worker-1', adapter, provider))
      .resolves.toEqual({ status: 'reconcile_required' });
    expect(calls).toEqual(['claim', 'begin-persisted', 'provider', 'finish-reconcile_required']);
  });

  it('does not repeat provider I/O when recording its outcome is uncertain', async () => {
    const { adapter, calls } = ledger({ finishAttempt: async () => { calls.push('finish-unacknowledged'); return false; } });
    const provider: MarketingProvider = { send: async () => { calls.push('provider'); return { accepted: true, providerMessageId: 're_123' }; } };

    const result = await dispatchMarketingDelivery('delivery-1', 'worker-1', adapter, provider);

    expect(result).toEqual({ status: 'reconcile_required' });
    expect(calls.filter((call) => call === 'provider')).toHaveLength(1);
  });

  it('does not invoke the provider when the content payload digest differs from the approved digest', async () => {
    const { adapter, calls } = ledger({ beginAttempt: async () => ({
      attemptId: 'attempt-1', idempotencyKey: 'stable-key', recipientEmail: 'person@example.test', topic: 'nutritionInsights',
      stage: 'e2', contentVersion: 'e2-v1', contentSha256: '0'.repeat(64), ...content,
      providerAccountBindingRef: null, expectedSender: null, requestFingerprint: 'offline-fingerprint',
    }) });
    const provider: MarketingProvider = { send: async () => { calls.push('provider'); return { accepted: true, providerMessageId: 're_123' }; } };
    await expect(dispatchMarketingDelivery('delivery-1', 'worker-1', adapter, provider)).resolves.toEqual({ status: 'reconcile_required' });
    expect(calls).toEqual(['claim', 'finish-reconcile_required']);
  });
});
