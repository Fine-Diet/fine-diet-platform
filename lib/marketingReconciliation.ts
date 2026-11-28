export type ReconciledMarketingOutcome = 'provider_accepted';

export interface MarketingReconciliationEvidence {
  attemptId: string;
  outcome: ReconciledMarketingOutcome;
  evidenceRef: string;
  evidenceSha256: string;
  providerMessageId?: string;
}

/** Structural comparison only; matching metadata is never acceptance authority. */
export interface MarketingReceiptStructure {
  providerEventId: string;
  providerMessageId: string;
  attemptId: string;
  sender: string;
  recipient: string;
  subject: string;
  contentSha256: string;
}

export function matchesMarketingReceiptStructure(input: {
  receipt: MarketingReceiptStructure;
  expected: { attemptId: string; providerMessageId?: string; sender?: string; recipient: string; subject: string; contentSha256: string };
}): boolean {
  const { receipt, expected } = input;
  return !!receipt.providerEventId && !!receipt.providerMessageId
    && receipt.attemptId === expected.attemptId
    && (!expected.providerMessageId || receipt.providerMessageId === expected.providerMessageId)
    && !!expected.sender && receipt.sender.toLowerCase() === expected.sender.toLowerCase()
    && receipt.recipient.toLowerCase() === expected.recipient.toLowerCase()
    && receipt.subject === expected.subject && receipt.contentSha256 === expected.contentSha256
    && /^[a-f0-9]{64}$/.test(receipt.contentSha256);
}

/** Interim hold: caller supplied evidence is never authoritative. */
export async function reconcileMarketingAttempt(_evidence: MarketingReconciliationEvidence): Promise<boolean> {
  return false;
}
