import { contributionReport } from '@/lib/commercial/contribution';
import { inPeriod, type PeriodFilter } from '@/lib/commercial/reportingPeriod';
import { reconcileCheckout } from '@/lib/commercial/reconciliation';
import { buildTrafficReport, type TrafficFilters } from '@/lib/commercial/traffic';
import type { CommercialState, CostLine, KpiTarget } from '@/lib/commercial/types';

export type ReportState = 'measured' | 'measured_zero' | 'no_records' | 'unavailable' | 'not_instrumented';

export const MEASURED_METRICS = [
  'checkout_completion',
  'renewal_rate',
  'collected_cash_cents',
  'refund_rate',
  'practitioner_replacement_cents',
] as const;

export type MeasuredMetricKey = (typeof MEASURED_METRICS)[number];

export interface IntelligenceRow {
  topic: string;
  state: ReportState;
  value: number | null;
  source: string;
  writer: string;
  limitation: string;
}

export interface OfferIntelligence {
  offerKey: string;
  name: string;
  started: number | null;
  completed: number | null;
  completionRatio: number | null;
  chargeCents: number | null;
  refundCents: number | null;
  disputeCents: number | null;
  collectedCashCents: number | null;
  renewalRate: number | null;
  landingConversion: number | null;
  contributionCents: null;
  contributionReason: string;
}

export interface TargetActual {
  offerKey: string;
  targetId: string;
  version: number;
  label: string;
  comparator: KpiTarget['comparator'];
  low: number | null;
  high: number | null;
  unit: KpiTarget['unit'];
  actual: number | null;
  actualSource: string | null;
  met: boolean | null;
}

export interface CommercialIntelligence {
  zone: 'America/Chicago';
  periodLabel: string;
  rows: IntelligenceRow[];
  offers: OfferIntelligence[];
  attribution: Array<{ source: string; started: number; completed: number }>;
  partnerAttribution: null;
  partnerAttributionReason: string;
  comparisons: TargetActual[];
}

const CHECKOUT_WRITER = 'Commercial checkout facts written by the commercial store';
const AMOUNT_WRITER = 'Commercial amount ledger. Not inferred from list price or Stripe payloads.';
const RENEWAL_WRITER = 'Stored renewal facts only';
const COST_WRITER = 'Governed cost inputs entered in the commercial workspace';
const VIEW_WRITER = 'commercial_page_views. This is not public site traffic.';
const ASSESSMENT_WRITER = 'Commercial assessment observations. Answers are not stored here.';

