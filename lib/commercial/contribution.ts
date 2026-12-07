import type { CostLine } from '@/lib/commercial/types';

const REQUIRED = ['processing', 'delivery', 'practitioner_replacement'] as const;

export interface ContributionReport {
  /** Present only when cash and every required cost kind are stored. */
  contributionCents: number | null;
  /** Cash minus the required cost kinds that are stored. Null when cash or every required kind is missing. */
  partialContributionCents: number | null;
  operatingMargin: null;
  missing: string[];
  usedCostIds: string[];
  limitation: string;
}

export interface GovernedSum {
  cents: number | null;
  ids: string[];
}

/** Sum every governed amount of this kind. Row order does not change the total. */
export function sumGoverned(costs: CostLine[], kind: CostLine['kind']): GovernedSum {
  const ids: string[] = [];
  let cents = 0;
  for (let index = 0; index < costs.length; index += 1) {
    const cost = costs[index];
    if (cost.kind === kind && cost.source === 'governed_input' && cost.amountCents != null) {
      ids.push(cost.id);
      cents += cost.amountCents;
    }
  }
  ids.sort();
  return { cents: ids.length === 0 ? null : cents, ids };
}

export function contributionReport(
  collectedCashCents: number | null,
  costs: CostLine[],
): ContributionReport {
  const missing: string[] = [];
  const usedCostIds: string[] = [];
  let subtract = 0;
  let present = 0;
  for (let index = 0; index < REQUIRED.length; index += 1) {
    const kind = REQUIRED[index];
    const sum = sumGoverned(costs, kind);
    if (sum.cents == null) {
      missing.push(kind);
    } else {
      present += 1;
      subtract += sum.cents;
      for (let idIndex = 0; idIndex < sum.ids.length; idIndex += 1) usedCostIds.push(sum.ids[idIndex]);
    }
  }
  if (collectedCashCents == null) missing.push('collected_cash');
  const partialContributionCents = collectedCashCents == null || present === 0 ? null : collectedCashCents - subtract;
  if (missing.length > 0) {
    return {
      contributionCents: null,
      partialContributionCents,
      operatingMargin: null,
      missing,
      usedCostIds,
      limitation:
        'Fully reconciled contribution stays unavailable until stored cash and governed processing, delivery, and practitioner replacement costs are all present. Partial contribution subtracts only the required kinds that are stored. Neither number is company operating margin.',
    };
  }
  return {
    contributionCents: (collectedCashCents as number) - subtract,
    partialContributionCents,
    operatingMargin: null,
    missing: [],
    usedCostIds,
    limitation:
      'Fully reconciled contribution subtracts the sum of governed processing, delivery, and practitioner replacement amounts from stored cash. Every governed row in the period counts. Affiliate Payout commission is not included. This number is not company operating margin.',
  };
}
