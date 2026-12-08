import { assertMarketingSafe } from '@/lib/commercial/permissions';
import { chicagoDay, inPeriod, type PeriodFilter } from '@/lib/commercial/reportingPeriod';
import type { CheckoutFact } from '@/lib/commercial/reconciliation';

export interface PageViewFact {
  id: string;
  route: string;
  occurredAt: string;
  acquisitionSource: CheckoutFact['acquisitionSource'];
  accessChannel: CheckoutFact['accessChannel'];
}

export interface LandingPageRecord {
  id: string;
  route: string;
  version: string;
  classification: 'issue-led' | 'offer-led' | 'product-for-prospects' | 'resource' | 'program';
  publication: 'draft' | 'published' | 'archived';
  offerKey: string | null;
  primaryCta: string;
  objective: 'assessment' | 'trial' | 'enrollment' | 'waitlist' | 'resource';
  /** True when this page is only a waitlist and must not be read as a live offer. */
  waitlistOnly: boolean;
}

export interface AssessmentObservation {
  id: string;
  occurredAt: string;
  status: 'completed' | 'abandoned';
  /** Question position only. Never an answer. */
  questionIndex: number | null;
  version: string;
}

export interface TrafficFilters extends PeriodFilter {
  source?: CheckoutFact['acquisitionSource'];
  channel?: CheckoutFact['accessChannel'];
  route?: string;
  offerKey?: string;
}

export interface LandingPerformance {
  route: string;
  classification: LandingPageRecord['classification'];
  publication: LandingPageRecord['publication'];
  objective: LandingPageRecord['objective'];
  views: number | null;
  checkoutsCompleted: number;
  /**
   * Unpublished. Commercial page views and completed checkouts are not joined
   * by session, so their quotient is not a landing conversion.
   */
  conversion: null;
  conversionReason: string;
  viewSource: 'commercial_page_views' | 'not_instrumented';
}

export interface TrafficReport {
  filters: TrafficFilters;
  reportingZone: 'America/Chicago';
  started: number;
  completed: number;
  failed: number;
  completionRatio: number | null;
  bySource: Array<{ source: string; started: number; completed: number }>;
  byChannel: Array<{ channel: string; started: number; completed: number }>;
  byJourney: Array<{ journey: string; completed: number }>;
  landings: LandingPerformance[];
  assessment: {
    completed: number;
    abandoned: number;
    completionRate: number | null;
    abandonmentByQuestion: Array<{ questionIndex: number; count: number }>;
    /** Event-name rates stay unpublished until the live column contract is confirmed. */
    eventRates: null;
    eventRateReason: string;
  };
  /** Trial-to-paid needs a trial object joined to a charge. It is not inferred. */
  trialToPaid: null;
  /** Days that have a stored checkout event in the selected period. Missing days are omitted. */
  trend: Array<{ day: string; started: number; completed: number }>;
}

export function matchesCheckout(row: CheckoutFact, filters: TrafficFilters): boolean {
  if (!inPeriod(row.occurredAt, filters)) return false;
  if (filters.source && row.acquisitionSource !== filters.source) return false;
  if (filters.channel && row.accessChannel !== filters.channel) return false;
  if (filters.offerKey && row.offerKey !== filters.offerKey) return false;
  if (filters.route && row.placement !== filters.route) return false;
  return true;
}

