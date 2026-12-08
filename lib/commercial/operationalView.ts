import { STRATEGIC_TARGETS } from '@/lib/commercial/acceptedStrategy';
import { catalogNotQueried, reconcileCatalog, type CatalogReconciliation } from '@/lib/commercial/catalogReconciliation';
import { readCmsCatalog, readMeasuredReport } from '@/lib/commercial/cmsCatalogRead';
import { contributionReport, type ContributionReport } from '@/lib/commercial/contribution';
import { buildCommercialIntelligence, costsForPeriod, type CommercialIntelligence, type IntelligenceRow } from '@/lib/commercial/intelligence';
import { marketingNotQueried, readMarketingReport, visitsMetric, type MarketingReport } from '@/lib/commercial/marketingReport';
import { measuredNotQueried, type MeasuredReport } from '@/lib/commercial/measuredReport';
import { queryOperational } from '@/lib/commercial/store/postgresStore';
import { fineDietProjectRef } from '@/lib/commercial/store/operationalTarget';
import { missingCommercialTransactions, reconcileCheckout, type MissingCommercialTransactions } from '@/lib/commercial/reconciliation';
import { buildTrafficReport, matchesCheckout, type TrafficFilters } from '@/lib/commercial/traffic';
import {
  WORKBOOK_BYTES,
  WORKBOOK_LINK_AUTHORIZED,
  WORKBOOK_LINK_REASON,
  WORKBOOK_PUBLISHED_TITLE,
  WORKBOOK_PUBLISHED_URL,
  WORKBOOK_SHA256,
} from '@/lib/commercial/workbook/publication';
import { agreementSha256, commercialPersistence, getCommercialState, listOffers } from '@/lib/commercial/workspace';
import type { CommercialState, OfferView } from '@/lib/commercial/types';

export interface MetricView {
  label: string;
  display: string;
  source: string;
  meaning: 'value' | 'unknown' | 'zero' | 'blank';
}

export interface OperationalView {
  persistence: CommercialState['persistence'];
  productionWrite: false;
  reportingZone: 'America/Chicago';
  banner: string;
  offers: OfferView[];
  traffic: ReturnType<typeof buildTrafficReport>;
  reconciliation: ReturnType<typeof reconcileCheckout>;
  commercialGaps: MissingCommercialTransactions;
  customers: CommercialState['customers'];
  subscriptions: CommercialState['subscriptions'];
  costs: CommercialState['costs'];
  renewals: CommercialState['renewals'];
  partners: CommercialState['partners'];
  funnel: Array<{ step: string; count: number | null; rate: number | null; meaning: 'value' | 'unavailable' }>;
  perOffer: Array<{
    offerKey: string;
    name: string;
    live: OfferView['live'];
    started: number;
    completed: number;
    completionRatio: number | null;
    landingConversion: null;
    customers: number;
    confirmedChargeCents: number;
    collectedCashCents: number | null;
    refundCents: number | null;
    renewalRate: number | null;
  }>;
  agreements: Array<CommercialState['agreements'][number] & { documentSha256: string }>;
  signoffs: CommercialState['signoffs'];
  resources: CommercialState['resources'];
  automations: CommercialState['automations'];
  audit: CommercialState['audit'];
  companyTargets: MetricView[];
  overview: MetricView[];
  catalog: CatalogReconciliation;
  measured: MeasuredReport;
  /** Consented first-party traffic and cohort conversion. */
  marketing: MarketingReport;
  /**
   * measured: Traffic, Landings, Assessments and Overview render the marketing
   * and measured reports. fixture: this view is not reading the Fine Diet
   * database, so those tabs show workspace fixture rows, labelled as such.
   */
  trafficSource: 'measured' | 'fixture';
  contribution: ContributionReport;
  intelligence: CommercialIntelligence;
  partnerPerformance: {
    scope: 'internal';
    attributedConversions: null;
    reason: string;
    ledgerOwner: 'Affiliate Payout';
    externalAgreement: 'disabled';
    messaging: 'disabled';
    activation: 'disabled';
    payout: 'disabled';
  };
  workbook: {
    sha256: string;
    bytes: number;
    linked: boolean;
    url: string | null;
    title: string;
    reason: string;
  };
}

export function formatCount(value: number | null, unknownLabel = '—'): string {
  if (value == null) return unknownLabel;
  return String(value);
}

export function formatRatio(value: number | null): string {
  if (value == null) return '—';
  return `${Math.round(value * 1000) / 10}%`;
}

