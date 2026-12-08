import { describe, expect, test } from '@jest/globals';

import { createEmptyOperationalState } from '@/lib/commercial/fixtures';
import { buildCommercialIntelligence } from '@/lib/commercial/intelligence';
import { calendarDayFromDriver } from '@/lib/commercial/reportingPeriod';
import { missingCommercialTransactions } from '@/lib/commercial/reconciliation';
import type { CommercialOffer, CommercialState, CostLine } from '@/lib/commercial/types';

const NOVEMBER = { from: '2026-11-01', to: '2026-11-30' };
const DECEMBER = { from: '2026-12-01', to: '2026-12-31' };
const JANUARY = { from: '2026-01-01', to: '2026-01-31' };
const NOVEMBER_AT = '2026-11-16T18:00:00.000Z';
const DECEMBER_AT = '2026-12-16T18:00:00.000Z';
const ROUTE = '/start/seasonal-programs';

function offer(offerKey: string, name: string, category: CommercialOffer['category'], targets: CommercialOffer['targets'] = []): CommercialOffer {
  return {
    id: `offer-${offerKey}`,
    offerKey,
    name,
    category,
    acceptance: 'accepted',
    deployment: 'not_deployed',
    channelAvailable: false,
    waitlistOnly: false,
    liveActivationAuthorized: false,
    createdAt: '2026-11-01T16:00:00.000Z',
    prices: [],
    targets,
  };
}

function cost(id: string, kind: CostLine['kind'], amountCents: number | null, effectiveOn: string | null): CostLine {
  if (amountCents == null) {
    return { id, kind, amountCents: null, source: 'not_stored', note: 'Not stored.', enteredBy: null, effectiveOn };
  }
  return {
    id,
    kind,
    amountCents,
    source: 'governed_input',
    note: 'Synthetic staging proof.',
    enteredBy: 'staging-proof',
    effectiveOn,
  };
}