export function buildTrafficReport(
  checkouts: CheckoutFact[],
  views: PageViewFact[],
  landings: LandingPageRecord[],
  assessments: AssessmentObservation[],
  filters: TrafficFilters,
): TrafficReport {
  const rows = checkouts.filter((row) => matchesCheckout(row, filters));
  const sessions = (type: CheckoutFact['eventType']) =>
    new Set(rows.filter((row) => row.eventType === type).map((row) => row.sessionId));
  const started = sessions('checkout_started');
  const completed = sessions('checkout_completed');
  const failed = sessions('checkout_failed');

  const sources = ['organic', 'direct', 'email', 'social', 'affiliate', 'unknown'] as const;
  const channels = ['web', 'native', 'ai_agent', 'unknown'] as const;
  const journeys = ['direct', 'assisted', 'unknown'] as const;

  const viewRows = views.filter((row) => {
    if (!inPeriod(row.occurredAt, filters)) return false;
    if (filters.source && row.acquisitionSource !== filters.source) return false;
    if (filters.channel && row.accessChannel !== filters.channel) return false;
    if (filters.route && row.route !== filters.route) return false;
    return true;
  });

  const landingReports: LandingPerformance[] = landings
    .filter((page) => !filters.route || page.route === filters.route)
    .map((page) => {
      const pageViews = viewRows.filter((row) => row.route === page.route);
      const instrumented = views.some((row) => row.route === page.route);
      const checkoutsCompleted = new Set(
        rows
          .filter((row) => row.eventType === 'checkout_completed' && row.placement === page.route)
          .map((row) => row.sessionId),
      ).size;
      const viewCount = instrumented ? pageViews.length : null;
      return {
        route: page.route,
        classification: page.classification,
        publication: page.publication,
        objective: page.objective,
        views: viewCount,
        checkoutsCompleted,
        conversion: null,
        conversionReason: instrumented
          ? 'Commercial page views and completed checkouts are separate writers and are not joined by session. Their quotient is not a landing conversion. Site visits are not instrumented.'
          : 'No commercial page view is stored for this route. Site visits are not instrumented. This is not zero conversion.',
        viewSource: instrumented ? 'commercial_page_views' : 'not_instrumented',
      };
    });

  const assessmentRows = assessments.filter((row) => inPeriod(row.occurredAt, filters));
  const assessmentCompleted = assessmentRows.filter((row) => row.status === 'completed').length;
  const assessmentAbandoned = assessmentRows.filter((row) => row.status === 'abandoned').length;
  const assessmentDenom = assessmentCompleted + assessmentAbandoned;
  const abandonment = new Map<number, number>();
  for (const row of assessmentRows) {
    if (row.status !== 'abandoned' || row.questionIndex == null) continue;
    abandonment.set(row.questionIndex, (abandonment.get(row.questionIndex) ?? 0) + 1);
  }

  const report: TrafficReport = {
    filters,
    reportingZone: 'America/Chicago',
    started: started.size,
    completed: completed.size,
    failed: failed.size,
    completionRatio: started.size === 0 ? null : completed.size / started.size,
    bySource: sources.map((source) => ({
      source,
      started: new Set(rows.filter((row) => row.eventType === 'checkout_started' && row.acquisitionSource === source).map((row) => row.sessionId)).size,
      completed: new Set(rows.filter((row) => row.eventType === 'checkout_completed' && row.acquisitionSource === source).map((row) => row.sessionId)).size,
    })),
    byChannel: channels.map((channel) => ({
      channel,
      started: new Set(rows.filter((row) => row.eventType === 'checkout_started' && row.accessChannel === channel).map((row) => row.sessionId)).size,
      completed: new Set(rows.filter((row) => row.eventType === 'checkout_completed' && row.accessChannel === channel).map((row) => row.sessionId)).size,
    })),
    byJourney: journeys.map((journey) => ({
      journey,
      completed: new Set(rows.filter((row) => row.eventType === 'checkout_completed' && row.journey === journey).map((row) => row.sessionId)).size,
    })),
    landings: landingReports,
    assessment: {
      completed: assessmentCompleted,
      abandoned: assessmentAbandoned,
      completionRate: assessmentDenom === 0 ? null : assessmentCompleted / assessmentDenom,
      abandonmentByQuestion: Array.from(abandonment.entries())
        .map(([questionIndex, count]) => ({ questionIndex, count }))
        .sort((a, b) => a.questionIndex - b.questionIndex),
      eventRates: null,
      eventRateReason:
        'Assessment event rates stay unpublished until the live assessment_events columns match this release. Submissions and sessions above are the aggregate source.',
    },
    trialToPaid: null,
    trend: trendFrom(rows),
  };

  assertMarketingSafe({
    completed: report.assessment.completed,
    abandoned: report.assessment.abandoned,
  });
  return report;
}

function trendFrom(rows: CheckoutFact[]): TrafficReport['trend'] {
  const days = new Map<string, { started: Set<string>; completed: Set<string> }>();
  for (const row of rows) {
    const day = chicagoDay(row.occurredAt);
    if (!day) continue;
    const bucket = days.get(day) ?? { started: new Set<string>(), completed: new Set<string>() };
    if (row.eventType === 'checkout_started') bucket.started.add(row.sessionId);
    if (row.eventType === 'checkout_completed') bucket.completed.add(row.sessionId);
    days.set(day, bucket);
  }
  return Array.from(days.entries())
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([day, bucket]) => ({ day, started: bucket.started.size, completed: bucket.completed.size }));
}