export function formatCents(cents: number | null, meaning: 'unknown' | 'blank' = 'unknown'): string {
  if (cents == null) return meaning === 'blank' ? '' : '—';
  return `$${(cents / 100).toFixed(2)}`;
}

export async function buildOperationalView(filters: TrafficFilters, nowIso: string): Promise<OperationalView> {
  const state = await getCommercialState();
  const traffic = buildTrafficReport(
    state.checkouts,
    state.pageViews,
    state.landings,
    state.assessments,
    filters,
  );
  const scopedCheckouts = state.checkouts.filter((row) => matchesCheckout(row, filters));
  const reconciliation = reconcileCheckout(scopedCheckouts, state.amounts, filters);
  const commercialGaps = missingCommercialTransactions(scopedCheckouts, state.amounts, filters);
  const offers = await listOffers(nowIso);
  const persistence = await commercialPersistence();
  const sources = await loadOperationalSources(state.persistence, persistence.blocked, offers, filters, nowIso);
  const perOffer = offers.map((offer) => offerSlice(state, offer, filters));
  const chargedSessions = reconciliation.completedSessions - reconciliation.unreconciledCompletedSessions.length;

  const trafficSource: OperationalView['trafficSource'] = state.persistence === 'fine_diet' ? 'measured' : 'fixture';
  const overviewTraffic: MetricView[] = trafficSource === 'measured'
    ? [
        measuredOverviewMetric(sources.measured, 'Visits'),
        measuredOverviewMetric(sources.measured, 'Checkout started'),
        measuredOverviewMetric(sources.measured, 'Checkout completed'),
      ]
    : [
        {
          label: 'Checkout started',
          display: formatCount(traffic.started),
          source: 'Fixture checkout sessions, deduped by session id. Not a visitor count and not a live result.',
          meaning: traffic.started === 0 ? 'zero' : 'value',
        },
        {
          label: 'Checkout completed',
          display: formatCount(traffic.completed),
          source: 'Fixture checkout_completed rows, one per Stripe session. Retries are not extra sales.',
          meaning: traffic.completed === 0 ? 'zero' : 'value',
        },
      ];

  const overview: MetricView[] = [
    ...overviewTraffic,
    {
      label: 'Collected cash',
      display: formatCents(reconciliation.collectedCashCents),
      source: 'Blank until every completed session has a stored charge amount. List prices are not summed.',
      meaning: 'unknown',
    },
    {
      label: 'Commission owed',
      display: '',
      source: 'Affiliate Payout ledger. No contract is connected, so the amount stays blank.',
      meaning: 'blank',
    },
  ];

  const companyTargets: MetricView[] = [
    {
      label: 'Paying customers',
      display: `${STRATEGIC_TARGETS.payingCustomersMin}–${STRATEGIC_TARGETS.payingCustomersMax}`,
      source: 'Strategic target. Actual is not measured in this fixture.',
      meaning: 'unknown',
    },
    {
      label: 'Trial to paid',
      display: '30–40%',
      source: 'Strategic target. No trial object is joined to a charge.',
      meaning: 'unknown',
    },
    {
      label: 'Annual share',
      display: 'At least 60%',
      source: 'Strategic target. Nutrition OS price options are not live.',
      meaning: 'unknown',
    },
    {
      label: 'First quarterly renewal',
      display: 'At least 60%',
      source: 'Strategic target. Renewal facts are not stored.',
      meaning: 'unknown',
    },
    {
      label: 'Refund rate',
      display: 'Below 5%',
      source: 'Strategic target. Refund amounts are not stored.',
      meaning: 'unknown',
    },
    {
      label: 'Company operating margin',
      display: '40% target',
      source: 'Company-wide target. Not computed from contribution.',
      meaning: 'unknown',
    },
  ];

  return {
    persistence: state.persistence,
    productionWrite: false,
    reportingZone: 'America/Chicago',
    banner: await workspaceBanner(),
    offers,
    traffic,
    reconciliation,
    commercialGaps,
    customers: state.customers.filter((person) => {
      if (
        filters.offerKey &&
        !person.entitlementKeys.some((key) => key.startsWith(`${filters.offerKey}:`))
      ) {
        return false;
      }
      if (filters.source && person.acquisitionSource !== filters.source) return false;
      return true;
    }),
    subscriptions: state.subscriptions,
    costs: state.costs,
    renewals: state.renewals,
    partners: state.partners,
    funnel: [
      { step: 'Checkout started', count: traffic.started, rate: null, meaning: 'value' },
      {
        step: 'Checkout completed',
        count: traffic.completed,
        rate: traffic.completionRatio,
        meaning: 'value',
      },
      {
        step: 'Stored charge',
        count: chargedSessions,
        rate: traffic.completed === 0 ? null : chargedSessions / traffic.completed,
        meaning: 'value',
      },
      {
        step: 'Collected cash',
        count: null,
        rate: null,
        meaning: 'unavailable',
      },
    ],
    perOffer,
    agreements: state.agreements.map((agreement) => ({
      ...agreement,
      documentSha256: agreementSha256(agreement.body),
    })),
    signoffs: state.signoffs,
    resources: state.resources,
    automations: state.automations,
    audit: state.audit,
    companyTargets,
    overview,
    catalog: sources.catalog,
    measured: sources.measured,
    marketing: sources.marketing,
    trafficSource,
    contribution: contributionReport(
      reconciliation.collectedCashCents,
      costsForPeriod(state.costs, { from: filters.from, to: filters.to }),
    ),
    intelligence: alignCheckoutActivity(
      withMeasuredVisits(buildCommercialIntelligence(state, filters), trafficSource, sources.measured),
      trafficSource,
      sources.measured,
      sources.marketing,
    ),
    partnerPerformance: {
      scope: 'internal',
      attributedConversions: null,
      reason:
        'checkout_events stores source and campaign. It does not store a partner id, so partner conversion stays unavailable. This is not a measured zero. Affiliate Payout owns qualification, the ledger, and disbursement.',
      ledgerOwner: 'Affiliate Payout',
      externalAgreement: 'disabled',
      messaging: 'disabled',
      activation: 'disabled',
      payout: 'disabled',
    },
    workbook: {
      sha256: WORKBOOK_SHA256,
      bytes: WORKBOOK_BYTES,
      linked: WORKBOOK_LINK_AUTHORIZED,
      url: WORKBOOK_LINK_AUTHORIZED ? WORKBOOK_PUBLISHED_URL : null,
      title: WORKBOOK_PUBLISHED_TITLE,
      reason: WORKBOOK_LINK_REASON,
    },
  };
}

