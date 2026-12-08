/**
 * Sales reconciliation over checkout sessions and stored amount facts.
 * Missing amounts stay missing. List prices are never used as cash.
 * Amounts count only for the checkout sessions the caller already filtered,
 * and only when the amount itself falls in the same period.
 */

import { inPeriod, type PeriodFilter } from '@/lib/commercial/reportingPeriod';

export interface CheckoutFact {
  id: string;
  sessionId: string;
  eventType: 'checkout_started' | 'checkout_completed' | 'checkout_failed';
  occurredAt: string;
  offerKey: string | null;
  priceOptionKey: string | null;
  acquisitionSource: 'organic' | 'direct' | 'email' | 'social' | 'affiliate' | 'unknown';
  accessChannel: 'web' | 'native' | 'ai_agent' | 'unknown';
  placement: string | null;
  journey: 'direct' | 'assisted' | 'unknown';
}

export interface AmountFact {
  id: string;
  stripeObjectId: string;
  checkoutSessionId: string | null;
  kind: 'charge' | 'refund' | 'dispute';
  amountCents: number;
  currency: 'usd';
  occurredAt: string;
  /** Only a stored ledger row counts. Presentation prices do not. */
  source: 'stripe_amount_ledger';
}

export interface ReconciliationResult {
  startedSessions: number;
  completedSessions: number;
  failedSessions: number;
  /** completed ÷ started. Not a visitor conversion rate. */
  completionRatio: number | null;
  confirmedChargeCents: number;
  /** Null when no refund fact is stored. An empty list is not a measured zero. */
  confirmedRefundCents: number | null;
  /** Null when no dispute fact is stored. */
  confirmedDisputeCents: number | null;
  /** Null when any completed session has no charge fact. Never a sum of list prices. */
  collectedCashCents: number | null;
  unreconciledCompletedSessions: string[];
  duplicateCompletedEventsIgnored: number;
  usesListPrice: false;
  currency: 'usd' | null;
}

export interface MissingCommercialTransactions {
  /** Completed sessions in the filter with no charge fact in the same period. */
  completedWithoutCharge: string[];
  /** Amount facts in the period whose checkout session is not in the filter. */
  amountsWithoutCheckout: string[];
}

/** Charges and completed sessions that do not meet. A missing side is not zero. */
export function missingCommercialTransactions(
  checkouts: CheckoutFact[],
  amounts: AmountFact[],
  period: PeriodFilter = {},
): MissingCommercialTransactions {
  const sessionIds = new Set(checkouts.map((row) => row.sessionId));
  const completed = new Set(
    checkouts.filter((row) => row.eventType === 'checkout_completed').map((row) => row.sessionId),
  );
  const scopedAmounts = amounts.filter((row) => inPeriod(row.occurredAt, period));
  const charged = new Set<string>();
  const amountsWithoutCheckout: string[] = [];
  for (let index = 0; index < scopedAmounts.length; index += 1) {
    const amount = scopedAmounts[index];
    if (amount.kind === 'charge' && amount.checkoutSessionId && sessionIds.has(amount.checkoutSessionId)) {
      charged.add(amount.checkoutSessionId);
    }
    if (!amount.checkoutSessionId || !sessionIds.has(amount.checkoutSessionId)) {
      amountsWithoutCheckout.push(amount.stripeObjectId);
    }
  }
  const completedWithoutCharge: string[] = [];
  completed.forEach((sessionId) => {
    if (!charged.has(sessionId)) completedWithoutCharge.push(sessionId);
  });
  completedWithoutCharge.sort();
  amountsWithoutCheckout.sort();
  return { completedWithoutCharge, amountsWithoutCheckout };
}

export function reconcileCheckout(
  checkouts: CheckoutFact[],
  amounts: AmountFact[],
  period: PeriodFilter = {},
): ReconciliationResult {
  const sessionIds = new Set(checkouts.map((row) => row.sessionId));
  const scopedAmounts = amounts.filter((row) => {
    if (!row.checkoutSessionId || !sessionIds.has(row.checkoutSessionId)) return false;
    return inPeriod(row.occurredAt, period);
  });
  const byType = (type: CheckoutFact['eventType']) =>
    new Set(checkouts.filter((row) => row.eventType === type).map((row) => row.sessionId));

  const started = byType('checkout_started');
  const completed = byType('checkout_completed');
  const failed = byType('checkout_failed');
  const completedEvents = checkouts.filter((row) => row.eventType === 'checkout_completed');

  const charges = scopedAmounts.filter((row) => row.kind === 'charge' && row.source === 'stripe_amount_ledger');
  const chargeBySession = new Map<string, number>();
  for (const charge of charges) {
    if (!charge.checkoutSessionId) continue;
    chargeBySession.set(
      charge.checkoutSessionId,
      (chargeBySession.get(charge.checkoutSessionId) ?? 0) + charge.amountCents,
    );
  }

  const unreconciled: string[] = [];
  let confirmed = 0;
  for (const sessionId of Array.from(completed)) {
    const amount = chargeBySession.get(sessionId);
    if (amount == null) unreconciled.push(sessionId);
    else confirmed += amount;
  }
  unreconciled.sort();

  const sumKind = (kind: AmountFact['kind']) => {
    const rows = scopedAmounts.filter((row) => row.kind === kind && row.source === 'stripe_amount_ledger');
    if (rows.length === 0) return null;
    return rows.reduce((sum, row) => sum + row.amountCents, 0);
  };

  return {
    startedSessions: started.size,
    completedSessions: completed.size,
    failedSessions: failed.size,
    completionRatio: started.size === 0 ? null : completed.size / started.size,
    confirmedChargeCents: confirmed,
    confirmedRefundCents: sumKind('refund'),
    confirmedDisputeCents: sumKind('dispute'),
    collectedCashCents: unreconciled.length === 0 && completed.size > 0 ? confirmed : null,
    unreconciledCompletedSessions: unreconciled,
    duplicateCompletedEventsIgnored: completedEvents.length - completed.size,
    usesListPrice: false,
    currency: amounts.length > 0 ? 'usd' : null,
  };
}

export interface LedgerProjection {
  source: 'affiliate_payout_ledger';
  contractPresent: boolean;
  owedCents: number | null;
  paidCents: number | null;
  state: 'pending' | 'qualified' | 'payable' | 'paid' | null;
}

export interface CommissionVisibility {
  owedCents: number | null;
  paidCents: number | null;
  state: LedgerProjection['state'] | null;
  source: 'affiliate_payout_ledger' | 'unavailable';
  payoutExecution: 'not_in_this_workspace';
}

/** Owed and paid stay blank unless Affiliate Payout has supplied a real contract. */
export function commissionVisibility(projection: LedgerProjection | null): CommissionVisibility {
  if (!projection || projection.source !== 'affiliate_payout_ledger' || !projection.contractPresent) {
    return {
      owedCents: null,
      paidCents: null,
      state: null,
      source: 'unavailable',
      payoutExecution: 'not_in_this_workspace',
    };
  }
  return {
    owedCents: projection.owedCents,
    paidCents: projection.paidCents,
    state: projection.state,
    source: 'affiliate_payout_ledger',
    payoutExecution: 'not_in_this_workspace',
  };
}
