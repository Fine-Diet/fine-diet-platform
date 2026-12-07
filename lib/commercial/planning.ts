import { ACCEPTED_PRICES, HISTORICAL_COST_ASSUMPTIONS, STRATEGIC_TARGETS } from '@/lib/commercial/acceptedStrategy';
import { roundMoney } from '@/lib/commercial/money';

/**
 * Formula engine for the commercial planning workbook.
 * Invalid rates, prices, or policy flags block every money result.
 * A valid rate outside a target band warns and still calculates.
 */

export interface PlanningAssumptions {
  trials: number;
  /** Ratio from 0 to 1. 35% is 0.35. 35 is invalid. */
  trialToPaid: number;
  annualShare: number;
  annualPrice: number;
  quarterlyPrice: number;
  /** Dollars taken off the first charge. Subtracted once, from cash. */
  discountPerPayer: number;
  processingRate: number;
  processingFixed: number;
  reserveRate: number;
  annualDelivery: number;
  quarterlyDelivery: number;
  trialCostEach: number;
  standardAnnualCommission: number;
  standardQuarterlyStageOne: number;
  standardQuarterlyStageTwo: number;
  quarterlyRenewalRate: number;
  annualRenewalRate: number;
  organicLabor: number;
  /** Shown separately. Never folded into contribution or called operating margin. */
  overhead: number;
  payoutFee: number;
  /** Excluded from contribution. Organic launch does not plan paid ads. */
  paidAds: number;
  /**
   * Month the cohort's first charge falls in the planning year.
   * 0 is the first month. A prepaid term that crosses into the next
   * calendar year stays entirely in the year of this charge date.
   */
  cohortStartMonth: number;
  baselineIncludedInPaid: boolean;
  baselineIncludedInTrial: boolean;
  quarterlyIsPrepaidRenewingTerm: boolean;
  acquisitionAllowanceCeiling: number;
}

export interface RenewalSchedule {
  firstRenewalUnits: number;
  firstRenewalCash: number;
  secondRenewalUnits: number;
  secondRenewalCash: number;
  thirdRenewalUnits: number;
  thirdRenewalCash: number;
  stageTwoCommission: number;
  laterCommission: number;
  year1Cash: number;
  year1Commission: number;
  year2AnnualRenewalCash: number;
  year2QuarterlyCash: number;
  year2Commission: number;
  fourQuarterComparison: number;
  /** Quarterly renewal charges. Cash is assigned by charge date, never prorated. */
  quarterlyCharges: QuarterlyRenewalCharge[];
}

export interface QuarterlyRenewalCharge {
  index: number;
  chargeMonth: number;
  calendarYear: 1 | 2 | 3;
  /** The three-month term includes a month in a later calendar year. The cash does not move. */
  billingPeriodCrossesCalendarYear: boolean;
  units: number;
  cash: number;
}

export interface PlanningSuccess {
  ok: true;
  blocked: false;
  warnings: string[];
  payers: number;
  annualUnits: number;
  quarterlyUnits: number;
  listCash: number;
  discountDollars: number;
  netCash: number;
  processing: number;
  reserve: number;
  delivery: number;
  trialCost: number;
  stageOneCommission: number;
  organicLabor: number;
  payoutFee: number;
  contribution: number;
  overhead: number;
  paidAdsExcluded: number;
  operatingMargin: null;
  caaAnnual: number;
  caaQuarterly: number;
  renewal: RenewalSchedule;
  display: {
    listCash: number;
    processing: number;
    reserve: number;
    contribution: number;
  };
}

export interface PlanningBlocked {
  ok: false;
  blocked: true;
  reasons: string[];
  warnings: string[];
  contribution: null;
  listCash: null;
  netCash: null;
  processing: null;
  reserve: null;
  payers: null;
  stageOneCommission: null;
  operatingMargin: null;
}

export type PlanningResult = PlanningSuccess | PlanningBlocked;

export function defaultPlanningAssumptions(): PlanningAssumptions {
  return {
    trials: 100,
    trialToPaid: 0.35,
    annualShare: 0.6,
    annualPrice: ACCEPTED_PRICES.annualPrepaidUsd,
    quarterlyPrice: ACCEPTED_PRICES.quarterlyPrepaidUsd,
    discountPerPayer: 0,
    processingRate: HISTORICAL_COST_ASSUMPTIONS.processingRate,
    processingFixed: HISTORICAL_COST_ASSUMPTIONS.processingFixedUsd,
    reserveRate: HISTORICAL_COST_ASSUMPTIONS.refundReserveRate,
    annualDelivery: HISTORICAL_COST_ASSUMPTIONS.annualDeliveryUsd,
    quarterlyDelivery: HISTORICAL_COST_ASSUMPTIONS.quarterlyDeliveryUsd,
    trialCostEach: HISTORICAL_COST_ASSUMPTIONS.trialExpenseUsd,
    standardAnnualCommission: 12,
    standardQuarterlyStageOne: 6,
    standardQuarterlyStageTwo: 6,
    quarterlyRenewalRate: STRATEGIC_TARGETS.firstQuarterlyRenewalMin,
    annualRenewalRate: 0.6,
    organicLabor: 0,
    overhead: 0,
    payoutFee: 0,
    paidAds: 0,
    cohortStartMonth: 0,
    baselineIncludedInPaid: true,
    baselineIncludedInTrial: false,
    quarterlyIsPrepaidRenewingTerm: true,
    acquisitionAllowanceCeiling: 24,
  };
}