async function loadOperationalSources(
  persistence: CommercialState['persistence'],
  blocked: string | null,
  offers: OfferView[],
  filters: TrafficFilters,
  nowIso: string,
): Promise<{ catalog: CatalogReconciliation; measured: MeasuredReport; marketing: MarketingReport }> {
  if (persistence !== 'fine_diet' || blocked) {
    const reason = blocked
      ? blocked
      : 'This view is not reading the Fine Diet database, so CMS rows and operational counts were not queried.';
    return {
      catalog: catalogNotQueried(reason, offers.length),
      measured: measuredNotQueried(reason),
      marketing: marketingNotQueried(reason),
    };
  }
  let catalog: CatalogReconciliation;
  let measured: MeasuredReport;
  try {
    catalog = reconcileCatalog(await readCmsCatalog(), offers);
    measured = await readMeasuredReport(filters);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The operational catalog could not be read.';
    return {
      catalog: catalogNotQueried(message, offers.length),
      measured: measuredNotQueried(message),
      marketing: marketingNotQueried(message),
    };
  }
  let marketing: MarketingReport;
  try {
    marketing = await readMarketingReport(filters, nowIso, queryOperational);
  } catch {
    marketing = marketingNotQueried('The consented traffic aggregate could not be read. A blank is not zero visits.');
  }
  measured = {
    ...measured,
    metrics: measured.metrics.map((metric) => (metric.label === 'Visits' ? visitsMetric(marketing) : metric)),
  };
  return { catalog, measured, marketing };
}

function withMeasuredVisits(
  intelligence: CommercialIntelligence,
  trafficSource: OperationalView['trafficSource'],
  measured: MeasuredReport,
): CommercialIntelligence {
  const visits = measured.metrics.find((metric) => metric.label === 'Visits');
  if (trafficSource !== 'measured' || !visits) return intelligence;
  return {
    ...intelligence,
    rows: intelligence.rows.map((row) => (row.topic === 'Site visits'
      ? { ...row, state: visits.state, value: visits.value, source: visits.source, writer: visits.writer, limitation: visits.limitation }
      : row)),
  };
}

function measuredOverviewMetric(measured: MeasuredReport, label: string): MetricView {
  const metric = measured.metrics.find((item) => item.label === label);
  const activity = label === 'Checkout started' || label === 'Checkout completed'
    ? 'Total checkout activity. Not an attributed first-touch conversion. '
    : '';
  if (!metric || metric.value == null) {
    const display = metric?.state === 'no_records' ? 'No records' : 'Unavailable';
    return { label, display, source: `${activity}${metric?.source ?? 'Not measured'}. ${metric?.limitation ?? 'Not measured.'}`, meaning: 'unknown' };
  }
  return {
    label,
    display: formatCount(metric.value),
    source: `${activity}${metric.source}. ${metric.limitation}`,
    meaning: metric.value === 0 ? 'zero' : 'value',
  };
}

