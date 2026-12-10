import {
  buildMarketingReport,
  readMarketingReport,
  resolveMarketingPeriod,
  visitsMetric,
  weekStart,
  type OperationalQuery,
} from '@/lib/commercial/marketingReport';

const PERIOD = { from: '2026-11-01', to: '2026-11-15' };

function raw(overrides: Record<string, unknown> = {}) {
  return {
    available: true,
    window_days: 30,
    as_of_day: '2026-12-07',
    measurement_start_day: '2026-11-02',
    fresh_at_day: '2026-12-01',
    activity: {
      page_views: 5, cta_clicks: 1, sessions: 5, journeys: 5,
      by_route: [], by_landing: [], by_cta: [], by_source: [],
      by_day: [
        { day: '2026-11-02', page_views: 2, sessions: 1 },
        { day: '2026-11-04', page_views: 1, sessions: 1 },
        { day: '2026-11-09', page_views: 2, sessions: 3 },
      ],
    },
    cohort: {
      journeys: 6, mature: 4, immature: 2, returning: 1, assisted: 1,
      mature_outcomes: { assessment_started: 1, assessment_completed: 1, checkout_started: 2, checkout_completed: 1, paid_verified: 0, checkout_completed_direct: 1, checkout_completed_assisted: 0 },
      immature_outcomes_so_far: { assessment_started: 0, assessment_completed: 0, checkout_started: 1, checkout_completed: 1, paid_verified: 1 },
    },
    breakdowns: [
      { dimension: 'source', key: 'organic', journeys: 2, mature: 2, assessment_started: 0, assessment_completed: 0, checkout_started: 2, checkout_completed: 1, paid_verified: 0 },
      { dimension: 'source', key: 'unknown', journeys: 1, mature: 0, assessment_started: 0, assessment_completed: 0, checkout_started: 0, checkout_completed: 0, paid_verified: 0 },
      { dimension: 'landing', key: 'gut-reset', journeys: 1, mature: 1, assessment_started: 0, assessment_completed: 0, checkout_started: 1, checkout_completed: 1, paid_verified: 0 },
    ],
    cohort_by_day: [{ day: '2026-11-02', journeys: 1, mature: 1, checkout_completed: 1, assessment_completed: 0 }],
    coverage: { purchases_started_in_period: 3, purchases_linked_to_journey: 1, unmatched_checkout_links: 0, unmatched_assessment_links: 0 },
    completion_activity: { checkout_completed: 2, by_first_source: [{ key: 'unlinked', checkout_completed: 1 }] },
    excluded_probe_events: 4,
    ...overrides,
  };
}

