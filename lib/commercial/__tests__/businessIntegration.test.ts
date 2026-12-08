import { describe, expect, test, beforeEach } from '@jest/globals';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';

import { reconcileCatalog } from '@/lib/commercial/catalogReconciliation';
import { contributionReport } from '@/lib/commercial/contribution';
import { buildMeasuredReport } from '@/lib/commercial/measuredReport';
import { createFixtureState } from '@/lib/commercial/fixtures';
import {
  WORKBOOK_BYTES,
  WORKBOOK_FILE,
  WORKBOOK_LINK_AUTHORIZED,
  WORKBOOK_PUBLISHED_TITLE,
  WORKBOOK_PUBLISHED_URL,
  WORKBOOK_SHA256,
  workbookUrlAuthorized,
} from '@/lib/commercial/workbook/publication';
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
    const below = await applyCommercialAction(
      {
        type: 'set_kpi_targets',
        offerId: after.offers.find((offer) => offer.offerKey === 'fine-diet-method')?.id ?? '',
        targets: [{ id: 'kpi-below', label: 'Refund rate', comparator: 'below', low: null, high: null, unit: 'ratio' }],
      },
      '2026-12-07T18:04:30.000Z',
      actor,
    );
    expect(below).toMatchObject({ ok: false, code: 'KPI_BOUND_REQUIRED' });
    const bounded = await applyCommercialAction(
      {
        type: 'set_kpi_targets',
        offerId: after.offers.find((offer) => offer.offerKey === 'fine-diet-method')?.id ?? '',
        targets: [{ id: 'kpi-below-v3', label: 'Refund rate', comparator: 'below', low: null, high: 0.05, unit: 'ratio', metric: 'refund_rate' }],
      },
      '2026-12-07T18:04:40.000Z',
      actor,
    );
    expect(bounded.ok).toBe(true);
    const stored = (await getCommercialState()).offers
      .find((offer) => offer.offerKey === 'fine-diet-method')
      ?.targets.find((target) => target.id === 'kpi-below-v3');
    expect(stored).toMatchObject({ low: null, high: 0.05, actual: null, actualSource: 'refund_rate' });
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
    expect(report.metrics.every((metric) => metric.writer.length > 0 && metric.owner.length > 0 && metric.limitation.length > 0)).toBe(true);
    expect(report.gaps.completedWithoutPurchase).toBeNull();
    expect(report.gaps.purchaseWithoutCompletion).toBeNull();
    expect(report.metrics.find((metric) => metric.label === 'Acquisition recorded')?.owner).toContain('Not Affiliate Payout');
    expect(report.metrics.find((metric) => metric.label === 'Stripe renewal rate')?.state).toBe('unavailable');
  });

  test('the workbook file matches the accepted hash and links only the verified sheet', () => {
    const file = path.join(process.cwd(), WORKBOOK_FILE);
    const bytes = fs.readFileSync(file);
    expect(bytes.length).toBe(WORKBOOK_BYTES);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(WORKBOOK_SHA256);
    expect(WORKBOOK_PUBLISHED_TITLE).toBe('Fine Diet — Commercial Planning & Performance');
    expect(WORKBOOK_PUBLISHED_URL).toBe(
      'https://docs.google.com/spreadsheets/d/1C-11zPr_E81wiD-7Ieg-h0P8Q5vq5Q3RJEkxKk0UobQ/edit',
    );
    expect(workbookUrlAuthorized(WORKBOOK_PUBLISHED_URL)).toBe(true);
    expect(WORKBOOK_LINK_AUTHORIZED).toBe(true);
    expect(workbookUrlAuthorized('https://docs.google.com/spreadsheets/d/11N-mQXH4BxVAV3A7z7FzyClEmsY8nLUYjKYbCR5NJo8/edit')).toBe(false);
    expect(workbookUrlAuthorized(`${WORKBOOK_PUBLISHED_URL}?usp=sharing`)).toBe(false);
    expect(workbookUrlAuthorized(`${WORKBOOK_PUBLISHED_URL}?`)).toBe(false);
    expect(workbookUrlAuthorized(`${WORKBOOK_PUBLISHED_URL}#`)).toBe(false);
    expect(workbookUrlAuthorized('http://docs.google.com/spreadsheets/d/1C-11zPr_E81wiD-7Ieg-h0P8Q5vq5Q3RJEkxKk0UobQ/edit')).toBe(false);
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
    expect(sql).toContain('stripe_checkout_session_id');
    const readGrant = fs.readFileSync(path.join(process.cwd(), 'scripts/sql/commercial/011_operational_read_grants.sql'), 'utf8');
    expect(readGrant).toContain('011 refuses production project tssvlflebugqhtogqdfs');
    expect(readGrant).toContain('GRANT SELECT (stripe_checkout_session_id) ON public.checkout_events TO commercial_runtime');
    expect(readGrant).not.toContain('GRANT INSERT');
    expect(readGrant).not.toContain('person_id');
    expect(sql).not.toContain('GRANT INSERT, UPDATE, DELETE ON TABLE public.offers');
    expect(sql).toContain('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.commercial_audit FROM commercial_runtime');
  });

  test('the writer locks append-only audit in row exclusive mode', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'lib/commercial/store/postgresStore.ts'), 'utf8');
    expect(source).toContain("COMMERCIAL_TABLES.filter((table) => table !== 'commercial_audit')");
    expect(source).toContain('IN SHARE ROW EXCLUSIVE MODE');
    expect(source).toContain('LOCK TABLE public.commercial_audit IN ROW EXCLUSIVE MODE');
  });

  test('production completion SQL is separate from 099 and from staging', () => {
    const root = path.join(process.cwd(), 'scripts/sql/commercial');
    const production = fs.readFileSync(path.join(root, '007_production_business_completion.sql'), 'utf8');
    const rollback = fs.readFileSync(path.join(root, '007_production_rollback.sql'), 'utf8');
    const staging = fs.readFileSync(path.join(root, '008_business_completion.sql'), 'utf8');
    const rehearsal = fs.readFileSync(path.join(root, '009_staging_forward_rehearsal.sql'), 'utf8');
    const routine = fs.readFileSync(path.join(root, '010_routine_rollback.sql'), 'utf8');
    expect(production).toContain("IF expected <> 'tssvlflebugqhtogqdfs'");
    expect(production).toContain('007 refuses staging and disposable project ref');
    expect(production).not.toContain('DELETE FROM');
    expect(production).not.toContain('DROP TABLE');
    expect(production).toContain('commercial_audit is append-only');
    expect(production).toContain('ADD COLUMN IF NOT EXISTS effective_on');
    expect(production).toContain('stripe_checkout_session_id');
    expect(production).toContain('ADD COLUMN IF NOT EXISTS assigned_offer_key');
    expect(rollback).toContain('This file is not the routine production rollback');
    expect(rollback).toContain('This file is not 099_rollback_draft.sql');
    expect(rehearsal).toContain('009 refuses production project tssvlflebugqhtogqdfs');
    expect(rehearsal).not.toContain('DELETE FROM');
    expect(rehearsal).not.toContain('DROP TABLE');
    expect(routine).toContain('007_production_rollback.sql is not the routine rollback');
    expect(routine).not.toContain('DELETE FROM');
    expect(routine).not.toContain('DROP TABLE');
    expect(routine).not.toContain('DROP COLUMN');
    expect(routine).toContain('No rows were deleted.');
    expect(rollback).toContain('007 rollback refuses flexible prices. No rows were deleted.');
    expect(rollback).toContain('007 rollback refuses governed or practitioner replacement costs. No rows were deleted.');
    expect(rollback).not.toContain('DROP TABLE');
    expect(rollback).not.toContain('DELETE FROM');
    expect(rollback).toContain('GRANT UPDATE, DELETE ON TABLE public.commercial_audit');
    expect(rollback).not.toContain('TRUNCATE ON TABLE public.commercial_audit TO commercial_runtime');
    expect(staging).toContain('008 refuses production project tssvlflebugqhtogqdfs');
    expect(staging).not.toContain('DROP TABLE');
    expect(staging).not.toContain('DELETE FROM');
  });

  test('recruitment and assignment stay internal and payout stays blocked', async () => {
    const before = await getCommercialState();
    const offer = before.offers[0];
    const recruited = await applyCommercialAction(
      {
        type: 'recruit_partner',
        displayName: 'Proof Partner',
        kind: 'person',
        partnership: 'affiliate',
      },
      '2026-12-07T18:00:00.000Z',
      actor,
    );
    expect(recruited.ok).toBe(true);
    const recruitedState = await getCommercialState();
    const partner = recruitedState.partners.find((item) => item.displayName === 'Proof Partner');
    expect(partner).toMatchObject({ onboarding: 'invited', assignedOfferKey: null, ledger: null });
    const assigned = await applyCommercialAction(
      { type: 'assign_partner', partnerId: partner?.id ?? '', offerKey: offer.offerKey },
      '2026-12-07T18:00:00.000Z',
      actor,
    );
    expect(assigned.ok).toBe(true);
    const after = await getCommercialState();
    expect(after.partners.find((item) => item.id === partner?.id)?.assignedOfferKey).toBe(offer.offerKey);
    await expect(
      applyCommercialAction(
        { type: 'send_partner_message', partnerId: partner?.id ?? '', template: 'hello' },
        '2026-12-07T18:00:00.000Z',
        actor,
      ),
    ).resolves.toMatchObject({ ok: false, code: 'AUTOMATION_SEND_BLOCKED' });
    await expect(
      applyCommercialAction(
        { type: 'execute_payout', partnerId: partner?.id ?? '' },
        '2026-12-07T18:00:00.000Z',
        actor,
      ),
    ).resolves.toMatchObject({ ok: false, code: 'PAYOUT_EXECUTION_BLOCKED' });
    await expect(
      applyCommercialAction(
        { type: 'activate_live_price', offerId: offer.id },
        '2026-12-07T18:00:00.000Z',
        actor,
      ),
    ).resolves.toMatchObject({ ok: false, code: 'PRICE_ACTIVATION_BLOCKED' });
  });
});