function cents(value: number): number {
  return Math.round((value + Number.EPSILON) * 100);
}

/**
 * Seven quarterly renewals cover every charge that can fall inside a
 * two-year window when the cohort starts in month 0 through 11.
 * The billing period is [chargeMonth, chargeMonth + 3). Cash stays on the charge date.
 */
function quarterlyRenewalCharges(
  quarterlyUnits: number,
  renewalRate: number,
  price: number,
  cohortStartMonth: number,
): QuarterlyRenewalCharge[] {
  return Array.from({ length: 7 }, (_, offset) => {
    const index = offset + 1;
    const chargeMonth = cohortStartMonth + 3 * index;
    const units = quarterlyUnits * renewalRate ** index;
    return {
      index,
      chargeMonth,
      calendarYear: chargeMonth < 12 ? 1 : chargeMonth < 24 ? 2 : 3,
      billingPeriodCrossesCalendarYear: Math.floor(chargeMonth / 12) !== Math.floor((chargeMonth + 2) / 12),
      units,
      cash: units * price,
    };
  });
}

function isRate(value: number): boolean {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function isMoney(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

export function evaluatePlanning(input: PlanningAssumptions): PlanningResult {
  const reasons: string[] = [];
  const warnings: string[] = [];

  const rates: Array<[string, number]> = [
    ['Trial to paid', input.trialToPaid],
    ['Annual share', input.annualShare],
    ['Processing rate', input.processingRate],
    ['Reserve rate', input.reserveRate],
    ['Quarterly renewal rate', input.quarterlyRenewalRate],
    ['Annual renewal rate', input.annualRenewalRate],
  ];
  for (const [label, value] of rates) {
    if (!isRate(value)) {
      reasons.push(`${label} must be a percentage from 0% to 100% (a ratio from 0 to 1).`);
    }
  }

  const amounts: Array<[string, number]> = [
    ['Trials', input.trials],
    ['Annual price', input.annualPrice],
    ['Quarterly price', input.quarterlyPrice],
    ['Discount per payer', input.discountPerPayer],
    ['Processing fixed fee', input.processingFixed],
    ['Annual delivery', input.annualDelivery],
    ['Quarterly delivery', input.quarterlyDelivery],
    ['Trial expense', input.trialCostEach],
    ['Annual commission', input.standardAnnualCommission],
    ['Quarterly stage-one commission', input.standardQuarterlyStageOne],
    ['Quarterly stage-two commission', input.standardQuarterlyStageTwo],
    ['Organic labor', input.organicLabor],
    ['Overhead', input.overhead],
    ['Payout fee', input.payoutFee],
    ['Paid ads', input.paidAds],
    ['Acquisition allowance ceiling', input.acquisitionAllowanceCeiling],
  ];
  for (const [label, value] of amounts) {
    if (!isMoney(value)) reasons.push(`${label} must be a finite number of zero or more.`);
  }

  if (input.baselineIncludedInTrial) {
    reasons.push('The full 21-Day Baseline is excluded from the free trial. That assumption is invalid.');
  }
  if (!input.baselineIncludedInPaid) {
    reasons.push('The full 21-Day Baseline is included in the paid subscription. That assumption is required.');
  }
  if (!input.quarterlyIsPrepaidRenewingTerm) {
    reasons.push('Quarterly is a prepaid term that renews every three months, not an installment plan.');
  }
  if (!Number.isInteger(input.cohortStartMonth) || input.cohortStartMonth < 0 || input.cohortStartMonth > 11) {
    reasons.push('Cohort start month must be a whole number from 0 through 11.');
  }

  if (reasons.length > 0) {
    return {
      ok: false,
      blocked: true,
      reasons,
      warnings,
      contribution: null,
      listCash: null,
      netCash: null,
      processing: null,
      reserve: null,
      payers: null,
      stageOneCommission: null,
      operatingMargin: null,
    };
  }

  if (input.annualShare < STRATEGIC_TARGETS.annualShareMin) {
    warnings.push('Annual share is below the 60% target. The scenario still calculates.');
  }
  if (
    input.trialToPaid < STRATEGIC_TARGETS.trialToPaidMin ||
    input.trialToPaid > STRATEGIC_TARGETS.trialToPaidMax
  ) {
    warnings.push('Trial to paid is outside the 30–40% target band. The scenario still calculates.');
  }
  if (input.annualPrice !== ACCEPTED_PRICES.annualPrepaidUsd || input.quarterlyPrice !== ACCEPTED_PRICES.quarterlyPrepaidUsd) {
    warnings.push('A price differs from the accepted Nutrition OS pair. This is a scenario, not a live price.');
  }
  if (input.paidAds > 0) {
    warnings.push('Paid ads are outside the organic launch plan and are excluded from contribution.');
  }
  if (input.quarterlyRenewalRate < STRATEGIC_TARGETS.firstQuarterlyRenewalMin) {
    warnings.push('First quarterly renewal is below the 60% target.');
  }

  const payers = input.trials * input.trialToPaid;
  const annualUnits = payers * input.annualShare;
  const quarterlyUnits = payers - annualUnits;
  const caaAnnual = input.discountPerPayer + input.standardAnnualCommission;
  const caaQuarterly =
    input.discountPerPayer +
    input.standardQuarterlyStageOne +
    input.standardQuarterlyStageTwo;
  if (annualUnits > 0 && cents(input.discountPerPayer) > cents(input.annualPrice)) {
    reasons.push('Discount is larger than the annual first charge.');
  }
  if (quarterlyUnits > 0 && cents(input.discountPerPayer) > cents(input.quarterlyPrice)) {
    reasons.push('Discount is larger than the quarterly first charge.');
  }
  if (cents(caaAnnual) > cents(input.acquisitionAllowanceCeiling)) {
    reasons.push('Annual acquisition allowance is over the ceiling. Discount plus annual commission must fit.');
  }
  if (cents(caaQuarterly) > cents(input.acquisitionAllowanceCeiling)) {
    reasons.push('Quarterly acquisition allowance is over the ceiling. Discount plus both quarterly stages must fit.');
  }
  if (reasons.length > 0) {
    return {
      ok: false,
      blocked: true,
      reasons,
      warnings,
      contribution: null,
      listCash: null,
      netCash: null,
      processing: null,
      reserve: null,
      payers: null,
      stageOneCommission: null,
      operatingMargin: null,
    };
  }

  const listCash = annualUnits * input.annualPrice + quarterlyUnits * input.quarterlyPrice;
  const discountDollars = payers * input.discountPerPayer;
  const netCash = listCash - discountDollars;
  const processing = netCash * input.processingRate + payers * input.processingFixed;
  const reserve = netCash * input.reserveRate;
  const delivery = annualUnits * input.annualDelivery + quarterlyUnits * input.quarterlyDelivery;
  const trialCost = input.trials * input.trialCostEach;
  const stageOneCommission =
    annualUnits * input.standardAnnualCommission +
    quarterlyUnits * input.standardQuarterlyStageOne;
  const contribution =
    netCash -
    processing -
    reserve -
    delivery -
    trialCost -
    stageOneCommission -
    input.organicLabor -
    input.payoutFee;

  const quarterlyCharges = quarterlyRenewalCharges(
    quarterlyUnits,
    input.quarterlyRenewalRate,
    input.quarterlyPrice,
    input.cohortStartMonth,
  );
  const first = quarterlyCharges[0];
  const second = quarterlyCharges[1];
  const third = quarterlyCharges[2];
  const year1RenewalCash = quarterlyCharges
    .filter((charge) => charge.calendarYear === 1)
    .reduce((sum, charge) => sum + charge.cash, 0);
  const year2QuarterlyCash = quarterlyCharges
    .filter((charge) => charge.calendarYear === 2)
    .reduce((sum, charge) => sum + charge.cash, 0);
  const stageTwoCommission = first.units * input.standardQuarterlyStageTwo;
  const laterCommission = 0;
  const year1Cash = netCash + year1RenewalCash;
  const stageTwoInYear1 = first.calendarYear === 1 ? stageTwoCommission : 0;
  const year1Commission = stageOneCommission + stageTwoInYear1;
  const year2AnnualChargeMonth = input.cohortStartMonth + 12;
  const year2AnnualRenewalCash =
    year2AnnualChargeMonth < 24 ? annualUnits * input.annualRenewalRate * input.annualPrice : 0;
  const year2Commission = first.calendarYear === 2 ? stageTwoCommission : 0;

  return {
    ok: true,
    blocked: false,
    warnings,
    payers,
    annualUnits,
    quarterlyUnits,
    listCash,
    discountDollars,
    netCash,
    processing,
    reserve,
    delivery,
    trialCost,
    stageOneCommission,
    organicLabor: input.organicLabor,
    payoutFee: input.payoutFee,
    contribution,
    overhead: input.overhead,
    paidAdsExcluded: input.paidAds,
    operatingMargin: null,
    caaAnnual,
    caaQuarterly,
    renewal: {
      firstRenewalUnits: first.units,
      firstRenewalCash: first.cash,
      secondRenewalUnits: second.units,
      secondRenewalCash: second.cash,
      thirdRenewalUnits: third.units,
      thirdRenewalCash: third.cash,
      stageTwoCommission,
      laterCommission,
      year1Cash,
      year1Commission,
      year2AnnualRenewalCash,
      year2QuarterlyCash,
      year2Commission,
      fourQuarterComparison: input.quarterlyPrice * 4,
      quarterlyCharges,
    },
    display: {
      listCash: roundMoney(listCash),
      processing: roundMoney(processing),
      reserve: roundMoney(reserve),
      contribution: roundMoney(contribution),
    },
  };
}
