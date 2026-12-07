import { describe, expect, test, beforeEach } from '@jest/globals';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

import { reconcileCatalog } from '@/lib/commercial/catalogReconciliation';
import { contributionReport } from '@/lib/commercial/contribution';
import { buildMeasuredReport } from '@/lib/commercial/measuredReport';
import { createFixtureState } from '@/lib/commercial/fixtures';
import { WORKBOOK_BYTES, WORKBOOK_FILE, WORKBOOK_LINK_AUTHORIZED, WORKBOOK_SHA256 } from '@/lib/commercial/workbook/publication';
import { applyCommercialAction, getCommercialState, resetCommercialWorkspace } from '@/lib/commercial/workspace';

const actor = { id: 'integration-test', role: 'admin' as const };

describe('business integration', () => {
  beforeEach(async () => {
    await resetCommercialWorkspace();
  });

  test('CMS active is not live availability and the catalog is not copied', () => {
    const catalog = reconcileCatalog(
      [
        {
          offerKey: 'fine-diet-method',
          name: 'Fine Diet Method',
          cmsActive: true,
          billingModel: 'subscription',
          trialPeriodDays: 14,
          hasStripePrice: false,
          hasPhasePrices: false,
          entitlementKeys: ['journal'],
          priceOptions: [{ key: 'fine-diet-method-annual', name: 'Annual', billingModel: 'subscription', active: true }],
          startPages: [{ slug: 'buy-now', routePath: '/start/buy-now', status: 'published' }],
        },
      ],
      [],
    );
    expect(catalog.cmsCount).toBe(1);
    expect(catalog.commercialCount).toBe(0);
    expect(catalog.rows[0]).toMatchObject({
      offerKey: 'fine-diet-method',
      cmsActive: true,
      liveAvailability: 'not_live',
      planning: 'not_planned_here',
      priceIdPresent: false,
    });
    expect(catalog.rows[0]?.priceIdPresent).toBe(false);
    expect(JSON.stringify(catalog)).not.toContain('stripePriceId');
  });

  test('a planning record links by offer key and does not become a second CMS offer', async () => {
    const linked = await applyCommercialAction(
      { type: 'create_offer', name: 'Planning label', category: 'Nutrition OS', cmsOfferKey: 'fine-diet-method' },
      '2026-12-07T18:00:00.000Z',
      actor,
    );
    expect(linked.ok).toBe(true);
    const state = await getCommercialState();
    expect(state.offers.map((offer) => offer.offerKey)).toContain('fine-diet-method');
    const oneTime = await applyCommercialAction(
      {
        type: 'add_price_version',
        offerId: state.offers.find((offer) => offer.offerKey === 'fine-diet-method')?.id ?? '',
        name: 'One-time consult',
        interval: 'one_time',
        amountCents: 15000,
        trialDays: 0,
      },
      '2026-12-07T18:01:00.000Z',
      actor,
    );
    expect(oneTime.ok).toBe(true);
    const packaged = await applyCommercialAction(
      {
        type: 'add_price_version',
        offerId: state.offers.find((offer) => offer.offerKey === 'fine-diet-method')?.id ?? '',
        name: 'Package',
        interval: 'package',
        amountCents: 20000,
        trialDays: 0,
        packageKeys: ['entitlement:journal', 'offer:fine-diet-method'],
      },
      '2026-12-07T18:02:00.000Z',
      actor,
    );
    expect(packaged.ok).toBe(true);
    const after = await getCommercialState();
    const prices = after.offers.find((offer) => offer.offerKey === 'fine-diet-method')?.prices ?? [];
    expect(prices.map((price) => price.billingShape).sort()).toEqual(['one_time', 'package']);
    expect(prices.every((price) => price.stripePriceId === null)).toBe(true);
    const revised = await applyCommercialAction(
      {
        type: 'set_kpi_targets',
        offerId: after.offers.find((offer) => offer.offerKey === 'fine-diet-method')?.id ?? '',
        targets: [{ id: 'kpi-v1', label: 'Trial to paid', comparator: 'between', low: 0.3, high: 0.4, unit: 'ratio' }],
      },
      '2026-12-07T18:03:00.000Z',
      actor,
    );
    expect(revised.ok).toBe(true);
    const again = await applyCommercialAction(
      {
        type: 'set_kpi_targets',
        offerId: after.offers.find((offer) => offer.offerKey === 'fine-diet-method')?.id ?? '',
        targets: [{ id: 'kpi-v2', label: 'Trial to paid', comparator: 'between', low: 0.35, high: 0.45, unit: 'ratio' }],
      },
      '2026-12-07T18:04:00.000Z',
      actor,
    );
    expect(again.ok).toBe(true);
    const versions = (await getCommercialState()).offers
      .find((offer) => offer.offerKey === 'fine-diet-method')
      ?.targets.map((target) => target.version);
    expect(versions).toEqual([1, 2]);
  });

  test('contribution stays unavailable without practitioner replacement and is not operating margin', async () => {
    const fixture = createFixtureState();
    expect(contributionReport(7999, fixture.costs).contributionCents).toBeNull();
    expect(contributionReport(7999, fixture.costs).operatingMargin).toBeNull();
    const saved = await applyCommercialAction(
      { type: 'record_governed_cost', kind: 'practitioner_replacement', amountCents: 2500, note: 'Operator entered a replacement cost.' },
      '2026-12-07T18:05:00.000Z',
      actor,
    );
    expect(saved.ok).toBe(true);
    const partial = contributionReport(7999, (await getCommercialState()).costs);
    expect(partial.contributionCents).toBeNull();
    expect(partial.missing).toEqual(expect.arrayContaining(['processing', 'delivery']));
    await applyCommercialAction(
      { type: 'record_governed_cost', kind: 'processing', amountCents: 300, note: 'Governed processing.' },
      '2026-12-07T18:06:00.000Z',
      actor,
    );
    await applyCommercialAction(
      { type: 'record_governed_cost', kind: 'delivery', amountCents: 400, note: 'Governed delivery.' },
      '2026-12-07T18:07:00.000Z',
      actor,
    );
    const complete = contributionReport(7999, (await getCommercialState()).costs);
    expect(complete.contributionCents).toBe(7999 - 300 - 400 - 2500);
    expect(complete.operatingMargin).toBeNull();
    const blocked = await applyCommercialAction(
      { type: 'execute_payout', partnerId: 'partner-northwind' },
      '2026-12-07T18:08:00.000Z',
      actor,
    );
    expect(blocked).toMatchObject({ ok: false, code: 'PAYOUT_EXECUTION_BLOCKED' });
  });

  test('a label without a query is not a measured report', () => {
    const report = buildMeasuredReport({
      queried: false,
      reason: 'The CMS database was not queried.',
      checkout: null,
      assessments: null,
      purchases: null,
      peopleEvents: null,
      waitlist: null,
      entitlements: null,
      amounts: null,
      renewalStored: null,
      renewalRenewed: null,
    });
    expect(report.metrics.find((metric) => metric.label === 'Visits')?.state).toBe('not_instrumented');
    expect(report.metrics.filter((metric) => metric.label !== 'Visits').every((metric) => metric.state === 'unavailable')).toBe(true);
    expect(report.metrics.every((metric) => metric.writer.length > 0 && metric.limitation.length > 0)).toBe(true);
  });

  test('the workbook file matches the accepted hash and is not linked', () => {
    const file = path.join(process.cwd(), WORKBOOK_FILE);
    const bytes = fs.readFileSync(file);
    expect(bytes.length).toBe(WORKBOOK_BYTES);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(WORKBOOK_SHA256);
    expect(WORKBOOK_LINK_AUTHORIZED).toBe(false);
  });

  test('006 enforces audit immutability and refuses production', () => {
    const sql = fs.readFileSync(path.join(process.cwd(), 'scripts/sql/commercial/006_business_integration.sql'), 'utf8');
    expect(sql).toContain('commercial_audit is append-only');
    expect(sql).toContain('006 refuses production project tssvlflebugqhtogqdfs');
    expect(sql).toContain('006 refuses a staging database other than postgres');
    expect(sql).toContain('practitioner_replacement');
    expect(sql).toContain('006 skipped CMS grants because public.offers is not installed on this database');
    expect(sql).toContain('006 skipped waitlist grants because public.waitlist is not installed and this checkout has no canonical waitlist migration');
    expect(sql).toContain('commercial_runtime_catalog_read');
    expect(sql).toContain('GRANT SELECT (offer_key, name, is_active, billing_model, trial_period_days)');
    expect(sql).not.toContain('GRANT INSERT, UPDATE, DELETE ON TABLE public.offers');
    expect(sql).toContain('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.commercial_audit FROM commercial_runtime');
  });
});
