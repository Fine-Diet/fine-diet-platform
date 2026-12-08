import type { MeasuredMetric } from '@/lib/commercial/measuredReport';
import { chicagoDay, isDayKey, type PeriodFilter } from '@/lib/commercial/reportingPeriod';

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
  paidVerified: number;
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
  completionActivity: { checkoutCompleted: number | null; byFirstSource: Array<{ key: string; checkoutCompleted: number }> };
  excludedProbeEvents: number | null;
  limitations: string[];
}

const LIMITATIONS = [
  'Counts consented, non-automated public visits only. Declined, GPC, admin, preview and bot traffic is not recorded, so totals understate all traffic.',
  'A journey is one browser for up to 30 days from its first consented visit. It is not a person: no account, email or device stitching.',
  'Conversion is first-touch: the journey keeps the source of its first session. Rates use only mature cohorts whose full window has elapsed.',
  'Checkout completed is not paid. Paid requires a stored Stripe charge amount for the same checkout session.',
  'Assessment and checkout milestones come from assessment_sessions, stripe_offer_instances, checkout_events and commercial_amount_facts, joined through digests stored at the time of the event.',
  'Lead (newsletter, waitlist) conversion is not linked to journeys in this pass.',
  'An assessment counts only if its session started inside the journey, and each linked session or checkout counts for the earliest journey that linked it. A retake that reuses an earlier session id is not counted again.',
  'Assessment completion time is the session row update time. A completed session touched again after the window is not counted.',
  'CTA clicks cover elements tagged with data-analytics-cta only (currently the checkout button). Untagged CMS buttons are not counted.',
  'The offer filter narrows checkout and paid milestones; the cohort itself is not filtered by offer.',
  'Completion-date activity is not filtered by source, channel, campaign or landing.',
  'Pages served by the app router (for example /journal-waitlist) are not measured in this pass.',
  'Raw rows older than the retention window are rolled up by purge_marketing_raw. This report reads raw rows only, so older periods show no records.',
];

const NO_RATES: CohortRates = {
  assessmentStarted: null,
  assessmentCompleted: null,
  checkoutStarted: null,
  checkoutCompleted: null,
  paidVerified: null,
  checkoutCompletion: null,
};

function ratio(numerator: number, denominator: number | null): number | null {
  if (denominator == null || denominator <= 0) return null;
  return numerator / denominator;
}

function cohortRates(outcomes: MarketingOutcomes | null, mature: number | null): CohortRates {
  if (!outcomes || !mature) return NO_RATES;
  return {
    assessmentStarted: ratio(outcomes.assessmentStarted, mature),
    assessmentCompleted: ratio(outcomes.assessmentCompleted, mature),
    checkoutStarted: ratio(outcomes.checkoutStarted, mature),
    checkoutCompleted: ratio(outcomes.checkoutCompleted, mature),
    paidVerified: ratio(outcomes.paidVerified, mature),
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
    completionActivity: { checkoutCompleted: null, byFirstSource: [] },
    excludedProbeEvents: null,
    limitations: LIMITATIONS,
  };
}

export function marketingNotQueried(reason: string): MarketingReport {
  return emptyReport('unavailable', reason, null);
}

type Raw = Record<string, any>;

function n(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function outcomesFrom(raw: Raw | null | undefined): MarketingOutcomes | null {
  if (!raw) return null;
  return {
    assessmentStarted: n(raw.assessment_started),
    assessmentCompleted: n(raw.assessment_completed),
    checkoutStarted: n(raw.checkout_started),
    checkoutCompleted: n(raw.checkout_completed),
    paidVerified: n(raw.paid_verified),
  };
}

/** Monday-start week, as YYYY-MM-DD, for a YYYY-MM-DD day. */
export function weekStart(day: string): string {
  const date = new Date(`${day}T12:00:00Z`);
  const offset = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - offset);
  return date.toISOString().slice(0, 10);
}

