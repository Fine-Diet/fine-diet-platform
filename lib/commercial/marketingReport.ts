import type { MeasuredMetric } from '@/lib/commercial/measuredReport';
import { calendarDayFromDriver, chicagoDay, isDayKey, type PeriodFilter } from '@/lib/commercial/reportingPeriod';

/**
 * Consented first-party traffic and first-touch cohort conversion, read from
 * public.marketing_measured_report (012). The function returns aggregates
 * only; this module turns them into display rows and same-cohort rates.
 *
 * Rates divide members of one mature start cohort by that cohort's size.
 * Independent counts are never divided, rates are never clamped, and an
 * immature cohort contributes no rate.
 */

export const MARKETING_SOURCE = 'public.marketing_measured_report (marketing_journeys, marketing_events, marketing_journey_links)';
export const MARKETING_WRITER = 'app/api/analytics/events/route.ts and pages/api/checkout/create.ts';
const MAX_PERIOD_DAYS = 400;
const DEFAULT_PERIOD_DAYS = 30;

export type MarketingState = 'measured' | 'no_records' | 'unavailable' | 'not_instrumented';

export interface MarketingOutcomes {
  assessmentStarted: number;
  assessmentCompleted: number;
  checkoutStarted: number;
  checkoutCompleted: number;
  paidVerified: number | null;
}

export interface CohortRates {
  assessmentStarted: number | null;
  assessmentCompleted: number | null;
  checkoutStarted: number | null;
  checkoutCompleted: number | null;
  paidVerified: number | null;
  /** checkout_completed / checkout_started within the same mature cohort. */
  checkoutCompletion: number | null;
}

export interface CohortBreakdownRow extends MarketingOutcomes {
  key: string;
  journeys: number;
  mature: number;
  rates: CohortRates;
}

export interface ObservedCash {
  grossCapturedCents: number;
  firstPaymentCents: number;
  firstAfterTrialCents: number;
  renewalCents: number;
  unclassifiedCents: number;
  unclassifiedRows: number;
  firstPaymentCheckouts: number;
  consentLinkedCents: number;
  unlinkedCents: number;
}

export interface MarketingReport {
  state: MarketingState;
  reason: string;
  source: string;
  writer: string;
  period: { from: string; to: string } | null;
  windowDays: number;
  asOfDay: string | null;
  measurementStartDay: string | null;
  freshAtDay: string | null;
  activity: {
    pageViews: number | null;
    ctaClicks: number | null;
    sessions: number | null;
    journeys: number | null;
    byRoute: Array<{ key: string; pageViews: number; sessions: number }>;
    byLanding: Array<{ key: string; pageViews: number; ctaClicks: number; sessions: number }>;
    byCta: Array<{ key: string; clicks: number; sessions: number }>;
    bySource: Array<{ key: string; pageViews: number; sessions: number }>;
    byDay: Array<{ day: string; pageViews: number; sessions: number }>;
    byWeek: Array<{ weekStart: string; pageViews: number }>;
  };
  cohort: {
    journeys: number | null;
    mature: number | null;
    immature: number | null;
    returning: number | null;
    assisted: number | null;
    matureOutcomes: MarketingOutcomes | null;
    immatureOutcomesSoFar: MarketingOutcomes | null;
    checkoutCompletedDirect: number | null;
    checkoutCompletedAssisted: number | null;
    rates: CohortRates;
  };
  breakdowns: Record<'source' | 'channel' | 'campaign' | 'landing', CohortBreakdownRow[]>;
  cohortByDay: Array<{ day: string; journeys: number; mature: number; checkoutCompleted: number; assessmentCompleted: number; checkoutCompletedRate: number | null }>;
  coverage: {
    purchasesStartedInPeriod: number | null;
    purchasesLinkedToJourney: number | null;
    unmatchedCheckoutLinks: number | null;
    unmatchedAssessmentLinks: number | null;
  };
  completionActivity: {
    /** 'all' counts every completion; with a dimension filter only linked completions matching it can be placed. */
    scope: 'all' | 'linked_matching_filters';
    checkoutCompleted: number | null;
    linked: number | null;
    unlinked: number | null;
    byFirstSource: Array<{ key: string; checkoutCompleted: number }>;
  };
  /** Present only with an offer filter. */
  offerScope: { offerKey: string; matureCheckoutCompletedOutsideCohort: number } | null;
  history: { rawRetainedFromDay: string | null; cohortComplete: boolean; activityComplete: boolean };
  excludedProbeEvents: number | null;
  observedCash: ObservedCash | null;
  paymentObservation: 'partial' | 'unavailable';
  limitations: string[];
}