function proofState(): CommercialState {
  const state = createEmptyOperationalState();
  state.offers = [
    offer('nutrition-os', 'Nutrition OS', 'Nutrition OS'),
    offer('seasonal-programs', 'Seasonal Programs', 'Nutrition OS', [
      {
        id: 'kpi-season-completion',
        version: 1,
        label: 'Checkout completion',
        comparator: 'at_least',
        low: 0.5,
        high: null,
        unit: 'ratio',
        actual: null,
        actualSource: 'checkout_completion',
      },
      {
        id: 'kpi-season-unknown',
        version: 1,
        label: 'Renewal rate',
        comparator: 'at_least',
        low: 1,
        high: null,
        unit: 'count',
        actual: null,
        actualSource: 'not_a_metric',
      },
      {
        id: 'kpi-season-renewal',
        version: 1,
        label: 'Revenue',
        comparator: 'at_least',
        low: 0,
        high: null,
        unit: 'ratio',
        actual: null,
        actualSource: 'renewal_rate',
      },
    ]),
    offer('integrative-care', 'Integrative Care', 'Integrative Care'),
  ];
  state.checkouts = [
    checkout('synthetic_cs_season_nov', 'checkout_started', NOVEMBER_AT, 'seasonal-programs'),
    checkout('synthetic_cs_season_nov', 'checkout_completed', NOVEMBER_AT, 'seasonal-programs'),
    checkout('synthetic_cs_integrative_nov', 'checkout_started', NOVEMBER_AT, 'integrative-care'),
    checkout('synthetic_cs_season_dec', 'checkout_started', DECEMBER_AT, 'seasonal-programs'),
    checkout('synthetic_cs_season_dec', 'checkout_completed', DECEMBER_AT, 'seasonal-programs'),
  ];
  state.amounts = [
    amount('synthetic_ch_season_nov', 'synthetic_cs_season_nov', 'charge', 10000, NOVEMBER_AT),
    amount('synthetic_re_season_nov', 'synthetic_cs_season_nov', 'refund', 500, NOVEMBER_AT),
    amount('synthetic_dp_season_nov', 'synthetic_cs_season_nov', 'dispute', 200, NOVEMBER_AT),
    amount('synthetic_ch_season_dec', 'synthetic_cs_season_dec', 'charge', 7000, DECEMBER_AT),
  ];
  state.pageViews = [
    {
      id: 'view-season-nov',
      route: ROUTE,
      occurredAt: NOVEMBER_AT,
      acquisitionSource: 'email',
      accessChannel: 'web',
    },
  ];
  state.landings = [
    {
      id: 'landing-season',
      route: ROUTE,
      version: 'synthetic-staging',
      classification: 'offer-led',
      publication: 'draft',
      offerKey: 'seasonal-programs',
      primaryCta: 'Internal staging proof',
      objective: 'enrollment',
      waitlistOnly: false,
    },
  ];
  state.assessments = [
    { id: 'assessment-nov', occurredAt: NOVEMBER_AT, status: 'completed', questionIndex: null, version: 'synthetic-staging' },
  ];
  state.renewals = [
    { id: 'renewal-nov', offerKey: 'seasonal-programs', termStartedAt: NOVEMBER_AT, renewed: true, source: 'stored_renewal_fact' },
    { id: 'renewal-dec', offerKey: 'seasonal-programs', termStartedAt: DECEMBER_AT, renewed: false, source: 'stored_renewal_fact' },
  ];
  state.costs = [
    cost('cost-proc-nov', 'processing', 300, '2026-11-15'),
    cost('cost-del-nov', 'delivery', 400, '2026-11-15'),
    cost('cost-prac-nov', 'practitioner_replacement', 2500, '2026-11-15'),
    cost('cost-proc-dec', 'processing', 999, '2026-12-15'),
    cost('cost-proc-undated', 'processing', 1, null),
    cost('cost-del-undated', 'delivery', 2, null),
    cost('cost-prac-undated', 'practitioner_replacement', 3, null),
  ];
  return state;
}

function checkout(
  sessionId: string,
  eventType: 'checkout_started' | 'checkout_completed',
  occurredAt: string,
  offerKey: string,
): CommercialState['checkouts'][number] {
  return {
    id: `checkout-${sessionId}-${eventType}`,
    sessionId,
    eventType,
    occurredAt,
    offerKey,
    priceOptionKey: null,
    acquisitionSource: 'email',
    accessChannel: 'web',
    placement: ROUTE,
    journey: 'direct',
  };
}

function amount(
  stripeObjectId: string,
  checkoutSessionId: string,
  kind: 'charge' | 'refund' | 'dispute',
  amountCents: number,
  occurredAt: string,
): CommercialState['amounts'][number] {
  return {
    id: `amount-${stripeObjectId}`,
    stripeObjectId,
    checkoutSessionId,
    kind,
    amountCents,
    currency: 'usd',
    occurredAt,
    source: 'stripe_amount_ledger',
  };
}

function row(report: ReturnType<typeof buildCommercialIntelligence>, topic: string) {
  const found = report.rows.find((item) => item.topic === topic);
  if (!found) throw new Error(`Missing ${topic}`);
  return found;
}

