/**
 * Accepted Nutrition OS commercial strategy (Pricing & Offer Architecture v6,
 * sections 7–10, plus the Pass 1 amendment that the full 21-Day Baseline is a
 * paid membership benefit).
 *
 * These figures authorize planning and registry labels. They are not live
 * prices, not Stripe price IDs, and not permission to seed `offers` or
 * `price_options`.
 */

export const REPORTING_ZONE = 'America/Chicago' as const;

export const NUTRITION_OS_OFFER_KEY = 'nutrition-os';

export const ACCEPTED_PRICES = {
  annualPrepaidUsd: 79.99,
  quarterlyPrepaidUsd: 29.99,
  trialDays: 14,
  /** Held. Not a launch price option. */
  monthlyHeldUsd: 9.99,
} as const;

export const BASELINE_ENTITLEMENT_KEY = 'nutrition-os:baseline-21';
export const MEMBERSHIP_ENTITLEMENT_KEY = 'nutrition-os:membership';

/** Fixed cents from the accepted affiliate rules. Not a percent of a receipt. */
export const COMMISSION_RULES = {
  standardAnnualCents: 1200,
  preferredAnnualCents: 1600,
  standardQuarterlyStageCents: 600,
  preferredQuarterlyStageCents: 800,
  /** Combined first-payment discount + cumulative commission. A ceiling, not a target. */
  acquisitionAllowanceCeilingUsd: 24,
} as const;

/**
 * Historical planning assumptions. Labeled as assumptions everywhere they
 * appear. They are not verified processor rates or actual costs.
 */
export const HISTORICAL_COST_ASSUMPTIONS = {
  processingRate: 0.036,
  processingFixedUsd: 0.3,
  refundReserveRate: 0.03,
  annualDeliveryUsd: 30,
  quarterlyDeliveryUsd: 7.5,
  trialExpenseUsd: 1,
} as const;

export const STRATEGIC_TARGETS = {
  payingCustomersMin: 100,
  payingCustomersMax: 300,
  trialToPaidMin: 0.3,
  trialToPaidMax: 0.4,
  annualShareMin: 0.6,
  firstQuarterlyRenewalMin: 0.6,
  refundRateMax: 0.05,
  /** Company-wide target. Not computed from first-period contribution. */
  operatingMarginTarget: 0.4,
} as const;

export const LIVE_PRICE_ACTIVATION_AUTHORIZED = false;