describe('buildMarketingReport', () => {
  it('keeps historical mature payment coverage unavailable when a newer immature payment has been observed', () => {
    const report = buildMarketingReport(raw(), PERIOD, true);
    expect(report.state).toBe('measured');
    expect(report.cohort.rates).toEqual({
      assessmentStarted: 0.25,
      assessmentCompleted: 0.25,
      checkoutStarted: 0.5,
      checkoutCompleted: 0.25,
      paidVerified: null,
      checkoutCompletion: 0.5,
    });
    expect(report.paymentObservation).toBe('partial');
    expect(report.cohort.matureOutcomes?.paidVerified).toBeNull();
    expect(report.cohort.immatureOutcomesSoFar?.paidVerified).toBe(1);
    expect(report.breakdowns.source[0]).toMatchObject({ paidVerified: null, rates: { paidVerified: null, checkoutCompleted: 0.5 } });
  });

  it('keeps unknown as its own row and gives a cohort with no mature journeys no rate', () => {
    const report = buildMarketingReport(raw(), PERIOD);
    const unknown = report.breakdowns.source.find((row) => row.key === 'unknown')!;
    expect(unknown.journeys).toBe(1);
    expect(unknown.rates.checkoutCompleted).toBeNull();
    expect(report.breakdowns.landing[0].rates.checkoutCompleted).toBe(1);
  });

  it('does not clamp or invent: a fully immature period has no rates', () => {
    const report = buildMarketingReport(raw({ cohort: { journeys: 3, mature: 0, immature: 3, returning: 0, assisted: 0, mature_outcomes: { checkout_completed: 0 }, immature_outcomes_so_far: { checkout_completed: 2 } } }), PERIOD);
    expect(Object.values(report.cohort.rates).every((value) => value === null)).toBe(true);
  });

  it('rolls days into Monday weeks', () => {
    const report = buildMarketingReport(raw(), PERIOD);
    expect(weekStart('2026-11-02')).toBe('2026-11-02');
    expect(weekStart('2026-11-08')).toBe('2026-11-02');
    expect(report.activity.byWeek).toEqual([
      { weekStart: '2026-11-02', pageViews: 3 },
      { weekStart: '2026-11-09', pageViews: 2 },
    ]);
  });

  it('reports no records rather than zero when nothing was measured', () => {
    expect(buildMarketingReport(raw({ measurement_start_day: null }), PERIOD).state).toBe('no_records');
    const empty = buildMarketingReport(raw({ activity: { page_views: 0, sessions: 0 }, cohort: { journeys: 0, mature: 0 } }), PERIOD);
    expect(empty.state).toBe('no_records');
    expect(visitsMetric(empty)).toMatchObject({ state: 'no_records', value: null });
    expect(empty.activity).toMatchObject({ pageViews: null, ctaClicks: null, sessions: null, journeys: null });
    expect(empty.cohort.journeys).toBeNull();
  });

  it('maps measured sessions into the Visits metric', () => {
    expect(visitsMetric(buildMarketingReport(raw(), PERIOD))).toMatchObject({ label: 'Visits', state: 'measured', value: 5 });
  });

  it('reports a period reaching before retained raw history as unavailable, never zero', () => {
    for (const history of [
      { raw_retained_from_day: '2026-11-05', cohort_complete: false, activity_complete: false },
      { raw_retained_from_day: '2026-10-20', cohort_complete: true, activity_complete: false },
    ]) {
      const report = buildMarketingReport(raw({ history }), PERIOD);
      expect(report.state).toBe('unavailable');
      expect(report.reason).toMatch(/rolled up on retention/);
      expect(report.activity.pageViews).toBeNull();
      expect(report.cohort.rates.checkoutCompleted).toBeNull();
      expect(visitsMetric(report)).toMatchObject({ state: 'unavailable', value: null });
    }
  });

  it('marks filtered completion activity as linked-only with no unlinked count', () => {
    const report = buildMarketingReport(
      raw({ completion_activity: { scope: 'linked_matching_filters', checkout_completed: 2, linked: 2, unlinked: null, by_first_source: [] } }),
      PERIOD,
    );
    expect(report.completionActivity).toMatchObject({ scope: 'linked_matching_filters', checkoutCompleted: 2, unlinked: null });
    expect(report.limitations.join(' ')).toMatch(/Unlinked completions cannot be placed/);
  });
});

test.each(['off', undefined])('keeps observed mature payment counts but no percentages with writer configuration %s', (flag) => {
  const env = process.env;
  try {
    process.env = { ...env };
    if (flag === undefined) delete process.env.FD_VERIFIED_CHARGE_LEDGER;
    else process.env.FD_VERIFIED_CHARGE_LEDGER = flag;

    const fixture = raw();
    fixture.cohort.mature_outcomes.paid_verified = 2;
    fixture.breakdowns[0].paid_verified = 1;
    const report = buildMarketingReport(fixture, PERIOD, true);
    expect(report.paymentObservation).toBe('partial');
    expect(report.cohort.matureOutcomes?.paidVerified).toBe(2);
    expect(report.cohort.rates.paidVerified).toBeNull();
    expect(report.breakdowns.source[0]).toMatchObject({ paidVerified: 1, rates: { paidVerified: null, checkoutCompleted: 0.5 } });
    expect(report.limitations.join(' ')).toContain('outside the 720-hour acquisition window');
  } finally {
    process.env = env;
  }
});

describe('resolveMarketingPeriod', () => {
  it('defaults to the last 30 Chicago days and bounds the span', () => {
    expect(resolveMarketingPeriod({}, '2026-12-07T03:00:00Z')).toEqual({ from: '2026-11-07', to: '2026-12-06' });
    expect(resolveMarketingPeriod({ from: '2024-01-01', to: '2026-12-01' }, '2026-12-07T18:00:00Z')).toHaveProperty('error');
    expect(resolveMarketingPeriod({ from: '2026-12-02', to: '2026-12-01' }, '2026-12-07T18:00:00Z')).toHaveProperty('error');
  });
});