export function buildCommercialIntelligence(
  state: CommercialState,
  filters: TrafficFilters,
): CommercialIntelligence {
  const period = { from: filters.from, to: filters.to };
  const traffic = buildTrafficReport(state.checkouts, state.pageViews, state.landings, state.assessments, filters);
  const reconciliation = reconcileCheckout(
    state.checkouts.filter(
      (row) => matchesOffer(row.offerKey, filters.offerKey) && inPeriod(row.occurredAt, filters),
    ),
    state.amounts,
    filters,
  );
  const scopedTraffic = buildTrafficReport(
    state.checkouts.filter((row) => matchesOffer(row.offerKey, filters.offerKey)),
    state.pageViews,
    state.landings,
    state.assessments,
    filters,
  );
  const costs = costsInPeriod(state.costs, period);
  const contribution = contributionReport(reconciliation.collectedCashCents, costs);
  const practitioner = latestGoverned(costs, 'practitioner_replacement');
  const renewals = state.renewals.filter((row) => {
    if (filters.offerKey && row.offerKey !== filters.offerKey) return false;
    return dayInPeriod(row.termStartedAt, period);
  });
  const rows: IntelligenceRow[] = [
    {
      topic: 'Site visits',
      state: 'not_instrumented',
      value: null,
      source: 'No public page-view writer',
      writer: 'No page-view writer was found in checkout',
      limitation: 'commercial_page_views is not site traffic. A blank is not zero visits.',
    },
    countRow(
      'Checkout started',
      scopedTraffic.started,
      state.checkouts.length > 0,
      'public.commercial_checkout_facts',
      CHECKOUT_WRITER,
      'Distinct session ids with checkout_started in the period. Not a visitor count.',
    ),
    countRow(
      'Checkout completed',
      scopedTraffic.completed,
      state.checkouts.length > 0,
      'public.commercial_checkout_facts',
      CHECKOUT_WRITER,
      'Distinct session ids with checkout_completed. Retries are not extra sales.',
    ),
    ratioRow(
      'Checkout completion',
      scopedTraffic.completionRatio,
      scopedTraffic.started > 0,
      'public.commercial_checkout_facts',
      CHECKOUT_WRITER,
      'Completed divided by started. This is not a visitor conversion rate.',
    ),
    landingRow(traffic),
    assessmentRow(traffic),
    moneyRow('Charges', reconciliation.confirmedChargeCents, reconciliation.completedSessions > 0 && reconciliation.unreconciledCompletedSessions.length === 0, state.amounts.some((row) => row.kind === 'charge'), 'kind = charge', 'Confirmed charges for completed sessions in the period.'),
    moneyRow('Refunds', reconciliation.confirmedRefundCents, reconciliation.confirmedRefundCents != null, state.amounts.some((row) => row.kind === 'refund'), 'kind = refund', 'No refund fact in this period is not a measured zero.'),
    moneyRow('Disputes', reconciliation.confirmedDisputeCents, reconciliation.confirmedDisputeCents != null, state.amounts.some((row) => row.kind === 'dispute'), 'kind = dispute', 'No dispute fact in this period is not a measured zero.'),
    moneyRow('Collected cash', reconciliation.collectedCashCents, reconciliation.collectedCashCents != null, state.amounts.some((row) => row.kind === 'charge'), 'reconciled charges', 'Unavailable until every completed session in the period has a stored charge. List prices are not summed.'),
    renewalRow(renewals),
    costRow('Processing', costs, 'processing'),
    costRow('Delivery', costs, 'delivery'),
    costRow('Practitioner replacement', costs, 'practitioner_replacement'),
    {
      topic: 'Contribution',
      state: contribution.contributionCents == null ? 'unavailable' : 'measured',
      value: contribution.contributionCents,
      source: 'Collected cash minus period-matched processing, delivery, and practitioner replacement',
      writer: COST_WRITER,
      limitation: contribution.limitation,
    },
    {
      topic: 'Operating margin',
      state: 'unavailable',
      value: null,
      source: 'Not stored',
      writer: 'No company operating-margin writer',
      limitation: 'Contribution is not company operating margin.',
    },
  ];
  if (practitioner && practitioner.amountCents != null) {
    rows.push({
      topic: 'Practitioner replacement score',
      state: 'measured',
      value: practitioner.amountCents,
      source: `governed_input ${practitioner.effectiveOn ?? 'undated'} entered by ${practitioner.enteredBy ?? 'unknown'}`,
      writer: COST_WRITER,
      limitation: 'This is the governed replacement amount used in contribution. It is not a clinical score and it is not commission.',
    });
  } else {
    rows.push({
      topic: 'Practitioner replacement score',
      state: 'unavailable',
      value: null,
      source: 'public.commercial_cost_lines',
      writer: COST_WRITER,
      limitation: 'No governed practitioner replacement amount is stored for this period. This is not zero.',
    });
  }
  return {
    zone: 'America/Chicago',
    periodLabel: periodText(period),
    rows,
    offers: state.offers.map((offer) => offerIntelligence(state, offer.offerKey, offer.name, filters)),
    attribution: scopedTraffic.bySource.filter((row) => row.started > 0 || row.completed > 0),
    partnerAttribution: null,
    partnerAttributionReason:
      'Checkout facts store an acquisition source. They do not store a partner id. Partner conversion stays unavailable. This is not a measured zero. Affiliate Payout owns qualification, the ledger, and disbursement.',
    comparisons: comparisons(state, filters),
  };
}

function offerIntelligence(
  state: CommercialState,
  offerKey: string,
  name: string,
  filters: TrafficFilters,
): OfferIntelligence {
  const scopedFilters = { ...filters, offerKey };
  const traffic = buildTrafficReport(
    state.checkouts.filter((row) => row.offerKey === offerKey),
    state.pageViews,
    state.landings.filter((page) => page.offerKey === offerKey),
    state.assessments,
    scopedFilters,
  );
  const reconciliation = reconcileCheckout(
    state.checkouts.filter((row) => row.offerKey === offerKey && inPeriod(row.occurredAt, scopedFilters)),
    state.amounts,
    scopedFilters,
  );
  const renewals = state.renewals.filter(
    (row) => row.offerKey === offerKey && dayInPeriod(row.termStartedAt, scopedFilters),
  );
  const landing = traffic.landings.find((page) => page.viewSource === 'commercial_page_views') ?? null;
  const periodHasCheckout = state.checkouts.some(
    (row) => row.offerKey === offerKey && inPeriod(row.occurredAt, scopedFilters),
  );
  return {
    offerKey,
    name,
    started: periodHasCheckout ? traffic.started : null,
    completed: periodHasCheckout ? traffic.completed : null,
    completionRatio: traffic.completionRatio,
    chargeCents: reconciliation.completedSessions > 0 ? reconciliation.confirmedChargeCents : null,
    refundCents: reconciliation.confirmedRefundCents,
    disputeCents: reconciliation.confirmedDisputeCents,
    collectedCashCents: reconciliation.collectedCashCents,
    renewalRate: renewals.length === 0 ? null : renewals.filter((row) => row.renewed).length / renewals.length,
    landingConversion: landing?.conversion ?? null,
    contributionCents: null,
    contributionReason: 'Costs are not stored per offer. Offer contribution stays unavailable rather than splitting a company cost.',
  };
}

