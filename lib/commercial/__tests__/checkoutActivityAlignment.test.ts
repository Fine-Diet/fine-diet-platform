import { alignCheckoutActivity, reportingEnvironmentLabel } from '@/lib/commercial/operationalView';
import type { CommercialIntelligence } from '@/lib/commercial/intelligence';
import type { MarketingReport } from '@/lib/commercial/marketingReport';
import type { MeasuredReport } from '@/lib/commercial/measuredReport';

function metric(label: string, value: number | null, state: MeasuredReport['metrics'][number]['state']): MeasuredReport['metrics'][number] {
  return {
    label,
    value,
    state,
    source: 'public.checkout_events',
    writer: 'Checkout and Stripe webhook writers',
    owner: 'Checkout',
    freshAt: null,
    columns: 'event_type',
    limitation: 'Count only.',
  };
}

function intelligence(started: CommercialIntelligence['rows'][number]['state']): CommercialIntelligence {
  const row = (topic: string, state: CommercialIntelligence['rows'][number]['state']): CommercialIntelligence['rows'][number] => ({
    topic,
    state,
    value: null,
    source: 'public.commercial_checkout_facts',
    writer: 'fixture',
    limitation: 'workspace ledger',
    scope: 'period',
  });
  return {
    zone: 'America/Chicago',
    periodLabel: 'period',
    rows: [row('Checkout started', started), row('Checkout completed', 'no_records'), row('Checkout completion', 'unavailable')],
    offers: [],
    attribution: [],
    partnerAttribution: null,
    partnerAttributionReason: 'Partner conversion stays unavailable.',
    comparisons: [],
  };
}

function marketing(state: MarketingReport['state'], checkoutStarted = 0): MarketingReport {
  return {
    state,
    reason: state === 'measured' ? 'Consented journeys are stored.' : 'No consented journeys.',
    source: 'public.marketing_measured_report',
    writer: 'analytics',
    period: { from: '2026-12-07', to: '2026-12-08' },
    windowDays: 30,
    asOfDay: '2026-12-08',
    measurementStartDay: '2026-12-07',
    freshAtDay: null,
    cohort: {
      journeys: checkoutStarted,
      mature: 0,
      immature: checkoutStarted,
      returning: 0,
      assisted: 0,
      matureOutcomes: { assessmentStarted: 0, assessmentCompleted: 0, checkoutStarted, checkoutCompleted: 0, paidVerified: 0 },
      immatureOutcomesSoFar: { assessmentStarted: 0, assessmentCompleted: 0, checkoutStarted, checkoutCompleted: 0, paidVerified: 0 },
      rates: { assessmentStarted: null, assessmentCompleted: null, checkoutStarted: null, checkoutCompleted: null, paidVerified: null, checkoutCompletion: null },
      checkoutCompletedDirect: 0,
      checkoutCompletedAssisted: 0,
    },
  } as MarketingReport;
}

describe('checkout activity alignment', () => {
  test('uses checkout_events for the same labels as the overview cards', () => {
    const measured = { metrics: [metric('Checkout started', 4, 'measured'), metric('Checkout completed', 1, 'measured')] } as MeasuredReport;
    const aligned = alignCheckoutActivity(intelligence('no_records'), 'measured', measured, marketing('measured', 0));
    expect(aligned.rows.find((row) => row.topic === 'Checkout started')).toMatchObject({
      state: 'measured',
      value: 4,
      source: 'public.checkout_events',
    });
    expect(aligned.rows.find((row) => row.topic === 'Checkout completed')).toMatchObject({ state: 'measured', value: 1 });
    expect(aligned.rows.find((row) => row.topic === 'Checkout completion')).toMatchObject({ state: 'measured', value: 0.25 });
    expect(aligned.rows.find((row) => row.topic === 'Attributed checkout started')).toMatchObject({ state: 'measured_zero', value: 0 });
    expect(aligned.rows.find((row) => row.topic === 'Verified paid conversion')).toMatchObject({ state: 'unavailable', value: null });
  });

  test('keeps an empty activity count as no records instead of unavailable', () => {
    const measured = { metrics: [metric('Checkout started', null, 'no_records'), metric('Checkout completed', null, 'no_records')] } as MeasuredReport;
    const aligned = alignCheckoutActivity(intelligence('unavailable'), 'measured', measured, marketing('no_records'));
    expect(aligned.rows.find((row) => row.topic === 'Checkout started')?.state).toBe('no_records');
    expect(aligned.rows.find((row) => row.topic === 'Checkout completion')?.state).toBe('no_records');
    expect(aligned.rows.find((row) => row.topic === 'Attributed checkout started')?.state).toBe('no_records');
  });

  test('leaves the workspace ledger in place for a fixture view', () => {
    const measured = { metrics: [metric('Checkout started', 4, 'measured'), metric('Checkout completed', 1, 'measured')] } as MeasuredReport;
    const original = intelligence('no_records');
    expect(alignCheckoutActivity(original, 'fixture', measured, marketing('measured'))).toBe(original);
  });
});

describe('reporting environment label', () => {
  test('names staging and synthetic test data', () => {
    expect(reportingEnvironmentLabel({ kind: 'fine_diet', blocked: null, projectRef: 'kifelefcrypszqmelokc' })).toMatch(/Staging project kifelefcrypszqmelokc/);
    expect(reportingEnvironmentLabel({ kind: 'fine_diet', blocked: null, projectRef: 'kifelefcrypszqmelokc' })).toMatch(/synthetic test data/);
  });

  test('does not call another project staging', () => {
    expect(reportingEnvironmentLabel({ kind: 'fine_diet', blocked: null, projectRef: 'tssvlflebugqhtogqdfs' })).toMatch(/Production project/);
    expect(reportingEnvironmentLabel({ kind: 'synthetic', blocked: null, projectRef: null })).toMatch(/Not staging project kifelefcrypszqmelokc/);
    expect(reportingEnvironmentLabel({ kind: 'local_postgres', blocked: null, projectRef: null })).toMatch(/Disposable local Postgres/);
  });
});