describe('readMarketingReport', () => {
  it('reports not instrumented when migration 012 is absent', async () => {
    const query: OperationalQuery = async <T,>() => [{ ok: false }] as unknown as T[];
    const report = await readMarketingReport({}, '2026-12-07T18:00:00Z', query);
    expect(report.state).toBe('not_instrumented');
    expect(visitsMetric(report).state).toBe('not_instrumented');
  });

  it('passes bounded filters and maps a /start route to its landing key', async () => {
    const calls: unknown[][] = [];
    const query: OperationalQuery = async <T,>(sql: string, params: unknown[] = []) => {
      calls.push(params);
      return (sql.includes('to_regprocedure') ? [{ ok: true }] : [{ report: raw() }]) as unknown as T[];
    };
    const report = await readMarketingReport({ ...PERIOD, source: 'organic', route: '/start/gut-reset', offerKey: 'fd-program' }, '2026-12-07T18:00:00Z', query);
    expect(report.state).toBe('measured');
    expect(calls[1]).toEqual(['2026-11-01', '2026-11-15', 'organic', null, 'gut-reset', 'fd-program', '2026-12-07T18:00:00Z']);
    const unfiltered = await readMarketingReport({ ...PERIOD, route: '/programs' }, '2026-12-07T18:00:00Z', query);
    expect(unfiltered.limitations.join(' ')).toMatch(/not filtered by route/);
    expect(unfiltered.offerScope).toBeNull();
  });

  it('labels an offer-filtered report with its cohort basis and purchases outside it', async () => {
    const query: OperationalQuery = async <T,>(sql: string) =>
      (sql.includes('to_regprocedure')
        ? [{ ok: true }]
        : [{ report: raw({ offer_scope: { cohort_basis: 'first_landing_offer', mature_checkout_completed_outside_cohort: 3 } }) }]) as unknown as T[];
    const report = await readMarketingReport({ ...PERIOD, offerKey: 'fd-program' }, '2026-12-07T18:00:00Z', query);
    expect(report.offerScope).toEqual({ offerKey: 'fd-program', matureCheckoutCompletedOutsideCohort: 3 });
    expect(report.limitations.join(' ')).toMatch(/first landing page promotes this offer/);
  });
});

test('keeps verified first payment unavailable on the legacy report and observed cash independent of traffic coverage', async () => {
  expect(buildMarketingReport(raw(), PERIOD).cohort.rates.paidVerified).toBeNull();
  const cash = { available: true, gross_captured_cents: 900, first_payment_cents: 300, first_after_trial_cents: 200,
    renewal_cents: 200, unclassified_cents: 200, unclassified_rows: 1, first_payment_checkouts: 2,
    consent_linked_cents: 500, unlinked_cents: 400 };
  const query: OperationalQuery = async <T,>(sql: string) => (sql.includes('to_regprocedure')
    ? [{ ok: true, cash: true }]
    : [{ report: raw({ measurement_start_day: null }), cash }]) as unknown as T[];
  const report = await readMarketingReport(PERIOD, '2026-12-07T18:00:00Z', query);
  expect(report.state).toBe('no_records');
  expect(report.observedCash).toMatchObject({ grossCapturedCents: 900, firstPaymentCheckouts: 2, renewalCents: 200 });
  const empty: OperationalQuery = async <T,>(sql: string) => (sql.includes('to_regprocedure')
    ? [{ ok: true, cash: true }]
    : [{ report: raw({ cohort: { mature: 4, mature_outcomes: { paid_verified: 0 } } }), cash: { available: false } }]) as unknown as T[];
  const unobserved = await readMarketingReport(PERIOD, '2026-12-07T18:00:00Z', empty);
  expect(unobserved.observedCash).toBeNull();
  expect(unobserved.paymentObservation).toBe('unavailable');
  expect(unobserved.cohort.rates.paidVerified).toBeNull();
});