export const STAGING_PROJECT_REF = 'kifelefcrypszqmelokc';
export const PRODUCTION_PROJECT_REF = 'tssvlflebugqhtogqdfs';

export function reportingEnvironmentLabel(input: {
  kind: 'synthetic' | 'local_postgres' | 'fine_diet';
  blocked: string | null;
  projectRef: string | null;
}): string {
  if (input.blocked) {
    return `The commercial store could not be read, so it was left unchanged. ${input.blocked}`;
  }
  if (input.kind === 'fine_diet' && input.projectRef === STAGING_PROJECT_REF) {
    return 'Staging project kifelefcrypszqmelokc. The rows in this workspace are synthetic test data, not live customers and not live payments.';
  }
  if (input.kind === 'fine_diet' && input.projectRef === PRODUCTION_PROJECT_REF) {
    return 'Production project tssvlflebugqhtogqdfs. This is not the staging workspace.';
  }
  if (input.kind === 'fine_diet') {
    return `Fine Diet project ${input.projectRef ?? 'unidentified'}. This is not staging project kifelefcrypszqmelokc.`;
  }
  if (input.kind === 'local_postgres') {
    return 'Disposable local Postgres. Not staging project kifelefcrypszqmelokc and not live customers.';
  }
  return 'In-process synthetic fixture. Not staging project kifelefcrypszqmelokc and not live customers.';
}

export function alignCheckoutActivity(
  intelligence: CommercialIntelligence,
  trafficSource: OperationalView['trafficSource'],
  measured: MeasuredReport,
  marketing: MarketingReport,
): CommercialIntelligence {
  if (trafficSource !== 'measured') return intelligence;
  const started = measured.metrics.find((metric) => metric.label === 'Checkout started');
  const completed = measured.metrics.find((metric) => metric.label === 'Checkout completed');
  if (!started || !completed) return intelligence;
  const rows: IntelligenceRow[] = [];
  for (const row of intelligence.rows) {
    if (row.topic === 'Checkout started') {
      rows.push(activityRow(started, 'Total checkout_events in the period. Not an attributed conversion and not a visitor count.', row.scope));
      continue;
    }
    if (row.topic === 'Checkout completed') {
      rows.push(activityRow(completed, 'Total checkout_completed events in the period. Retries are not extra sales. Not an attributed conversion.', row.scope));
      continue;
    }
    if (row.topic === 'Checkout completion') {
      rows.push(completionRow(started, completed, row.scope));
      rows.push(attributedRow('Attributed checkout started', 'checkoutStarted', marketing, row.scope));
      rows.push(attributedRow('Attributed checkout completed', 'checkoutCompleted', marketing, row.scope));
      rows.push({
        topic: 'Verified paid conversion',
        state: 'unavailable',
        value: null,
        source: 'public.commercial_amount_facts',
        writer: 'pages/api/webhooks/stripe.ts',
        limitation: 'Verified payment reporting stays unavailable until a captured provider charge is stored by the charge writer on this database. A blank is not zero paid conversions. Trials and no-payment-required sessions are not paid conversions.',
        scope: row.scope,
      });
      continue;
    }
    rows.push(row);
  }
  return { ...intelligence, rows };
}

function activityRow(metric: MeasuredReport['metrics'][number], limitation: string, scope: string): IntelligenceRow {
  return {
    topic: metric.label,
    state: metric.state,
    value: metric.value,
    source: metric.source,
    writer: metric.writer,
    limitation,
    scope,
  };
}

function completionRow(
  started: MeasuredReport['metrics'][number],
  completed: MeasuredReport['metrics'][number],
  scope: string,
): IntelligenceRow {
  const base = {
    topic: 'Checkout completion',
    source: 'public.checkout_events',
    writer: started.writer,
    scope,
  };
  if (started.state === 'no_records' || completed.state === 'no_records') {
    return { ...base, state: 'no_records', value: null, limitation: 'No checkout_events in this filter. This is not a measured zero and not an attributed conversion rate.' };
  }
  if ((started.state !== 'measured' && started.state !== 'measured_zero') || started.value == null) {
    return { ...base, state: started.state === 'not_instrumented' ? 'not_instrumented' : 'unavailable', value: null, limitation: started.limitation };
  }
  if ((completed.state !== 'measured' && completed.state !== 'measured_zero') || completed.value == null) {
    return { ...base, state: completed.state === 'not_instrumented' ? 'not_instrumented' : 'unavailable', value: null, limitation: completed.limitation };
  }
  if (started.value <= 0) {
    return { ...base, state: 'unavailable', value: null, limitation: 'Checkout completion needs a started count above zero. A blank is not zero percent.' };
  }
  return {
    ...base,
    state: 'measured',
    value: completed.value / started.value,
    limitation: 'Completed divided by started from checkout_events. Total activity, not a visitor rate and not an attributed cohort rate.',
  };
}