const LIMITATIONS = [
  'Counts consented, non-automated public visits only. Declined, GPC, admin, preview and bot traffic is not recorded, so totals understate all traffic.',
  'A journey is one browser for up to 30 days from its first consented visit. It is not a person: no account, email or device stitching.',
  'Conversion is first-touch: the journey keeps the source of its first session. Rates use only mature cohorts whose full window has elapsed.',
  'Checkout completion and first payment are separate milestones. Verified first payment requires a classified capture on the same checkout inside the acquisition window.',
  'Verified payment counts reflect partial ledger observation. Paid conversion rates require complete payment coverage of the cohort.',
  'A 30-day trial that starts after first touch will ordinarily convert outside the 720-hour acquisition window. Trial conversion and renewal collections are counted by charge date.',
  'Assessment and checkout milestones come from assessment_sessions, stripe_offer_instances, checkout_events and commercial_amount_facts, joined through digests stored at the time of the event.',
  'Lead (newsletter, waitlist) conversion is not linked to journeys in this pass.',
  'An assessment counts only if its session started inside the journey, and each linked session or checkout counts for the earliest journey that linked it. A retake that reuses an earlier session id is not counted again.',
  'Assessment completion time is the session row update time. A completed session touched again after the window is not counted.',
  'CTA clicks cover links and buttons tagged through lib/marketing/cta: CMS module CTAs, start and pricing CTAs, program CTAs, the assessment cover start and the checkout button. The key comes from the destination route only. Untagged elements, form submits and assessment question options are not counted.',
  'Campaigns are recorded only for keys registered in lib/marketing/campaigns.ts. Any other utm_campaign value is grouped as Unregistered campaign; its text is never stored.',
  'Pages served by the app router (for example /journal-waitlist) are not measured in this pass.',
  'Raw rows older than the retention window are rolled into day-level rollups by purge_marketing_raw. This report does not read the rollups, so a period that reaches before the retained raw history is reported as unavailable, not as zero.',
];

const OFFER_LIMITATION =
  'Offer filter: the cohort is journeys whose first landing page promotes this offer, and checkout milestones count this offer only. Purchases of this offer by journeys that first landed elsewhere are counted separately and are not in these rates.';
const COMPLETION_FILTER_LIMITATION =
  'Completion-date activity with a source, channel, campaign or landing filter counts only completions linked to a consented journey matching the filter. Unlinked completions cannot be placed and are not shown.';

const NO_RATES: CohortRates = {
  assessmentStarted: null,
  assessmentCompleted: null,
  checkoutStarted: null,
  checkoutCompleted: null,
  paidVerified: null,
  checkoutCompletion: null,
};

function ratio(numerator: number | null, denominator: number | null): number | null {
  if (numerator == null || denominator == null || denominator <= 0) return null;
  return numerator / denominator;
}

function cohortRates(outcomes: MarketingOutcomes | null, mature: number | null): CohortRates {
  if (!outcomes || !mature) return NO_RATES;
  return {
    assessmentStarted: ratio(outcomes.assessmentStarted, mature),
    assessmentCompleted: ratio(outcomes.assessmentCompleted, mature),
    checkoutStarted: ratio(outcomes.checkoutStarted, mature),
    checkoutCompleted: ratio(outcomes.checkoutCompleted, mature),
    paidVerified: null,
    checkoutCompletion: ratio(outcomes.checkoutCompleted, outcomes.checkoutStarted),
  };
}

function emptyReport(state: MarketingState, reason: string, period: MarketingReport['period']): MarketingReport {
  return {
    state,
    reason,
    source: MARKETING_SOURCE,
    writer: MARKETING_WRITER,
    period,
    windowDays: 30,
    asOfDay: null,
    measurementStartDay: null,
    freshAtDay: null,
    activity: { pageViews: null, ctaClicks: null, sessions: null, journeys: null, byRoute: [], byLanding: [], byCta: [], bySource: [], byDay: [], byWeek: [] },
    cohort: {
      journeys: null,
      mature: null,
      immature: null,
      returning: null,
      assisted: null,
      matureOutcomes: null,
      immatureOutcomesSoFar: null,
      checkoutCompletedDirect: null,
      checkoutCompletedAssisted: null,
      rates: NO_RATES,
    },
    breakdowns: { source: [], channel: [], campaign: [], landing: [] },
    cohortByDay: [],
    coverage: { purchasesStartedInPeriod: null, purchasesLinkedToJourney: null, unmatchedCheckoutLinks: null, unmatchedAssessmentLinks: null },
    completionActivity: { scope: 'all', checkoutCompleted: null, linked: null, unlinked: null, byFirstSource: [] },
    offerScope: null,
    history: { rawRetainedFromDay: null, cohortComplete: true, activityComplete: true },
    excludedProbeEvents: null,
    observedCash: null,
    paymentObservation: 'unavailable',
    limitations: [...LIMITATIONS],
  };
}

