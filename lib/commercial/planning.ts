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
    baselineIncludedInPaid: true,
    baselineIncludedInTrial: false,
    quarterlyIsPrepaidRenewingTerm: true,
    acquisitionAllowanceCeiling: 24,
  };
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

  const caaAnnual = input.discountPerPayer + input.standardAnnualCommission;
  const caaQuarterly =
    input.discountPerPayer +
    input.standardQuarterlyStageOne +
    input.standardQuarterlyStageTwo;
  if (caaAnnual > input.acquisitionAllowanceCeiling) {
    warnings.push('Annual acquisition allowance is over the $24 ceiling.');
  }
  if (caaQuarterly > input.acquisitionAllowanceCeiling) {
    warnings.push('Quarterly acquisition allowance is over the $24 ceiling.');
  }

  const firstRenewalUnits = quarterlyUnits * input.quarterlyRenewalRate;
  const firstRenewalCash = firstRenewalUnits * input.quarterlyPrice;
  const secondRenewalUnits = firstRenewalUnits * input.quarterlyRenewalRate;
  const secondRenewalCash = secondRenewalUnits * input.quarterlyPrice;
  const thirdRenewalUnits = secondRenewalUnits * input.quarterlyRenewalRate;
  const thirdRenewalCash = thirdRenewalUnits * input.quarterlyPrice;
  const stageTwoCommission = firstRenewalUnits * input.standardQuarterlyStageTwo;
  const laterCommission = 0;
  const year1Cash = netCash + firstRenewalCash + secondRenewalCash + thirdRenewalCash;
  const year1Commission = stageOneCommission + stageTwoCommission;
  const year2AnnualRenewalCash = annualUnits * input.annualRenewalRate * input.annualPrice;
  const year2QuarterlyCash = thirdRenewalUnits * input.quarterlyRenewalRate * input.quarterlyPrice;
  const year2Commission = 0;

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
      firstRenewalUnits,
      firstRenewalCash,
      secondRenewalUnits,
      secondRenewalCash,
      thirdRenewalUnits,
      thirdRenewalCash,
      stageTwoCommission,
      laterCommission,
      year1Cash,
      year1Commission,
      year2AnnualRenewalCash,
      year2QuarterlyCash,
      year2Commission,
      fourQuarterComparison: input.quarterlyPrice * 4,
    },
    display: {
      listCash: roundMoney(listCash),
      processing: roundMoney(processing),
      reserve: roundMoney(reserve),
      contribution: roundMoney(contribution),
    },
  };
}
