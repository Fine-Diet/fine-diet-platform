import { matchesMarketingReceiptStructure, reconcileMarketingAttempt } from '../marketingReconciliation';

describe('fail-closed marketing reconciliation hold', () => {
  it('denies fake and caller-asserted evidence without invoking an RPC', async () => {
    await expect(reconcileMarketingAttempt({
      attemptId: 'attempt-1', outcome: 'provider_accepted', evidenceRef: 'provider-event/123',
      evidenceSha256: 'a'.repeat(64), providerMessageId: 'invented-receipt',
    })).resolves.toBe(false);
  });

  it('compares receipt structure without treating matching metadata as authority', async () => {
    const receipt = {
      providerEventId: 'evt-1', providerMessageId: 're-1', attemptId: 'attempt-1',
      sender: 'sender@myfinediet.com', recipient: 'person@example.test', subject: 'subject',
      contentSha256: 'a'.repeat(64),
    };
    const expected = { attemptId: 'attempt-1', providerMessageId: 're-1', sender: 'sender@myfinediet.com',
      recipient: 'person@example.test', subject: 'subject', contentSha256: 'a'.repeat(64) };
    expect(matchesMarketingReceiptStructure({ receipt, expected })).toBe(true);
    expect(await reconcileMarketingAttempt({
      attemptId: 'attempt-1', outcome: 'provider_accepted', evidenceRef: 'evt-1',
      evidenceSha256: 'a'.repeat(64), providerMessageId: 're-1',
    })).toBe(false);
    expect(matchesMarketingReceiptStructure({ receipt: { ...receipt, attemptId: 'other' }, expected })).toBe(false);
    expect(matchesMarketingReceiptStructure({ receipt: { ...receipt, sender: 'spoof@myfinediet.com' }, expected })).toBe(false);
    expect(matchesMarketingReceiptStructure({ receipt: { ...receipt, recipient: 'other@example.test' }, expected })).toBe(false);
    expect(matchesMarketingReceiptStructure({ receipt: { ...receipt, subject: 'other' }, expected })).toBe(false);
    expect(matchesMarketingReceiptStructure({ receipt: { ...receipt, contentSha256: 'b'.repeat(64) }, expected })).toBe(false);
  });
});