function attributedRow(
  topic: string,
  key: 'checkoutStarted' | 'checkoutCompleted',
  marketing: MarketingReport,
  scope: string,
): IntelligenceRow {
  if (marketing.state === 'no_records') {
    return {
      topic,
      state: 'no_records',
      value: null,
      source: marketing.source,
      writer: marketing.writer,
      limitation: 'No consented journeys in this period. This is not the checkout_events total and not a measured zero.',
      scope,
    };
  }
  if (marketing.state !== 'measured') {
    return {
      topic,
      state: marketing.state === 'not_instrumented' ? 'not_instrumented' : 'unavailable',
      value: null,
      source: marketing.source,
      writer: marketing.writer,
      limitation: marketing.reason,
      scope,
    };
  }
  const mature = marketing.cohort.matureOutcomes?.[key] ?? 0;
  const immature = marketing.cohort.immatureOutcomesSoFar?.[key] ?? 0;
  const value = mature + immature;
  return {
    topic,
    state: value === 0 ? 'measured_zero' : 'measured',
    value,
    source: 'marketing_measured_report first-touch cohort',
    writer: marketing.writer,
    limitation: `First-touch journeys. Mature ${mature} can enter a rate. Immature ${immature} are still inside the ${marketing.windowDays}-day window and are not a rate. This is not the checkout_events activity total.`,
    scope,
  };
}

async function workspaceBanner(): Promise<string> {
  const persistence = await commercialPersistence();
  const place = reportingEnvironmentLabel({
    kind: persistence.kind,
    blocked: persistence.blocked,
    projectRef: persistence.kind === 'fine_diet' ? fineDietProjectRef() : null,
  });
  if (persistence.blocked) return place;
  return `${place} No .local JSON file is used. Nothing here is a live result, a Stripe price, or a payout. Amounts stay unavailable where a fact was not stored.`;
}

function offerSlice(state: CommercialState, offer: OfferView, filters: TrafficFilters) {
  const report = buildTrafficReport(
    state.checkouts.filter((row) => row.offerKey === offer.offerKey && matchesCheckout(row, filters)),
    state.pageViews,
    state.landings.filter((page) => page.offerKey === offer.offerKey),
    state.assessments,
    filters,
  );
  const offerCheckouts = state.checkouts.filter(
    (row) => row.offerKey === offer.offerKey && matchesCheckout(row, filters),
  );
  const reconciliation = reconcileCheckout(offerCheckouts, state.amounts, filters);
  const landing = report.landings.find((page) => page.viewSource === 'commercial_page_views') ?? null;
  const renewals = state.renewals.filter((row) => row.offerKey === offer.offerKey);
  return {
    offerKey: offer.offerKey,
    name: offer.name,
    live: offer.live,
    started: report.started,
    completed: report.completed,
    completionRatio: report.completionRatio,
    landingConversion: landing?.conversion ?? null,
    customers: state.customers.filter((person) =>
      person.entitlementKeys.some((key) => key.startsWith(`${offer.offerKey}:`)),
    ).length,
    confirmedChargeCents: reconciliation.confirmedChargeCents,
    collectedCashCents: reconciliation.collectedCashCents,
    refundCents: reconciliation.confirmedRefundCents,
    renewalRate: renewals.length === 0 ? null : renewals.filter((row) => row.renewed).length / renewals.length,
  };
}

export function offerReport(view: OperationalView, offerKey: string) {
  const offer = view.offers.find((item) => item.offerKey === offerKey) ?? null;
  const row = view.intelligence.offers.find((item) => item.offerKey === offerKey) ?? null;
  return {
    offer,
    started: row?.started ?? null,
    completed: row?.completed ?? null,
    completionRatio: row?.completionRatio ?? null,
    collected: row?.collectedCashCents ?? null,
    refundCents: row?.refundCents ?? null,
    disputeCents: row?.disputeCents ?? null,
    renewalRate: row?.renewalRate ?? null,
    contributionCents: null as null,
    trialToPaid: null as null,
  };
}
