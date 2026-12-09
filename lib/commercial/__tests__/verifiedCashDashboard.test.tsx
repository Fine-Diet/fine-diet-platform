import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { GetServerSidePropsContext } from 'next';
import { commercialPageProps } from '@/lib/commercial/loadPage';
import { buildMarketingReport } from '@/lib/commercial/marketingReport';
import type { OperationalView } from '@/lib/commercial/operationalView';
import TrafficPage from '@/pages/admin/commercial/traffic';

const mockUser = jest.fn();
const mockView = jest.fn();
jest.mock('@/lib/authServer', () => ({ getCurrentUserWithRoleFromSSR: () => mockUser() }));
jest.mock('@/lib/commercial/operationalView', () => ({ buildOperationalView: () => mockView() }));
jest.mock('@/lib/commercial/workspace', () => ({ partnerDesk: jest.fn() }));
jest.mock('next/router', () => ({ useRouter: () => ({ query: {} }) }));

const period = { from: '2025-01-01', to: '2025-01-31' };
const context = { query: {} } as GetServerSidePropsContext;

beforeEach(() => jest.resetAllMocks());

test('anonymous and editor requests do not fetch the commercial report', async () => {
  for (const user of [null, { role: 'editor' }]) {
    mockUser.mockResolvedValue(user);
    const { props } = await commercialPageProps(context);
    expect(props).toEqual({ denied: true });
    expect(renderToStaticMarkup(<TrafficPage {...props} />)).not.toContain('Observed captured payments');
  }
  expect(mockView).not.toHaveBeenCalled();
});

test('admin traffic separates classified cohorts, captured payments and unavailable coverage', async () => {
  mockUser.mockResolvedValue({ role: 'admin', email: 'admin@example.com' });
  const marketing = buildMarketingReport({
    available: true, measurement_start_day: period.from, activity: { page_views: 3 },
    cohort: { journeys: 3, mature: 2, immature: 1, mature_outcomes: { paid_verified: 1 } },
  }, period, true);
  marketing.observedCash = {
    grossCapturedCents: 25998, firstPaymentCents: 0, firstAfterTrialCents: 12999, renewalCents: 12999,
    unclassifiedCents: 0, unclassifiedRows: 0, firstPaymentCheckouts: 1, consentLinkedCents: 12999, unlinkedCents: 12999,
  };
  const view = { trafficSource: 'measured', marketing, perOffer: [] } as unknown as OperationalView;
  mockView.mockResolvedValue(view);
  const { props } = await commercialPageProps(context);
  const report = renderToStaticMarkup(<TrafficPage {...props} />);
  expect(report).toMatch(/Verified first payment<\/td><td[^>]*>1<\/td><td[^>]*>Unavailable<\/td>/);
  expect(report).toContain('Verified payment counts reflect partial observation.');
  expect(report).toContain('outside the 720-hour window');
  expect(report).toContain('First paid conversion after trial');
  expect(report).toContain('Renewal collections');
  expect(report).toContain('Distinct checkouts');
  expect(report).toContain('$259.98');
  expect(report).not.toMatch(/cs_test_|ch_fixture|journey_id/);

  const empty = { ...view, marketing: { ...marketing, observedCash: null } };
  const unavailable = renderToStaticMarkup(<TrafficPage denied={false} email="" view={empty} />);
  expect(unavailable).toContain('No captured-payment amount was verified for these dates');
  expect(unavailable).not.toContain('$259.98');
});