export function marketingNotQueried(reason: string): MarketingReport {
  return emptyReport('unavailable', reason, null);
}

type Raw = Record<string, any>;

function reportDay(value: unknown): string | null {
  if (value == null) return null;
  if (!(value instanceof Date) && typeof value !== 'string') throw new Error('report day is not a calendar day');
  const day = calendarDayFromDriver(value);
  if (!day || !isDayKey(day)) throw new Error('report day is not a calendar day');
  return day;
}

function n(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function outcomesFrom(raw: Raw | null | undefined, classifiedPayments: boolean): MarketingOutcomes | null {
  if (!raw) return null;
  const paid = n(raw.paid_verified);
  return {
    assessmentStarted: n(raw.assessment_started),
    assessmentCompleted: n(raw.assessment_completed),
    checkoutStarted: n(raw.checkout_started),
    checkoutCompleted: n(raw.checkout_completed),
    paidVerified: classifiedPayments && Number.isSafeInteger(paid) && paid > 0 ? paid : null,
  };
}

/** Monday-start week, as YYYY-MM-DD, for a YYYY-MM-DD day. */
export function weekStart(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  const offset = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - offset);
  return date.toISOString().slice(0, 10);
}

export function buildMarketingReport(raw: Raw | null, period: { from: string; to: string }, classifiedPayments = false): MarketingReport {
  if (!raw || raw.available !== true) {
    return emptyReport('unavailable', 'The marketing report function returned no result.', period);
  }
  const history = {
    rawRetainedFromDay: reportDay(raw.history?.raw_retained_from_day ?? null),
    cohortComplete: raw.history?.cohort_complete !== false,
    activityComplete: raw.history?.activity_complete !== false,
  };
  if (!history.cohortComplete || !history.activityComplete) {
    const report = emptyReport(
      'unavailable',
      `Raw measurement before ${history.rawRetainedFromDay} has been rolled up on retention, so this period cannot be reported completely. Choose a period starting on or after ${
        history.activityComplete ? history.rawRetainedFromDay : `the 30 days that follow ${history.rawRetainedFromDay}`
      }.`,
      period,
    );
    report.history = history;
    return report;
  }
  const report = emptyReport('measured', '', period);
  report.history = history;
  report.windowDays = n(raw.window_days) || 30;
  report.asOfDay = reportDay(raw.as_of_day ?? null);
  report.measurementStartDay = reportDay(raw.measurement_start_day ?? null);
  report.freshAtDay = reportDay(raw.fresh_at_day ?? null);

  const activity = raw.activity ?? {};
  const byDay = (activity.by_day ?? []).map((row: Raw) => ({ day: reportDay(row.day) ?? '', pageViews: n(row.page_views), sessions: n(row.sessions) }));
  const weeks = new Map<string, number>();
  for (const row of byDay) weeks.set(weekStart(row.day), (weeks.get(weekStart(row.day)) ?? 0) + row.pageViews);
  report.activity = {
    pageViews: n(activity.page_views),
    ctaClicks: n(activity.cta_clicks),
    sessions: n(activity.sessions),
    journeys: n(activity.journeys),
    byRoute: (activity.by_route ?? []).map((row: Raw) => ({ key: String(row.key), pageViews: n(row.page_views), sessions: n(row.sessions) })),
    byLanding: (activity.by_landing ?? []).map((row: Raw) => ({ key: String(row.key), pageViews: n(row.page_views), ctaClicks: n(row.cta_clicks), sessions: n(row.sessions) })),
    byCta: (activity.by_cta ?? []).map((row: Raw) => ({ key: String(row.key), clicks: n(row.clicks), sessions: n(row.sessions) })),
    bySource: (activity.by_source ?? []).map((row: Raw) => ({ key: String(row.key), pageViews: n(row.page_views), sessions: n(row.sessions) })),
    byDay,
    byWeek: Array.from(weeks.entries()).sort(([a], [b]) => a.localeCompare(b)).map(([start, pageViews]) => ({ weekStart: start, pageViews })),
  };

  const cohort = raw.cohort ?? {};
  const matureOutcomes = outcomesFrom(cohort.mature_outcomes, classifiedPayments);
  const immatureOutcomes = outcomesFrom(cohort.immature_outcomes_so_far, classifiedPayments);
  if (matureOutcomes?.paidVerified != null || immatureOutcomes?.paidVerified != null) {
    report.paymentObservation = 'partial';
  }
  const mature = n(cohort.mature);
  report.cohort = {
    journeys: n(cohort.journeys),
    mature,
    immature: n(cohort.immature),
    returning: n(cohort.returning),
    assisted: n(cohort.assisted),
    matureOutcomes,
    immatureOutcomesSoFar: immatureOutcomes,
    checkoutCompletedDirect: n(cohort.mature_outcomes?.checkout_completed_direct),
    checkoutCompletedAssisted: n(cohort.mature_outcomes?.checkout_completed_assisted),
    rates: cohortRates(matureOutcomes, mature),
  };

  for (const row of (raw.breakdowns ?? []) as Raw[]) {
    const dimension = row.dimension as keyof MarketingReport['breakdowns'];
    if (!(dimension in report.breakdowns)) continue;
    const outcomes = outcomesFrom(row, classifiedPayments)!;
    report.breakdowns[dimension].push({
      key: String(row.key),
      journeys: n(row.journeys),
      mature: n(row.mature),
      ...outcomes,
      rates: cohortRates(outcomes, n(row.mature)),
    });
  }

  report.cohortByDay = (raw.cohort_by_day ?? []).map((row: Raw) => ({
    day: reportDay(row.day) ?? '',
    journeys: n(row.journeys),
    mature: n(row.mature),
    checkoutCompleted: n(row.checkout_completed),
    assessmentCompleted: n(row.assessment_completed),
    checkoutCompletedRate: ratio(n(row.checkout_completed), n(row.mature)),
  }));

  const coverage = raw.coverage ?? {};
  report.coverage = {
    purchasesStartedInPeriod: n(coverage.purchases_started_in_period),
    purchasesLinkedToJourney: n(coverage.purchases_linked_to_journey),
    unmatchedCheckoutLinks: n(coverage.unmatched_checkout_links),
    unmatchedAssessmentLinks: n(coverage.unmatched_assessment_links),
  };
  const completion = raw.completion_activity ?? {};
  report.completionActivity = {
    scope: completion.scope === 'linked_matching_filters' ? 'linked_matching_filters' : 'all',
    checkoutCompleted: n(completion.checkout_completed),
    linked: n(completion.linked),
    unlinked: completion.unlinked == null ? null : n(completion.unlinked),
    byFirstSource: (completion.by_first_source ?? []).map((row: Raw) => ({ key: String(row.key), checkoutCompleted: n(row.checkout_completed) })),
  };
  if (report.completionActivity.scope === 'linked_matching_filters') report.limitations.push(COMPLETION_FILTER_LIMITATION);
  report.excludedProbeEvents = n(raw.excluded_probe_events);

  if (!report.measurementStartDay) {
    report.state = 'no_records';
    report.reason = 'No consented visit has been recorded yet. This is not zero traffic.';
  } else if ((report.activity.pageViews ?? 0) === 0 && (report.cohort.journeys ?? 0) === 0) {
    report.state = 'no_records';
    report.reason = 'No consented visit was recorded in this period. This is not zero traffic.';
  }
  if (report.state === 'no_records') {
    report.activity = { ...report.activity, pageViews: null, ctaClicks: null, sessions: null, journeys: null };
    report.cohort = { ...report.cohort, journeys: null, mature: null, immature: null, returning: null, assisted: null };
  }
  return report;
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** A bounded reporting period; open ends default to the last 30 days. */
export function resolveMarketingPeriod(period: PeriodFilter, nowIso: string): { from: string; to: string } | { error: string } {
  const today = chicagoDay(nowIso);
  const to = isDayKey(period.to) ? period.to : today;
  const from = isDayKey(period.from) ? period.from : addDays(to, -(DEFAULT_PERIOD_DAYS - 1));
  if (from > to) return { error: 'The period starts after it ends.' };
  const span = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (span > MAX_PERIOD_DAYS) return { error: `Choose a period of at most ${MAX_PERIOD_DAYS} days for traffic and conversion.` };
  return { from, to };
}

export interface MarketingFilters extends PeriodFilter {
  source?: string;
  channel?: string;
  route?: string;
  offerKey?: string;
}

export type OperationalQuery = <T>(sql: string, params?: unknown[]) => Promise<T[]>;

const CASH_SIGNATURE = 'public.commercial_observed_cash_summary(date,date,timestamptz)';

function observedCashFrom(raw: Raw | null | undefined): ObservedCash | null {
  if (raw?.available !== true) return null;
  const fields = {
    grossCapturedCents: raw.gross_captured_cents,
    firstPaymentCents: raw.first_payment_cents,
    firstAfterTrialCents: raw.first_after_trial_cents,
    renewalCents: raw.renewal_cents,
    unclassifiedCents: raw.unclassified_cents,
    unclassifiedRows: raw.unclassified_rows,
    firstPaymentCheckouts: raw.first_payment_checkouts,
    consentLinkedCents: raw.consent_linked_cents,
    unlinkedCents: raw.unlinked_cents,
  };
  if (Object.values(fields).some(value => !Number.isSafeInteger(value) || value < 0)) return null;
  if (fields.grossCapturedCents <= 0 ||
      fields.grossCapturedCents !== fields.consentLinkedCents + fields.unlinkedCents ||
      fields.grossCapturedCents !== fields.firstPaymentCents + fields.firstAfterTrialCents + fields.renewalCents + fields.unclassifiedCents) return null;
  return fields;
}

const REPORT_SIGNATURE = 'public.marketing_measured_report(date,date,text,text,text,text,text,integer,timestamptz)';

export async function readMarketingReport(filters: MarketingFilters, nowIso: string, query: OperationalQuery): Promise<MarketingReport> {
  const period = resolveMarketingPeriod(filters, nowIso);
  if ('error' in period) return emptyReport('unavailable', period.error, null);
  const installed = await query<{ ok: boolean; cash?: boolean }>(
    'SELECT to_regprocedure($1) IS NOT NULL AS ok, to_regprocedure($2) IS NOT NULL AS cash',
    [REPORT_SIGNATURE, CASH_SIGNATURE],
  );
  if (!installed[0]?.ok) {
    return emptyReport('not_instrumented', 'Migration 012 is not installed in this database, so no consented traffic is stored. A blank is not zero visits.', period);
  }
  const landing = filters.route?.startsWith('/start/') ? filters.route.slice('/start/'.length) : null;
  const cashInstalled = installed[0]?.cash === true;
  const rows = await query<{ report: Raw; cash?: Raw }>(
    `SELECT public.marketing_measured_report($1::date, $2::date, $3, $4, NULL, $5, $6, 30, $7::timestamptz) AS report${
      cashInstalled ? ', public.commercial_observed_cash_summary($1::date, $2::date, $7::timestamptz) AS cash' : ''
    }`,
    [period.from, period.to, filters.source ?? null, filters.channel ?? null, landing, filters.offerKey ?? null, nowIso],
  );
  const report = buildMarketingReport(rows[0]?.report ?? null, period, cashInstalled);
  report.observedCash = observedCashFrom(rows[0]?.cash);
  const offerScope = rows[0]?.report?.offer_scope;
  if (filters.offerKey && offerScope && report.state !== 'unavailable') {
    report.offerScope = { offerKey: filters.offerKey, matureCheckoutCompletedOutsideCohort: n(offerScope.mature_checkout_completed_outside_cohort) };
    report.limitations = [...report.limitations, OFFER_LIMITATION];
  }
  if (filters.route && !landing) {
    report.limitations = [...report.limitations, 'The route filter applies to /start/ landings only. This traffic view is not filtered by route.'];
  }
  return report;
}

/** The Visits row of the measured report, from the same aggregate. */
export function visitsMetric(report: MarketingReport): MeasuredMetric {
  const base = {
    label: 'Visits',
    source: MARKETING_SOURCE,
    writer: MARKETING_WRITER,
    owner: 'Consented first-party measurement',
    freshAt: report.freshAtDay,
    columns: 'session_id, event_type, received_at',
  };
  if (report.state === 'measured') {
    const sessions = report.activity.sessions ?? 0;
    return {
      ...base,
      value: sessions,
      state: sessions === 0 ? 'measured_zero' : 'measured',
      limitation: 'Consented sessions on public pages (30 minutes of inactivity ends a session). Not people and not all traffic.',
    };
  }
  return {
    ...base,
    value: null,
    state: report.state === 'not_instrumented' ? 'not_instrumented' : report.state === 'no_records' ? 'no_records' : 'unavailable',
    limitation: report.reason,
  };
}