function comparisons(state: CommercialState, filters: TrafficFilters): TargetActual[] {
  const rows: TargetActual[] = [];
  for (let offerIndex = 0; offerIndex < state.offers.length; offerIndex += 1) {
    const offer = state.offers[offerIndex];
    const offerView = offerIntelligence(state, offer.offerKey, offer.name, filters);
    const practitionerCents = latestGoverned(
      costsInPeriod(state.costs, { from: filters.from, to: filters.to }),
      'practitioner_replacement',
    )?.amountCents ?? null;
    for (let index = 0; index < offer.targets.length; index += 1) {
      const target = offer.targets[index];
      const actual = actualFor(target.actualSource, offerView, practitionerCents);
      rows.push({
        offerKey: offer.offerKey,
        targetId: target.id,
        version: target.version,
        label: target.label,
        comparator: target.comparator,
        low: target.low,
        high: target.high,
        unit: target.unit,
        actual,
        actualSource: target.actualSource,
        met: actual == null ? null : meets(target, actual),
      });
    }
  }
  return rows;
}

function actualFor(
  source: string | null,
  offerView: OfferIntelligence,
  practitionerCents: number | null,
): number | null {
  if (source === 'checkout_completion') return offerView.completionRatio;
  if (source === 'renewal_rate') return offerView.renewalRate;
  if (source === 'collected_cash_cents') return offerView.collectedCashCents;
  if (source === 'refund_rate') {
    if (offerView.refundCents == null || offerView.chargeCents == null || offerView.chargeCents === 0) return null;
    return offerView.refundCents / offerView.chargeCents;
  }
  if (source === 'practitioner_replacement_cents') return practitionerCents;
  return null;
}

function meets(target: KpiTarget, actual: number): boolean {
  if (target.comparator === 'at_least') return target.low != null && actual >= target.low;
  if (target.comparator === 'below') return target.high != null && actual < target.high;
  return target.low != null && target.high != null && actual >= target.low && actual <= target.high;
}

function matchesOffer(offerKey: string | null, filter: string | undefined): boolean {
  if (!filter) return true;
  return offerKey === filter;
}

export function costsForPeriod(costs: CostLine[], period: PeriodFilter): CostLine[] {
  return costsInPeriod(costs, period);
}

function costsInPeriod(costs: CostLine[], period: PeriodFilter): CostLine[] {
  if (!period.from && !period.to) return costs;
  const matched: CostLine[] = [];
  for (let index = 0; index < costs.length; index += 1) {
    const cost = costs[index];
    if (cost.effectiveOn && dayInPeriod(cost.effectiveOn, period)) matched.push(cost);
  }
  return matched;
}

function latestGoverned(costs: CostLine[], kind: CostLine['kind']): CostLine | null {
  let found: CostLine | null = null;
  for (let index = 0; index < costs.length; index += 1) {
    const cost = costs[index];
    if (cost.kind === kind && cost.source === 'governed_input' && cost.amountCents != null) found = cost;
  }
  return found;
}

function dayInPeriod(isoOrDay: string, period: PeriodFilter): boolean {
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDay)) {
    if (period.from && isoOrDay < period.from) return false;
    if (period.to && isoOrDay > period.to) return false;
    return true;
  }
  return inPeriod(isoOrDay, period);
}

function periodText(period: PeriodFilter): string {
  if (!period.from && !period.to) return 'All stored rows. The reporting zone is America/Chicago.';
  return `${period.from ?? 'open'} through ${period.to ?? 'open'}, America/Chicago. Days outside this range are excluded. Missing days are not filled with zero.`;
}

