import { contributionReport, sumGoverned } from '@/lib/commercial/contribution';
import { inPeriod, type PeriodFilter } from '@/lib/commercial/reportingPeriod';
import { reconcileCheckout } from '@/lib/commercial/reconciliation';
import { buildTrafficReport, matchesCheckout, type TrafficFilters } from '@/lib/commercial/traffic';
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
  /** The filters that selected this value. */
  scope: string;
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
  scope: string;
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
    state.checkouts.filter((row) => matchesCheckout(row, filters)),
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
  const grossReady = reconciliation.completedSessions > 0 && reconciliation.unreconciledCompletedSessions.length === 0;
  const grossCharges = grossReady ? reconciliation.confirmedChargeCents : null;
  const refunds = reconciliation.confirmedRefundCents;
  const disputes = reconciliation.confirmedDisputeCents;
  const netCash = grossCharges != null && refunds != null && disputes != null ? grossCharges - refunds - disputes : null;
  const contributionBase = netCash != null ? netCash : grossCharges;
  const fullContribution = contributionReport(netCash, costs);
  const partialContribution = contributionReport(contributionBase, costs);
  const practitioner = sumGoverned(costs, 'practitioner_replacement');
  const processing = sumGoverned(costs, 'processing');
  const delivery = sumGoverned(costs, 'delivery');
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
      scope: metricScope('Site visits', filters),
    },
    countRow(
      'Checkout started',
      scopedTraffic.started,
      state.checkouts.length > 0,
      'public.commercial_checkout_facts',
      CHECKOUT_WRITER,
      'Distinct session ids with checkout_started in the period. Not a visitor count.',
      filters,
    ),
    countRow(
      'Checkout completed',
      scopedTraffic.completed,
      state.checkouts.length > 0,
      'public.commercial_checkout_facts',
      CHECKOUT_WRITER,
      'Distinct session ids with checkout_completed. Retries are not extra sales.',
      filters,
    ),
    ratioRow(
      'Checkout completion',
      scopedTraffic.completionRatio,
      scopedTraffic.started > 0,
      'public.commercial_checkout_facts',
      CHECKOUT_WRITER,
      'Completed divided by started. This is not a visitor conversion rate.',
      filters,
    ),
    landingRow(traffic, filters),
    assessmentRow(traffic, filters),
    moneyRow('Gross charges', grossCharges, grossReady, reconciliation.completedSessions > 0, 'kind = charge', 'Sum of confirmed charges for completed sessions in this filter. List prices are not summed.', filters),
    moneyRow('Refunds', refunds, refunds != null, refunds != null, 'kind = refund', 'No refund fact in this filter is not a measured zero and is not subtracted.', filters),
    moneyRow('Disputes', disputes, disputes != null, disputes != null, 'kind = dispute', 'No dispute fact in this filter is not a measured zero and is not subtracted.', filters),
    moneyRow('Collected cash', reconciliation.collectedCashCents, reconciliation.collectedCashCents != null, reconciliation.completedSessions > 0, 'reconciled charges', 'Reconciled charges only. Refunds and disputes do not reduce this number. It is not net cash and it is not revenue.', filters),
    moneyRow('Net cash', netCash, netCash != null, grossCharges != null, 'charges minus refunds minus disputes', 'Net cash requires a measured refund total and a measured dispute total in this filter. A missing side is not zero.', filters),
    {
      topic: 'Revenue',
      state: 'unavailable',
      value: null,
      source: 'No revenue-recognition writer',
      writer: 'No revenue writer',
      limitation: 'Gross charges, collected cash, and net cash are not revenue.',
      scope: metricScope('Revenue', filters),
    },
    renewalRow(renewals, filters),
    costRow('Processing', processing, filters),
    costRow('Delivery', delivery, filters),
    costRow('Practitioner replacement', practitioner, filters),
    {
      topic: 'Partial contribution',
      state: partialContribution.partialContributionCents == null ? 'unavailable' : 'measured',
      value: partialContribution.partialContributionCents,
      source: netCash == null
        ? 'Gross charges minus the required cost kinds stored in this period'
        : 'Net cash minus the required cost kinds stored in this period',
      writer: COST_WRITER,
      limitation: [
        netCash == null ? 'Net cash is not measured in this filter, so unknown refunds and disputes are not subtracted and are not treated as zero.' : 'Refunds and disputes in this filter are included in the cash base.',
        partialContribution.missing.filter((item) => item !== 'collected_cash').length === 0
          ? 'Every required cost kind is present.'
          : `Missing costs: ${partialContribution.missing.filter((item) => item !== 'collected_cash').join(', ')}. Those amounts are not treated as zero.`,
      ].join(' '),
      scope: metricScope('Partial contribution', filters),
    },
    {
      topic: 'Fully reconciled contribution',
      state: fullContribution.contributionCents == null ? 'unavailable' : 'measured',
      value: fullContribution.contributionCents,
      source: 'Net cash minus every required governed cost kind',
      writer: COST_WRITER,
      limitation: fullContribution.limitation,
      scope: metricScope('Fully reconciled contribution', filters),
    },
    {
      topic: 'Operating margin',
      state: 'unavailable',
      value: null,
      source: 'Not stored',
      writer: 'No company operating-margin writer',
      limitation: 'Contribution is not company operating margin.',
      scope: metricScope('Operating margin', filters),
    },
  ];
  if (practitioner.cents != null) {
    rows.push({
      topic: 'Practitioner replacement score',
      state: 'measured',
      value: practitioner.cents,
      source: `sum of ${practitioner.ids.join(', ')}`,
      writer: COST_WRITER,
      limitation: 'Sum of governed practitioner replacement amounts in this period. It is not a clinical score and it is not commission.',
      scope: metricScope('Practitioner replacement score', filters),
    });
  } else {
    rows.push({
      topic: 'Practitioner replacement score',
      state: 'unavailable',
      value: null,
      source: 'public.commercial_cost_lines',
      writer: COST_WRITER,
      limitation: 'No governed practitioner replacement amount is stored for this period. This is not zero.',
      scope: metricScope('Practitioner replacement score', filters),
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
    state.checkouts.filter((row) => matchesCheckout(row, scopedFilters)),
    state.amounts,
    scopedFilters,
  );
  const renewals = state.renewals.filter(
    (row) => row.offerKey === offerKey && dayInPeriod(row.termStartedAt, scopedFilters),
  );
  const landing = traffic.landings.find((page) => page.viewSource === 'commercial_page_views') ?? null;
  const periodHasCheckout = state.checkouts.some((row) => matchesCheckout(row, scopedFilters));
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
    const practitionerCents = sumGoverned(
      costsInPeriod(state.costs, { from: filters.from, to: filters.to }),
      'practitioner_replacement',
    ).cents;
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
        scope: comparisonScope(target.actualSource, filters, offer.offerKey),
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

function metricScope(topic: string, filters: TrafficFilters): string {
  const period = !filters.from && !filters.to
    ? 'all stored days, America/Chicago'
    : `${filters.from ?? 'open'} through ${filters.to ?? 'open'}, America/Chicago`;
  const offer = filters.offerKey ? `offer ${filters.offerKey}` : 'all offers';
  const source = filters.source ? `source ${filters.source}` : 'all sources';
  const channel = filters.channel ? `channel ${filters.channel}` : 'all channels';
  const route = filters.route ? `route ${filters.route}` : 'all routes';
  if (topic === 'Site visits' || topic === 'Operating margin' || topic === 'Revenue') {
    return `${period}. No writer is filtered. A blank is not zero.`;
  }
  if (
    topic === 'Processing'
    || topic === 'Delivery'
    || topic === 'Practitioner replacement'
    || topic === 'Practitioner replacement score'
    || topic === 'Partial contribution'
    || topic === 'Fully reconciled contribution'
  ) {
    return `${period}. Costs are company totals for this period. Offer, source, channel, and route filters do not select costs. Cash in contribution follows ${offer}; ${source}; ${channel}; ${route}.`;
  }
  if (topic === 'Renewal rate') {
    return `${period}; ${offer}. Renewal facts do not store source, channel, or route.`;
  }
  if (topic === 'Assessment conversion') {
    return `${period}. Assessment observations do not store offer, source, channel, or route.`;
  }
  if (topic === 'Landing conversion') {
    const offerLimit = filters.offerKey
      ? `Offer ${filters.offerKey} selects completed checkouts only. Page views do not store an offer, so this offer filter does not reduce the view count.`
      : 'No offer filter is applied. Page views do not store an offer.';
    return `${period}; ${source}; ${channel}; ${route}. ${offerLimit}`;
  }
  return `${period}; ${offer}; ${source}; ${channel}; ${route}.`;
}

function comparisonScope(source: string | null, filters: TrafficFilters, offerKey: string): string {
  const period = !filters.from && !filters.to
    ? 'all stored days, America/Chicago'
    : `${filters.from ?? 'open'} through ${filters.to ?? 'open'}, America/Chicago`;
  if (source === 'checkout_completion' || source === 'collected_cash_cents' || source === 'refund_rate') {
    return metricScope('Checkout completion', { ...filters, offerKey });
  }
  if (source === 'renewal_rate') return metricScope('Renewal rate', { ...filters, offerKey });
  if (source === 'practitioner_replacement_cents') {
    return `${period}. This actual is the company total for the period. The target offer and the offer, source, channel, and route filters do not select it.`;
  }
  return `${period}. The actual source is not a recognized metric. The target label is not a filter. A blank is not zero.`;
}

function countRow(
  topic: string,
  value: number,
  tableHasRows: boolean,
  source: string,
  writer: string,
  limitation: string,
  filters: TrafficFilters,
): IntelligenceRow {
  const scope = metricScope(topic, filters);
  if (!tableHasRows || value === 0) {
    return {
      topic,
      state: 'no_records',
      value: null,
      source,
      writer,
      limitation: `${limitation} No stored rows in this filter. This is not a measured zero.`,
      scope,
    };
  }
  return { topic, state: 'measured', value, source, writer, limitation, scope };
}

function ratioRow(
  topic: string,
  value: number | null,
  ready: boolean,
  source: string,
  writer: string,
  limitation: string,
  filters: TrafficFilters,
): IntelligenceRow {
  const scope = metricScope(topic, filters);
  if (!ready || value == null) {
    return { topic, state: 'unavailable', value: null, source, writer, limitation, scope };
  }
  return { topic, state: 'measured', value, source, writer, limitation, scope };
}

function landingRow(traffic: ReturnType<typeof buildTrafficReport>, filters: TrafficFilters): IntelligenceRow {
  const page = traffic.landings.find((item) => item.viewSource === 'commercial_page_views');
  if (!page || page.views == null) {
    return {
      topic: 'Landing conversion',
      state: 'unavailable',
      value: null,
      source: 'public.commercial_page_views',
      writer: VIEW_WRITER,
      limitation: 'No commercial page view is stored for a landing in this filter. Site visits stay uninstrumented. This is not zero conversion.',
      scope: metricScope('Landing conversion', filters),
    };
  }
  return {
    topic: 'Landing conversion',
    state: page.conversion == null ? 'unavailable' : 'measured',
    value: page.conversion,
    source: `${page.route} via commercial_page_views`,
    writer: VIEW_WRITER,
    limitation: 'Completed checkouts placed on this route, divided by stored commercial page views. Not public site traffic.',
    scope: metricScope('Landing conversion', filters),
  };
}

function assessmentRow(traffic: ReturnType<typeof buildTrafficReport>, filters: TrafficFilters): IntelligenceRow {
  const completed = traffic.assessment.completed;
  const abandoned = traffic.assessment.abandoned;
  if (completed + abandoned === 0) {
    return {
      topic: 'Assessment conversion',
      state: 'no_records',
      value: null,
      source: 'public.commercial_assessment_observations',
      writer: ASSESSMENT_WRITER,
      limitation: 'No assessment observation is stored in this filter. This is not a measured zero. Question text is not read.',
      scope: metricScope('Assessment conversion', filters),
    };
  }
  return {
    topic: 'Assessment conversion',
    state: 'measured',
    value: traffic.assessment.completionRate,
    source: 'public.commercial_assessment_observations',
    writer: ASSESSMENT_WRITER,
    limitation: 'Completed observations divided by completed plus abandoned. Question text is not stored.',
    scope: metricScope('Assessment conversion', filters),
  };
}

function moneyRow(
  topic: string,
  value: number | null,
  ready: boolean,
  anyStored: boolean,
  columns: string,
  limitation: string,
  filters: TrafficFilters,
): IntelligenceRow {
  const scope = metricScope(topic, filters);
  if (!anyStored || !ready || value == null) {
    return {
      topic,
      state: anyStored ? 'unavailable' : 'no_records',
      value: null,
      source: 'public.commercial_amount_facts',
      writer: AMOUNT_WRITER,
      limitation,
      scope,
    };
  }
  return {
    topic,
    state: value === 0 ? 'measured_zero' : 'measured',
    value,
    source: `public.commercial_amount_facts ${columns}`,
    writer: AMOUNT_WRITER,
    limitation,
    scope,
  };
}

function renewalRow(renewals: CommercialState['renewals'], filters: TrafficFilters): IntelligenceRow {
  if (renewals.length === 0) {
    return {
      topic: 'Renewal rate',
      state: 'no_records',
      value: null,
      source: 'public.commercial_renewal_facts',
      writer: RENEWAL_WRITER,
      limitation: 'No stored renewal fact in this filter. An empty set does not produce a rate.',
      scope: metricScope('Renewal rate', filters),
    };
  }
  const renewed = renewals.filter((row) => row.renewed).length;
  return {
    topic: 'Renewal rate',
    state: 'measured',
    value: renewed / renewals.length,
    source: 'public.commercial_renewal_facts',
    writer: RENEWAL_WRITER,
    limitation: `${renewed} renewed of ${renewals.length} stored facts whose term started in the filter.`,
    scope: metricScope('Renewal rate', filters),
  };
}

function costRow(
  topic: string,
  sum: { cents: number | null; ids: string[] },
  filters: TrafficFilters,
): IntelligenceRow {
  if (sum.cents == null) {
    return {
      topic,
      state: 'unavailable',
      value: null,
      source: 'public.commercial_cost_lines',
      writer: COST_WRITER,
      limitation: 'No governed amount with an effective day in this period. An undated cost is excluded. This is not zero.',
      scope: metricScope(topic, filters),
    };
  }
  return {
    topic,
    state: 'measured',
    value: sum.cents,
    source: `public.commercial_cost_lines ${sum.ids.join(', ')}`,
    writer: COST_WRITER,
    limitation: 'Sum of every governed input in this period. Row order does not change the total. Not a workbook assumption.',
    scope: metricScope(topic, filters),
  };
}