describe('commercial intelligence', () => {
  test('November uses linked synthetic rows and leaves December and undated costs out', () => {
    const report = buildCommercialIntelligence(proofState(), NOVEMBER);
    expect(row(report, 'Site visits')).toMatchObject({ state: 'not_instrumented', value: null });
    expect(row(report, 'Checkout started')).toMatchObject({ state: 'measured', value: 2 });
    expect(row(report, 'Checkout completed')).toMatchObject({ state: 'measured', value: 1 });
    expect(row(report, 'Checkout completion')).toMatchObject({ state: 'measured', value: 0.5 });
    expect(row(report, 'Landing conversion').limitation).toContain('not a landing conversion');
    expect(row(report, 'Landing conversion').scope).toContain('Page views do not store an offer');
    expect(row(report, 'Landing conversion')).toMatchObject({ state: 'unavailable', value: null });
    expect(row(report, 'Assessment conversion')).toMatchObject({ state: 'measured', value: 1 });
    expect(row(report, 'Gross charges')).toMatchObject({ state: 'measured', value: 10000 });
    expect(row(report, 'Refunds')).toMatchObject({ state: 'measured', value: 500 });
    expect(row(report, 'Disputes')).toMatchObject({ state: 'measured', value: 200 });
    expect(row(report, 'Collected cash')).toMatchObject({ state: 'measured', value: 10000 });
    expect(row(report, 'Net cash')).toMatchObject({ state: 'measured', value: 9300 });
    expect(row(report, 'Revenue')).toMatchObject({ state: 'unavailable', value: null });
    expect(row(report, 'Renewal rate')).toMatchObject({ state: 'measured', value: 1 });
    expect(row(report, 'Processing')).toMatchObject({ value: 300 });
    expect(row(report, 'Delivery')).toMatchObject({ value: 400 });
    expect(row(report, 'Practitioner replacement')).toMatchObject({ value: 2500 });
    expect(row(report, 'Practitioner replacement score')).toMatchObject({ state: 'measured', value: 2500 });
    expect(row(report, 'Partial contribution')).toMatchObject({ state: 'measured', value: 6100 });
    expect(row(report, 'Fully reconciled contribution')).toMatchObject({ state: 'measured', value: 6100 });
    expect(row(report, 'Gross charges').scope).toContain('2026-11-01 through 2026-11-30');
    expect(row(report, 'Processing').scope).toContain('Costs are company totals');
    expect(row(report, 'Operating margin')).toMatchObject({ state: 'unavailable', value: null });
    expect(report.partnerAttribution).toBeNull();
    const seasonal = report.offers.find((item) => item.offerKey === 'seasonal-programs');
    const integrative = report.offers.find((item) => item.offerKey === 'integrative-care');
    const nutrition = report.offers.find((item) => item.offerKey === 'nutrition-os');
    expect(seasonal).toMatchObject({
      completed: 1,
      collectedCashCents: 10000,
      refundCents: 500,
      disputeCents: 200,
      renewalRate: 1,
      contributionCents: null,
    });
    expect(integrative).toMatchObject({ started: 1, completed: 0, collectedCashCents: null, contributionCents: null });
    expect(nutrition).toMatchObject({ started: null, completed: null, collectedCashCents: null, contributionCents: null });
    expect(report.comparisons.find((item) => item.targetId === 'kpi-season-completion')).toMatchObject({
      actual: 1,
      met: true,
      actualSource: 'checkout_completion',
    });
    expect(report.comparisons.find((item) => item.targetId === 'kpi-season-completion')?.scope).toContain('offer seasonal-programs');
    expect(report.comparisons.find((item) => item.targetId === 'kpi-season-unknown')).toMatchObject({
      actual: null,
      met: null,
    });
    expect(report.comparisons.find((item) => item.targetId === 'kpi-season-unknown')?.scope).toContain('not a recognized metric');
    expect(report.comparisons.find((item) => item.targetId === 'kpi-season-unknown')?.scope).not.toContain('Renewal facts');
    expect(report.comparisons.find((item) => item.targetId === 'kpi-season-renewal')?.scope).toContain('Renewal facts do not store source');
    const offered = buildCommercialIntelligence(proofState(), { ...NOVEMBER, offerKey: 'seasonal-programs' });
    expect(row(offered, 'Landing conversion').scope).toContain('selects completed checkouts only');
    expect(report.attribution.find((item) => item.source === 'email')).toMatchObject({ started: 2, completed: 1 });
  });

  test('December excludes November cash and leaves contribution unavailable', () => {
    const report = buildCommercialIntelligence(proofState(), DECEMBER);
    expect(row(report, 'Collected cash')).toMatchObject({ state: 'measured', value: 7000 });
    expect(row(report, 'Gross charges')).toMatchObject({ value: 7000 });
    expect(row(report, 'Net cash')).toMatchObject({ state: 'unavailable', value: null });
    expect(row(report, 'Refunds').state).toBe('no_records');
    expect(row(report, 'Refunds').value).toBeNull();
    expect(row(report, 'Disputes').value).toBeNull();
    expect(row(report, 'Processing')).toMatchObject({ value: 999 });
    expect(row(report, 'Partial contribution')).toMatchObject({ state: 'measured', value: 6001 });
    expect(row(report, 'Fully reconciled contribution')).toMatchObject({ state: 'unavailable', value: null });
    expect(row(report, 'Revenue').value).toBeNull();
    expect(row(report, 'Operating margin').value).toBeNull();
    expect(row(report, 'Renewal rate')).toMatchObject({ state: 'measured', value: 0 });
    const seasonal = report.offers.find((item) => item.offerKey === 'seasonal-programs');
    expect(seasonal?.collectedCashCents).toBe(7000);
    expect(seasonal?.contributionCents).toBeNull();
  });

  test('a period with no stored rows stays no_records instead of a measured zero', () => {
    const report = buildCommercialIntelligence(proofState(), JANUARY);
    expect(row(report, 'Site visits').state).toBe('not_instrumented');
    expect(row(report, 'Checkout started')).toMatchObject({ state: 'no_records', value: null });
    expect(row(report, 'Checkout completed')).toMatchObject({ state: 'no_records', value: null });
    expect(row(report, 'Assessment conversion')).toMatchObject({ state: 'no_records', value: null });
    expect(row(report, 'Collected cash').value).toBeNull();
    expect(row(report, 'Net cash').value).toBeNull();
    expect(row(report, 'Fully reconciled contribution').value).toBeNull();
    expect(row(report, 'Partial contribution').value).toBeNull();
    expect(row(report, 'Practitioner replacement score').value).toBeNull();
    expect(report.offers.every((item) => item.contributionCents === null)).toBe(true);
  });

  test('governed costs in one period are summed and a driver date keeps its calendar day', () => {
    const state = proofState();
    state.costs.push(cost('cost-proc-nov-extra', 'processing', 50, '2026-11-20'));
    const report = buildCommercialIntelligence(state, NOVEMBER);
    expect(row(report, 'Processing').value).toBe(350);
    expect(row(report, 'Fully reconciled contribution').value).toBe(6050);
    expect(calendarDayFromDriver(new Date(Date.UTC(2026, 10, 15)))).toBe('2026-11-15');
    expect(calendarDayFromDriver(new Date(2026, 10, 15))).toBe('2026-11-15');
    expect(calendarDayFromDriver('2026-12-16')).toBe('2026-12-16');
  });

  test('a completed session without a charge and an amount without that session stay visible', () => {
    const gaps = missingCommercialTransactions(
      [{
        id: 'checkout-gap',
        sessionId: 'sess-gap',
        eventType: 'checkout_completed',
        occurredAt: NOVEMBER_AT,
        offerKey: 'seasonal-programs',
        priceOptionKey: null,
        acquisitionSource: 'email',
        accessChannel: 'web',
        placement: ROUTE,
        journey: 'direct',
      }],
      [{
        id: 'amount-orphan',
        stripeObjectId: 'ch_orphan',
        checkoutSessionId: 'sess-missing',
        kind: 'charge',
        amountCents: 100,
        currency: 'usd',
        occurredAt: NOVEMBER_AT,
        source: 'stripe_amount_ledger',
      }],
      NOVEMBER,
    );
    expect(gaps.completedWithoutCharge).toEqual(['sess-gap']);
    expect(gaps.amountsWithoutCheckout).toEqual(['ch_orphan']);
  });
});