export function buildMarketingReport(raw: Raw | null, period: { from: string; to: string }): MarketingReport {
  if (!raw || raw.available !== true) {
    return emptyReport('unavailable', 'The marketing report function returned no result.', period);
  }
  const report = emptyReport('measured', '', period);
  report.windowDays = n(raw.window_days) || 30;
  report.asOfDay = raw.as_of_day ?? null;
  report.measurementStartDay = raw.measurement_start_day ?? null;
  report.freshAtDay = raw.fresh_at_day ?? null;

  const activity = raw.activity ?? {};
  const byDay = (activity.by_day ?? []).map((row: Raw) => ({ day: String(row.day), pageViews: n(row.page_views), sessions: n(row.sessions) }));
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
  const matureOutcomes = outcomesFrom(cohort.mature_outcomes);
  const mature = n(cohort.mature);
  report.cohort = {
    journeys: n(cohort.journeys),
    mature,
    immature: n(cohort.immature),
    returning: n(cohort.returning),
    assisted: n(cohort.assisted),
    matureOutcomes,
    immatureOutcomesSoFar: outcomesFrom(cohort.immature_outcomes_so_far),
    checkoutCompletedDirect: n(cohort.mature_outcomes?.checkout_completed_direct),
    checkoutCompletedAssisted: n(cohort.mature_outcomes?.checkout_completed_assisted),
    rates: cohortRates(matureOutcomes, mature),
  };

  for (const row of (raw.breakdowns ?? []) as Raw[]) {
    const dimension = row.dimension as keyof MarketingReport['breakdowns'];
    if (!(dimension in report.breakdowns)) continue;
    const outcomes = outcomesFrom(row)!;
    report.breakdowns[dimension].push({
      key: String(row.key),
      journeys: n(row.journeys),
      mature: n(row.mature),
      ...outcomes,
      rates: cohortRates(outcomes, n(row.mature)),
    });
  }

  report.cohortByDay = (raw.cohort_by_day ?? []).map((row: Raw) => ({
    day: String(row.day),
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
  report.completionActivity = {
    checkoutCompleted: n(raw.completion_activity?.checkout_completed),
    byFirstSource: (raw.completion_activity?.by_first_source ?? []).map((row: Raw) => ({ key: String(row.key), checkoutCompleted: n(row.checkout_completed) })),
  };
  report.excludedProbeEvents = n(raw.excluded_probe_events);

  if (!report.measurementStartDay) {
    report.state = 'no_records';
    report.reason = 'No consented visit has been recorded yet. This is not zero traffic.';
  } else if ((report.activity.pageViews ?? 0) === 0 && (report.cohort.journeys ?? 0) === 0) {
    report.state = 'no_records';
    report.reason = 'No consented visit was recorded in this period. This is not zero traffic.';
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

const REPORT_SIGNATURE = 'public.marketing_measured_report(date,date,text,text,text,text,text,integer,timestamptz)';

export async function readMarketingReport(filters: MarketingFilters, nowIso: string, query: OperationalQuery): Promise<MarketingReport> {
  const period = resolveMarketingPeriod(filters, nowIso);
  if ('error' in period) return emptyReport('unavailable', period.error, null);
  const installed = await query<{ ok: boolean }>(`SELECT to_regprocedure($1) IS NOT NULL AS ok`, [REPORT_SIGNATURE]);
  if (!installed[0]?.ok) {
    return emptyReport('not_instrumented', 'Migration 012 is not installed in this database, so no consented traffic is stored. A blank is not zero visits.', period);
  }
  const landing = filters.route?.startsWith('/start/') ? filters.route.slice('/start/'.length) : null;
  const rows = await query<{ report: Raw }>(
    `SELECT public.marketing_measured_report($1::date, $2::date, $3, $4, NULL, $5, $6, 30, $7::timestamptz) AS report`,
    [period.from, period.to, filters.source ?? null, filters.channel ?? null, landing, filters.offerKey ?? null, nowIso],
  );
  const report = buildMarketingReport(rows[0]?.report ?? null, period);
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
