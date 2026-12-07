import type { CostLine } from '@/lib/commercial/types';

const REQUIRED = ['processing', 'delivery', 'practitioner_replacement'] as const;

export interface ContributionReport {
  contributionCents: number | null;
  operatingMargin: null;
  missing: string[];
  usedCostIds: string[];
  limitation: string;
}

export function contributionReport(
  collectedCashCents: number | null,
  costs: CostLine[],
): ContributionReport {
  const missing: string[] = [];
  const usedCostIds: string[] = [];
  let subtract = 0;
  for (let index = 0; index < REQUIRED.length; index += 1) {
    const kind = REQUIRED[index];
    const row = latestGoverned(costs, kind);
    if (!row || row.amountCents == null) {
      missing.push(kind);
    } else {
      usedCostIds.push(row.id);
      subtract += row.amountCents;
    }
  }
  if (collectedCashCents == null) missing.push('collected_cash');
  if (missing.length > 0) {
    return {
      contributionCents: null,
      operatingMargin: null,
      missing,
      usedCostIds,
      limitation:
        'Contribution stays unavailable until stored collected cash and governed processing, delivery, and practitioner replacement costs are all present. It is not company operating margin.',
    };
  }
  return {
    contributionCents: (collectedCashCents as number) - subtract,
    operatingMargin: null,
    missing: [],
    usedCostIds,
    limitation:
      'Contribution subtracts the latest governed processing, delivery, and practitioner replacement amounts from stored collected cash. Affiliate Payout commission is not included. This number is not company operating margin.',
  };
}

function latestGoverned(costs: CostLine[], kind: CostLine['kind']): CostLine | null {
  let found: CostLine | null = null;
  for (let index = 0; index < costs.length; index += 1) {
    const cost = costs[index];
    if (cost.kind === kind && cost.source === 'governed_input' && cost.amountCents != null) found = cost;
  }
  return found;
}