function countRow(
  topic: string,
  value: number,
  tableHasRows: boolean,
  source: string,
  writer: string,
  limitation: string,
): IntelligenceRow {
  if (!tableHasRows || value === 0) {
    return {
      topic,
      state: 'no_records',
      value: null,
      source,
      writer,
      limitation: `${limitation} No stored rows in this period. This is not a measured zero.`,
    };
  }
  return { topic, state: 'measured', value, source, writer, limitation };
}

function ratioRow(
  topic: string,
  value: number | null,
  ready: boolean,
  source: string,
  writer: string,
  limitation: string,
): IntelligenceRow {
  if (!ready || value == null) {
    return { topic, state: 'unavailable', value: null, source, writer, limitation };
  }
  return { topic, state: 'measured', value, source, writer, limitation };
}

function landingRow(traffic: ReturnType<typeof buildTrafficReport>): IntelligenceRow {
  const page = traffic.landings.find((item) => item.viewSource === 'commercial_page_views');
  if (!page || page.views == null) {
    return {
      topic: 'Landing conversion',
      state: 'unavailable',
      value: null,
      source: 'public.commercial_page_views',
      writer: VIEW_WRITER,
      limitation: 'No commercial page view is stored for a landing in this period. Site visits stay uninstrumented. This is not zero conversion.',
    };
  }
  return {
    topic: 'Landing conversion',
    state: page.conversion == null ? 'unavailable' : 'measured',
    value: page.conversion,
    source: `${page.route} via commercial_page_views`,
    writer: VIEW_WRITER,
    limitation: 'Completed checkouts placed on this route, divided by stored commercial page views. Not public site traffic.',
  };
}

function assessmentRow(traffic: ReturnType<typeof buildTrafficReport>): IntelligenceRow {
  const completed = traffic.assessment.completed;
  const abandoned = traffic.assessment.abandoned;
  if (completed + abandoned === 0) {
    return {
      topic: 'Assessment conversion',
      state: 'no_records',
      value: null,
      source: 'public.commercial_assessment_observations',
      writer: ASSESSMENT_WRITER,
      limitation: 'No assessment observation is stored in this period. This is not a measured zero. Answers are not read.',
    };
  }
  return {
    topic: 'Assessment conversion',
    state: 'measured',
    value: traffic.assessment.completionRate,
    source: 'public.commercial_assessment_observations',
    writer: ASSESSMENT_WRITER,
      limitation: 'Completed observations divided by completed plus abandoned. Question text is not stored.',
  };
}

function moneyRow(
  topic: string,
  value: number | null,
  ready: boolean,
  anyStored: boolean,
  columns: string,
  limitation: string,
): IntelligenceRow {
  if (!anyStored || !ready || value == null) {
    return {
      topic,
      state: anyStored ? 'unavailable' : 'no_records',
      value: null,
      source: 'public.commercial_amount_facts',
      writer: AMOUNT_WRITER,
      limitation,
    };
  }
  return {
    topic,
    state: value === 0 ? 'measured_zero' : 'measured',
    value,
    source: `public.commercial_amount_facts ${columns}`,
    writer: AMOUNT_WRITER,
    limitation,
  };
}

function renewalRow(renewals: CommercialState['renewals']): IntelligenceRow {
  if (renewals.length === 0) {
    return {
      topic: 'Renewal rate',
      state: 'no_records',
      value: null,
      source: 'public.commercial_renewal_facts',
      writer: RENEWAL_WRITER,
      limitation: 'No stored renewal fact in this period. An empty set does not produce a rate.',
    };
  }
  const renewed = renewals.filter((row) => row.renewed).length;
  return {
    topic: 'Renewal rate',
    state: 'measured',
    value: renewed / renewals.length,
    source: 'public.commercial_renewal_facts',
    writer: RENEWAL_WRITER,
    limitation: `${renewed} renewed of ${renewals.length} stored facts whose term started in the period.`,
  };
}

function costRow(topic: string, costs: CostLine[], kind: CostLine['kind']): IntelligenceRow {
  const row = latestGoverned(costs, kind);
  if (!row || row.amountCents == null) {
    return {
      topic,
      state: 'unavailable',
      value: null,
      source: 'public.commercial_cost_lines',
      writer: COST_WRITER,
      limitation: 'No governed amount with an effective day in this period. An undated cost is not matched to a filtered period. This is not zero.',
    };
  }
  return {
    topic,
    state: 'measured',
    value: row.amountCents,
    source: `public.commercial_cost_lines ${row.effectiveOn ?? 'undated'}`,
    writer: COST_WRITER,
    limitation: 'Latest governed input in the period. Not a workbook assumption.',
  };
}
