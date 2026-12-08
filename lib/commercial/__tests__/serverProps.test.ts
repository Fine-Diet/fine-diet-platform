import { buildMarketingReport } from '@/lib/commercial/marketingReport';
import { buildMeasuredReport } from '@/lib/commercial/measuredReport';
import { driverTimestamp } from '@/lib/commercial/reportingPeriod';

function rejectDates(value: unknown, path: string): void {
  if (value instanceof Date) throw new Error(`${path} is a Date`);
  if (value instanceof Error || typeof value === 'function') throw new Error(`${path} is not a prop`);
  if (Array.isArray(value)) {
    value.forEach((item, index) => rejectDates(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) rejectDates(child, `${path}.${key}`);
  }
}

describe('commercial server props', () => {
  test('a driver Date becomes a UTC timestamp and null freshness stays null', () => {
    const stamp = new Date('2026-12-08T15:04:00.000Z');
    const measured = buildMeasuredReport({
      queried: true,
      reason: '',
      checkout: [{ key: 'checkout_started', n: 1 }],
      assessments: [],
      purchases: null,
      peopleEvents: [],
      waitlist: [],
      entitlements: [],
      amounts: [],
      renewalStored: 0,
      renewalRenewed: 0,
      freshness: { checkout: stamp, purchases: null },
    });
    const props = {
      denied: false as const,
      email: 'operator@example.com',
      view: {
        measured,
        marketing: buildMarketingReport({
          available: true,
          window_days: 30,
          as_of_day: new Date(Date.UTC(2026, 11, 8)),
          measurement_start_day: '2026-12-07',
          fresh_at_day: new Date(Date.UTC(2026, 11, 8)),
          history: { raw_retained_from_day: null, cohort_complete: true, activity_complete: true },
          activity: {
            page_views: 1, cta_clicks: 0, sessions: 1, journeys: 1,
            by_route: [], by_landing: [], by_cta: [], by_source: [],
            by_day: [{ day: new Date(Date.UTC(2026, 11, 8)), page_views: 1, sessions: 1 }],
          },
          cohort: {
            journeys: 1, mature: 0, immature: 1, returning: 0, assisted: 0,
            mature_outcomes: { assessment_started: 0, assessment_completed: 0, checkout_started: 0, checkout_completed: 0, paid_verified: 0 },
            immature_outcomes_so_far: { assessment_started: 1, assessment_completed: 0, checkout_started: 0, checkout_completed: 0, paid_verified: 0 },
          },
          breakdowns: [],
          cohort_by_day: [{ day: new Date(Date.UTC(2026, 11, 8)), journeys: 1, mature: 0, checkout_completed: 0, assessment_completed: 0 }],
          coverage: {},
          completion_activity: { scope: 'all', checkout_completed: 0, linked: 0, unlinked: 0, by_first_source: [] },
        }, { from: '2026-12-07', to: '2026-12-08' }),
      },
    };

    expect(measured.metrics[0].freshAt).toBe('2026-12-08T15:04:00.000Z');
    expect(measured.metrics.find((metric) => metric.label === 'Purchases active')?.freshAt).toBeNull();
    expect(props.view.marketing.freshAtDay).toBe('2026-12-08');
    expect(props.view.marketing.activity.byDay[0].day).toBe('2026-12-08');
    expect(props.view.marketing.cohort.mature).toBe(0);
    expect(props.view.marketing.cohort.rates.checkoutCompleted).toBeNull();
    expect(() => rejectDates(props, 'props')).not.toThrow();
    expect(JSON.parse(JSON.stringify(props))).toEqual(props);
    expect(driverTimestamp(null)).toBeNull();
    expect(() => driverTimestamp(new Date(Number.NaN))).toThrow('measurement freshness is not a valid timestamp');
    expect(() => driverTimestamp({ at: stamp })).toThrow('measurement freshness is not a timestamp');
  });
});
