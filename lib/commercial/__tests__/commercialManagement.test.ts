import fs from 'fs';
import path from 'path';

import { describe, expect, test, beforeEach, afterEach } from '@jest/globals';

import { phaseIncludesBaseline } from '@/lib/commercial/baselineBenefit';
import { deriveLive } from '@/lib/commercial/liveStatus';
import { defaultPlanningAssumptions, evaluatePlanning } from '@/lib/commercial/planning';
import { commissionVisibility, reconcileCheckout } from '@/lib/commercial/reconciliation';
import { buildTrafficReport } from '@/lib/commercial/traffic';
import { canManageCommercial, visiblePartnerIds } from '@/lib/commercial/permissions';
import {
  assessmentEventFailure,
  buildAssessmentEventRows,
  insertAssessmentEventsAcceptingEitherShape,
} from '@/lib/commercial/assessmentEvents';
import { parseCommercialAction, type CommercialAction, type CommercialActor } from '@/lib/commercial/actionSchema';
import {
  assertOperationalFineDietTarget,
  FINE_DIET_SUPAVISOR_HOST,
} from '@/lib/commercial/store/operationalTarget';
import { planScopedCommercialWrite } from '@/lib/commercial/store/scopedWrite';
import { closeCommercialPostgresPool, postgresStore } from '@/lib/commercial/store/postgresStore';
import { assertDestructiveTestHost, COMMERCIAL_TABLES, fixtureInitializationAllowed } from '@/lib/commercial/store/safety';
import { SYNTHETIC_STORE_SLOT } from '@/lib/commercial/store/syntheticStore';
import type { CommercialState } from '@/lib/commercial/types';
import { createEmptyOperationalState, createFixtureState } from '@/lib/commercial/fixtures';
import {
  agreementSha256,
  applyCommercialAction,
  commercialPersistence,
  getCommercialState,
  listOffers,
  partnerDesk,
  partnerDeskHttpStatus,
  reloadCommercialWorkspace,
  resetCommercialWorkspace,
} from '@/lib/commercial/workspace';
import { buildOperationalView } from '@/lib/commercial/operationalView';
import { buildStripeOfferReadinessReport } from '@/lib/admin/stripeOfferReadinessReport';

function sessionActor(id = 'person-admin'): CommercialActor {
  return { id, role: 'admin' };
}

function act(action: CommercialAction, now = new Date().toISOString(), actor = sessionActor()) {
  return applyCommercialAction(action, now, actor);
}

describe('Nutrition OS baseline and live status', () => {
  test('the full 21-Day Baseline is paid-only', () => {
    expect(phaseIncludesBaseline('trial')).toBe(false);
    expect(phaseIncludesBaseline('paid')).toBe(true);
  });

  test('accepted Nutrition OS prices are not live without activation', async () => {
    await resetCommercialWorkspace();
    const offers = await listOffers('2026-12-06T18:00:00.000Z');
    const nutrition = offers.find((offer) => offer.offerKey === 'nutrition-os');
    expect(nutrition?.acceptance).toBe('accepted');
    expect(nutrition?.live).toBe('not_live');
    expect(nutrition?.prices.map((price) => price.stripePriceId)).toEqual([null, null, null]);
    expect(nutrition?.prices.find((price) => price.interval === 'quarterly')?.termMonths).toBe(3);
    expect(nutrition?.prices.every((price) => price.baselineDuringTrial === false)).toBe(true);
  });

  test('live requires acceptance, deployment, a price id, and authorization', () => {
    const base = {
      acceptance: 'accepted' as const,
      deployment: 'verified_available' as const,
      channelAvailable: true,
      waitlistOnly: false,
      stripePriceId: 'price_example',
      liveActivationAuthorized: true,
      effectiveFrom: null,
      effectiveTo: null,
      held: false,
      nowIso: '2026-12-06T18:00:00.000Z',
    };
    expect(deriveLive(base).state).toBe('live');
    expect(deriveLive({ ...base, liveActivationAuthorized: false }).state).toBe('not_live');
    expect(deriveLive({ ...base, stripePriceId: null }).state).toBe('not_live');
    expect(deriveLive({ ...base, waitlistOnly: true }).state).toBe('not_live');
    expect(deriveLive({ ...base, acceptance: 'draft' }).state).toBe('not_live');
  });
});

describe('planning formulas', () => {
  test('default scenario matches the accepted sketch and blocks nothing', () => {
    const result = evaluatePlanning(defaultPlanningAssumptions());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.payers).toBeCloseTo(35, 6);
    expect(result.annualUnits).toBeCloseTo(21, 6);
    expect(result.quarterlyUnits).toBeCloseTo(14, 6);
    expect(result.listCash).toBeCloseTo(2099.65, 2);
    expect(result.stageOneCommission).toBeCloseTo(336, 2);
    expect(result.processing).toBeCloseTo(86.0874, 3);
    expect(result.reserve).toBeCloseTo(62.9895, 3);
    expect(result.delivery).toBeCloseTo(735, 2);
    expect(result.trialCost).toBeCloseTo(100, 2);
    expect(result.contribution).toBeCloseTo(779.5731, 3);
    expect(result.contribution).toBeGreaterThan(0);
    expect(result.display.contribution).toBe(779.57);
    expect(result.display.contribution).toBeGreaterThan(0);
    expect(result.operatingMargin).toBeNull();
    expect(result.renewal.laterCommission).toBe(0);
    expect(result.renewal.fourQuarterComparison).toBeCloseTo(119.96, 2);
    expect(result.discountDollars).toBe(0);
    const year2 = result.renewal.quarterlyCharges.filter((charge) => charge.calendarYear === 2);
    expect(year2.map((charge) => charge.chargeMonth)).toEqual([12, 15, 18, 21]);
    expect(result.renewal.year2QuarterlyCash).toBeCloseTo(118.404550656, 6);
    expect(result.renewal.year2QuarterlyCash).toBeCloseTo(
      year2.reduce((sum, charge) => sum + charge.cash, 0),
      6,
    );
    expect(year2[0].cash).toBeGreaterThan(year2[3].cash);
    expect(result.renewal.year2QuarterlyCash).not.toBeCloseTo(year2[0].cash, 2);
  });

  test('a percentage outside 0 to 1 blanks every money result', () => {
    const result = evaluatePlanning({ ...defaultPlanningAssumptions(), trialToPaid: 35 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.contribution).toBeNull();
    expect(result.listCash).toBeNull();
    expect(result.payers).toBeNull();
  });

  test('baseline in the trial and installment quarterly are invalid', () => {
    const trial = evaluatePlanning({ ...defaultPlanningAssumptions(), baselineIncludedInTrial: true });
    const installment = evaluatePlanning({
      ...defaultPlanningAssumptions(),
      quarterlyIsPrepaidRenewingTerm: false,
    });
    expect(trial.ok).toBe(false);
    expect(installment.ok).toBe(false);
  });

  test('a valid annual share under 60% warns and still calculates', () => {
    const result = evaluatePlanning({ ...defaultPlanningAssumptions(), annualShare: 0.5 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.warnings.some((warning) => warning.includes('60%'))).toBe(true);
    expect(result.contribution).not.toBeNull();
  });

  test('a charge that crosses 1 January stays in the year it was billed', () => {
    const result = evaluatePlanning({ ...defaultPlanningAssumptions(), cohortStartMonth: 8 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const crossing = result.renewal.quarterlyCharges[0];
    expect(crossing.chargeMonth).toBe(11);
    expect(crossing.billingPeriodCrossesCalendarYear).toBe(true);
    expect(crossing.calendarYear).toBe(1);
    expect(result.renewal.year1Cash).toBeCloseTo(result.netCash + crossing.cash, 6);
    const year2 = result.renewal.quarterlyCharges.filter((charge) => charge.calendarYear === 2);
    expect(year2.every((charge) => charge.chargeMonth >= 12 && charge.chargeMonth < 24)).toBe(true);
    expect(year2.some((charge) => charge.chargeMonth === crossing.chargeMonth)).toBe(false);
    expect(result.listCash).toBeCloseTo(2099.65, 2);
  });

  test('stage-two commission follows the first renewal into year 2', () => {
    const result = evaluatePlanning({ ...defaultPlanningAssumptions(), cohortStartMonth: 9 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.renewal.quarterlyCharges[0].calendarYear).toBe(2);
    expect(result.renewal.year2Commission).toBeCloseTo(50.4, 6);
    expect(result.renewal.year1Commission).toBeCloseTo(336, 6);
    expect(result.contribution).toBeCloseTo(779.5731, 3);
  });

  test('an allowance that lands on the ceiling still calculates', () => {
    const result = evaluatePlanning({
      ...defaultPlanningAssumptions(),
      discountPerPayer: 11.88,
      standardQuarterlyStageTwo: 6.12,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.caaQuarterly).toBeCloseTo(24, 2);
    expect(result.listCash).not.toBeNull();
  });

  test('a discount above the first charge or the allowance ceiling blocks every money result', () => {
    const oversized = evaluatePlanning({ ...defaultPlanningAssumptions(), discountPerPayer: 70 });
    expect(oversized.ok).toBe(false);
    if (oversized.ok) return;
    expect(oversized.contribution).toBeNull();
    expect(oversized.netCash).toBeNull();
    expect(oversized.reasons.some((reason) => reason.includes('quarterly first charge'))).toBe(true);
    expect(oversized.reasons.some((reason) => reason.includes('acquisition allowance'))).toBe(true);

    const allowance = evaluatePlanning({ ...defaultPlanningAssumptions(), discountPerPayer: 20 });
    expect(allowance.ok).toBe(false);
    if (allowance.ok) return;
    expect(allowance.contribution).toBeNull();
    expect(allowance.reasons.some((reason) => reason.includes('acquisition allowance'))).toBe(true);
    expect(allowance.reasons.some((reason) => reason.includes('first charge'))).toBe(false);
  });

  test('discount is removed from cash once', () => {
    const result = evaluatePlanning({ ...defaultPlanningAssumptions(), discountPerPayer: 2 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.netCash).toBeCloseTo(result.listCash - result.discountDollars, 6);
    expect(result.contribution).toBeCloseTo(
      result.netCash -
        result.processing -
        result.reserve -
        result.delivery -
        result.trialCost -
        result.stageOneCommission,
      5,
    );
  });
});

describe('reconciliation, traffic, and partner access', () => {
  const fixture = createFixtureState();

  test('duplicate completions are one sale and partial charges are not total cash', () => {
    const result = reconcileCheckout(fixture.checkouts, fixture.amounts);
    expect(result.completedSessions).toBe(3);
    expect(result.duplicateCompletedEventsIgnored).toBe(1);
    expect(result.confirmedChargeCents).toBe(7999);
    expect(result.collectedCashCents).toBeNull();
    expect(result.confirmedRefundCents).toBeNull();
    expect(result.confirmedDisputeCents).toBeNull();
    expect(result.usesListPrice).toBe(false);
    expect(result.unreconciledCompletedSessions).toEqual(['sess_s1', 'sess_s5']);
  });

  test('owed amounts stay blank without a ledger contract', () => {
    expect(commissionVisibility(null).owedCents).toBeNull();
    expect(
      commissionVisibility({
        source: 'affiliate_payout_ledger',
        contractPresent: false,
        owedCents: 1200,
        paidCents: 0,
        state: 'payable',
      }).owedCents,
    ).toBeNull();
    expect(
      commissionVisibility({
        source: 'affiliate_payout_ledger',
        contractPresent: true,
        owedCents: 1200,
        paidCents: null,
        state: 'qualified',
      }),
    ).toMatchObject({ owedCents: 1200, source: 'affiliate_payout_ledger', payoutExecution: 'not_in_this_workspace' });
  });

  test('landing conversion stays unpublished because the two writers are not joined', () => {
    const report = buildTrafficReport(
      fixture.checkouts,
      fixture.pageViews,
      fixture.landings,
      fixture.assessments,
      {},
    );
    const waitlist = report.landings.find((page) => page.route === '/start/waitlist');
    const measured = report.landings.find((page) => page.route === '/start/nutrition-os');
    expect(waitlist?.views).toBeNull();
    expect(waitlist?.conversion).toBeNull();
    expect(measured?.views).toBe(4);
    expect(measured?.conversion).toBeNull();
    expect(measured?.conversionReason).toContain('not a landing conversion');
    expect(report.assessment.eventRates).toBeNull();
    expect(report.bySource.find((row) => row.source === 'affiliate')?.completed).toBe(1);
    expect(report.byChannel.find((row) => row.channel === 'native')?.completed).toBe(0);
  });

  test('a period with no rows is zero for measured checkouts and unknown for uninstrumented views', () => {
    const report = buildTrafficReport(
      fixture.checkouts,
      fixture.pageViews,
      fixture.landings,
      fixture.assessments,
      { from: '2026-01-01', to: '2026-01-31' },
    );
    expect(report.completed).toBe(0);
    expect(report.landings.find((page) => page.route === '/lp/baseline-readiness')?.views).toBeNull();
  });

  test('editors cannot manage commercial data and partners cannot see each other', async () => {
    expect(canManageCommercial('admin')).toBe(true);
    expect(canManageCommercial('editor')).toBe(false);
    const partners = fixture.partners;
    expect(visiblePartnerIds(partners, { role: 'editor', authUserId: 'auth_synthetic_harbor' })).toEqual({
      mode: 'unauthorized',
      ids: [],
    });
    expect(
      visiblePartnerIds(partners, { role: 'user', authUserId: 'auth_synthetic_harbor' }).ids,
    ).toEqual(['partner-harbor']);
    const editor = await partnerDesk({ role: 'editor', authUserId: 'auth_synthetic_harbor' });
    expect(editor.closed).toBe('unauthorized');
    expect(editor.partner).toBeNull();
    expect(editor.agreements).toEqual([]);
    expect(JSON.stringify(editor)).not.toContain('Harbor');
    expect(partnerDeskHttpStatus(editor)).toBe(403);
    const harbor = await partnerDesk({ role: 'user', authUserId: 'auth_synthetic_harbor' });
    expect(harbor.closed).toBeNull();
    expect(harbor.partner?.id).toBe('partner-harbor');
    expect(harbor.agreements).toHaveLength(0);
    expect(harbor.payments.owedCents).toBeNull();
    expect(harbor.paymentHistory).toEqual([]);
    const northwind = await partnerDesk({
      role: 'admin',
      authUserId: 'admin',
      previewPartnerId: 'partner-northwind',
    });
    expect(northwind.closed).toBeNull();
    expect(northwind.mode).toBe('admin_preview');
    expect(northwind.partner?.id).toBe('partner-northwind');
    expect(northwind.performance.attributedCheckouts).toBeNull();
  });
});

describe('workspace actions', () => {
  beforeEach(async () => {
    await resetCommercialWorkspace();
  });

  test('price versions append and activation, payout, and mail are refused', async () => {
    const before = (await getCommercialState()).offers[0].prices.map((price) => ({ ...price }));
    const added = await act({
      type: 'add_price_version',
      offerId: 'offer-nutrition-os',
      name: 'Annual prepaid revised',
      interval: 'annual',
      amountCents: 8999,
      trialDays: 14,
    });
    expect(added.ok).toBe(true);
    const prices = (await getCommercialState()).offers[0].prices;
    expect(prices.find((price) => price.id === 'price-nos-annual-v1')).toMatchObject(before[0]);
    expect(prices.filter((price) => price.interval === 'annual')).toHaveLength(2);
    expect(await applyCommercialAction({ type: 'activate_live_price', offerId: 'offer-nutrition-os' })).toMatchObject({
      ok: false,
      code: 'PRICE_ACTIVATION_BLOCKED',
    });
    expect(await applyCommercialAction({ type: 'execute_payout', partnerId: 'partner-northwind' })).toMatchObject({
      ok: false,
      code: 'PAYOUT_EXECUTION_BLOCKED',
    });
    expect(await applyCommercialAction({ type: 'send_partner_message', partnerId: 'partner-northwind', template: 'hello' })).toMatchObject({
      ok: false,
      code: 'AUTOMATION_SEND_BLOCKED',
    });
    expect((await listOffers('2026-12-06T18:00:00.000Z'))[0].live).toBe('not_live');
  });

  test('integrative care can hold a planning price and sign-off is auditable', async () => {
    await act({
      type: 'create_offer',
      name: 'Care consult',
      category: 'Integrative Care',
    });
    const care = (await getCommercialState()).offers.find((offer) => offer.name === 'Care consult');
    expect(care).toBeTruthy();
    expect(
      await act({
        type: 'add_price_version',
        offerId: care!.id,
        name: 'Care',
        interval: 'quarterly',
        amountCents: 7900,
        trialDays: 0,
      }),
    ).toMatchObject({ ok: true, code: 'applied' });
    const stored = (await getCommercialState()).offers.find((offer) => offer.id === care!.id);
    expect(stored?.liveActivationAuthorized).toBe(false);
    expect(stored?.prices[0]).toMatchObject({
      interval: 'quarterly',
      billingShape: 'recurring',
      amountCents: 7900,
      stripePriceId: null,
    });
    expect(await act({ type: 'activate_live_price', offerId: care!.id })).toMatchObject({
      ok: false,
      code: 'PRICE_ACTIVATION_BLOCKED',
    });
    const version = (await getCommercialState()).agreements[0];
    const hash = agreementSha256(version.body);
    const signed = await act({
      type: 'record_signoff',
      agreementVersionId: version.id,
      documentSha256: hash,
    });
    expect(signed).toMatchObject({ ok: true, code: 'applied' });
    expect(
      await act({
        type: 'record_signoff',
        agreementVersionId: version.id,
        documentSha256: hash,
      }),
    ).toMatchObject({ ok: true, code: 'duplicate_signoff' });
    expect((await getCommercialState()).signoffs).toHaveLength(1);
    expect((await getCommercialState()).automations.every((item) => item.status === 'not_sent')).toBe(true);
    expect((await getCommercialState()).audit.some((event) => event.action === 'record_signoff')).toBe(true);
  });

  test('the operating view does not invent cash or owed commission', async () => {
    const view = await buildOperationalView({}, '2026-12-06T18:00:00.000Z');
    expect(view.productionWrite).toBe(false);
    expect(view.reconciliation.collectedCashCents).toBeNull();
    expect(view.reconciliation.confirmedRefundCents).toBeNull();
    expect(view.perOffer[0]?.renewalRate).toBeNull();
    expect(view.funnel.find((step) => step.step === 'Collected cash')?.meaning).toBe('unavailable');
    expect(view.overview.find((item) => item.label === 'Commission owed')?.meaning).toBe('blank');
    expect(view.costs.every((cost) => cost.amountCents === null)).toBe(true);
    expect(JSON.stringify(view)).not.toMatch(/answer|@example|24\.99|199\.99/);
  });

  test('a repeated offer key is refused and the audit actor is the session', async () => {
    const parsed = parseCommercialAction({
      type: 'create_offer',
      name: 'Nutrition OS',
      category: 'Nutrition OS',
      actor: 'imposter',
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.action).not.toHaveProperty('actor');
    const duplicate = await act(parsed.action, '2026-12-06T18:00:00.000Z', sessionActor('session-user'));
    expect(duplicate).toMatchObject({ ok: false, code: 'DUPLICATE_OFFER_KEY' });
    expect(parseCommercialAction({ type: 'create_offer', name: 'Only a name' })).toMatchObject({
      ok: false,
      code: 'ACTION_INVALID',
    });
    const created = await act(
      { type: 'create_offer', name: 'Session offer', category: 'Media & Sponsorships' },
      '2026-12-06T18:00:00.000Z',
      sessionActor('session-user'),
    );
    expect(created.ok).toBe(true);
    expect((await getCommercialState()).audit.some((event) => event.actor === 'session-user')).toBe(true);
    expect((await getCommercialState()).audit.some((event) => event.actor === 'imposter')).toBe(false);
    expect(await applyCommercialAction(
      { type: 'create_offer', name: 'No session', category: 'Nutrition OS' },
      '2026-12-06T18:00:00.000Z',
    )).toMatchObject({ ok: false, code: 'AUDIT_ACTOR_REQUIRED' });
  });

  test('email, period, and channel filters change charges the same way they change the funnel', async () => {
    const email = await buildOperationalView({ source: 'email' }, '2026-12-06T18:00:00.000Z');
    expect(email.traffic.completed).toBe(1);
    expect(email.reconciliation.confirmedChargeCents).toBe(7999);
    expect(email.perOffer.find((offer) => offer.offerKey === 'nutrition-os')?.confirmedChargeCents).toBe(7999);

    const later = await buildOperationalView({ from: '2026-12-04', to: '2026-12-04' }, '2026-12-06T18:00:00.000Z');
    expect(later.traffic.completed).toBe(1);
    expect(later.reconciliation.confirmedChargeCents).toBe(0);

    const native = await buildOperationalView({ channel: 'native' }, '2026-12-06T18:00:00.000Z');
    expect(native.traffic.completed).toBe(0);
    expect(native.reconciliation.confirmedChargeCents).toBe(0);

    const amounts = [
      ...createFixtureState().amounts,
      {
        id: 'amt_refund_affiliate',
        stripeObjectId: 're_synthetic',
        checkoutSessionId: 'sess_s5',
        kind: 'refund' as const,
        amountCents: 100,
        currency: 'usd' as const,
        occurredAt: '2026-12-04T18:00:00.000Z',
        source: 'stripe_amount_ledger' as const,
      },
    ];
    const fixture = createFixtureState();
    const affiliate = reconcileCheckout(
      fixture.checkouts.filter((row) => row.acquisitionSource === 'affiliate'),
      amounts,
      { from: '2026-12-04', to: '2026-12-04' },
    );
    expect(affiliate.confirmedRefundCents).toBe(100);
    expect(affiliate.confirmedChargeCents).toBe(0);
    const emailOnly = reconcileCheckout(
      fixture.checkouts.filter((row) => row.acquisitionSource === 'email'),
      amounts,
      {},
    );
    expect(emailOnly.confirmedChargeCents).toBe(7999);
    expect(emailOnly.confirmedRefundCents).toBeNull();
  });
});

describe('server store without a local JSON file', () => {
  const previousFile = process.env.COMMERCIAL_WORKSPACE_FILE;

  afterEach(() => {
    if (previousFile === undefined) delete process.env.COMMERCIAL_WORKSPACE_FILE;
    else process.env.COMMERCIAL_WORKSPACE_FILE = previousFile;
  });

  test('writes stay in the synthetic store and ignore a workspace file path', async () => {
    process.env.COMMERCIAL_WORKSPACE_FILE = path.join(process.cwd(), '.local', 'commercial-workspace.json');
    await resetCommercialWorkspace();
    const saved = await act(
      { type: 'create_offer', name: 'Restart check', category: 'Nutrition OS' },
      '2026-12-06T20:00:00.000Z',
    );
    expect(saved.ok).toBe(true);
    expect(saved).toMatchObject({ code: 'applied' });
    expect(await commercialPersistence()).toMatchObject({
      kind: 'synthetic',
      localFile: false,
      hostedDatabaseWrite: false,
      durable: false,
    });
    await reloadCommercialWorkspace();
    const state = await getCommercialState();
    expect(state.offers.some((offer) => offer.name === 'Restart check')).toBe(true);
    expect(state.persistence).toBe('synthetic');
    expect(fs.existsSync(path.join(process.cwd(), '.local', 'commercial-workspace.json'))).toBe(false);
    const refused = await applyCommercialAction({ type: 'activate_live_price', offerId: 'offer-nutrition-os' });
    expect(refused).toMatchObject({ ok: false, code: 'PRICE_ACTIVATION_BLOCKED' });
  });
});

describe('assessment events and price-option readiness', () => {
  test('events use the table columns and a failure is not a counted zero', () => {
    const rows = buildAssessmentEventRows([
      { assessmentType: 'baseline', sessionId: 's', eventType: 'assessment_started', metadata: { lastQuestionIndex: 1 } },
    ]);
    expect(rows[0]).toMatchObject({ event_type: 'assessment_started', metadata: { lastQuestionIndex: 1 } });
    expect(rows[0]).not.toHaveProperty('event_name');
    expect(assessmentEventFailure('column event_type does not exist')).toMatchObject({
      success: false,
      inserted: 0,
      counted: false,
    });
  });

  test('a missing event_type column is retried as event_name, and other errors are not', async () => {
    const events = [
      { assessmentType: 'baseline', sessionId: 's', eventType: 'assessment_started', metadata: { lastQuestionIndex: 1 } },
    ];
    const shapes: string[] = [];
    const written = await insertAssessmentEventsAcceptingEitherShape(async (rows) => {
      shapes.push('event_type' in rows[0] ? 'event_type' : 'event_name');
      if ('event_type' in rows[0]) {
        return { error: { message: 'column event_type of relation assessment_events does not exist' } };
      }
      expect(rows[0]).toMatchObject({ event_name: 'assessment_started', properties: { lastQuestionIndex: 1 } });
      expect(rows[0]).not.toHaveProperty('event_type');
      return { count: rows.length };
    }, events);
    expect(written).toEqual({ ok: true, inserted: 1 });
    expect(shapes).toEqual(['event_type', 'event_name']);

    let calls = 0;
    const kept = await insertAssessmentEventsAcceptingEitherShape(async () => {
      calls += 1;
      return { count: 1 };
    }, events);
    expect(kept).toEqual({ ok: true, inserted: 1 });
    expect(calls).toBe(1);

    const refused = await insertAssessmentEventsAcceptingEitherShape(async () => {
      return { error: { message: 'permission denied for table assessment_events' } };
    }, events);
    expect(refused).toEqual({ ok: false, message: 'permission denied for table assessment_events' });
  });

  test('an active price option without a Stripe id fails even when the parent looks fine', () => {
    const report = buildStripeOfferReadinessReport(
      [{ offer_key: 'nutrition-os', is_active: true, billing_model: 'subscription', stripe_price_id: 'price_parent' }],
      [{ offer_key: 'nutrition-os', entitlement_key: 'journal', is_active: true }],
      '2026-12-06T00:00:00.000Z',
      {
        priceOptions: [
          {
            price_option_key: 'nutrition-os-quarterly',
            offer_key: 'nutrition-os',
            is_active: true,
            billing_model: 'subscription',
            stripe_price_id: null,
          },
        ],
      },
    );
    expect(report.summary.ok).toBe(false);
    expect(report.findings.some((finding) => finding.code === 'price_option_missing_price_id')).toBe(true);
    expect(report.price_option_coverage).toBe('checked');
  });
});

describe('synthetic store sharing and reset', () => {
  afterEach(async () => {
    delete process.env.COMMERCIAL_STORE;
    delete process.env.COMMERCIAL_PGHOST;
    delete process.env.COMMERCIAL_PGUSER;
    delete process.env.COMMERCIAL_PGDATABASE;
    delete process.env.COMMERCIAL_PGPASSWORD;
    delete process.env.NEXT_RUNTIME;
    await closeCommercialPostgresPool();
    await resetCommercialWorkspace();
  });

  test('the admin API and the page render share one synthetic slot', async () => {
    await resetCommercialWorkspace();
    const saved = await act({
      type: 'create_offer',
      name: 'Shared slot',
      category: 'Nutrition OS',
    });
    expect(saved.ok).toBe(true);
    const host = globalThis as typeof globalThis & { [SYNTHETIC_STORE_SLOT]?: { state: CommercialState } };
    const slot = host[SYNTHETIC_STORE_SLOT];
    expect(slot?.state.offers.some((offer) => offer.name === 'Shared slot')).toBe(true);
    const copy = structuredClone(slot!.state);
    const extra = structuredClone(copy.offers[0]);
    extra.id = 'offer-from-page';
    extra.offerKey = 'from-the-page-bundle';
    extra.name = 'From the page bundle';
    copy.offers.push(extra);
    slot!.state = copy;
    await reloadCommercialWorkspace();
    const state = await getCommercialState();
    expect(state.offers.some((offer) => offer.name === 'From the page bundle')).toBe(true);
    expect(state.offers.some((offer) => offer.name === 'Shared slot')).toBe(true);
  });

  test('synthetic mode is refused when the edge runtime cannot share the slot', async () => {
    process.env.NEXT_RUNTIME = 'edge';
    await expect(resetCommercialWorkspace()).rejects.toThrow(/refused/);
    delete process.env.NEXT_RUNTIME;
  });

  test('an ambiguous link or a failed read returns no partner records', async () => {
    await resetCommercialWorkspace();
    const harbor = await partnerDesk({ role: 'user', authUserId: 'auth_synthetic_harbor' });
    expect(harbor.partner?.displayName).toContain('Harbor');

    const host = globalThis as typeof globalThis & { [SYNTHETIC_STORE_SLOT]?: { state: CommercialState } };
    const slot = host[SYNTHETIC_STORE_SLOT];
    const copy = structuredClone(slot!.state);
    const extra = structuredClone(copy.partners.find((partner) => partner.id === 'partner-harbor')!);
    extra.id = 'partner-harbor-duplicate';
    copy.partners.push(extra);
    slot!.state = copy;

    const ambiguous = await partnerDesk({ role: 'user', authUserId: 'auth_synthetic_harbor' });
    expect(ambiguous.closed).toBe('ambiguous');
    expect(ambiguous.partner).toBeNull();
    expect(ambiguous.agreements).toEqual([]);
    expect(ambiguous.resources).toEqual([]);
    expect(JSON.stringify(ambiguous)).not.toContain('Harbor');
    expect(partnerDeskHttpStatus(ambiguous)).toBe(409);

    const unnamed = await partnerDesk({ role: 'admin', authUserId: 'admin' });
    expect(unnamed.closed).toBe('unauthorized');
    expect(unnamed.partner).toBeNull();
    expect(partnerDeskHttpStatus(unnamed)).toBe(403);

    const preview = await partnerDesk({
      role: 'admin',
      authUserId: 'admin',
      previewPartnerId: 'partner-northwind',
    });
    expect(preview.closed).toBeNull();
    expect(preview.agreements.some((agreement) => agreement.id === 'agr-nw-v1')).toBe(true);

    process.env.COMMERCIAL_STORE = 'local_postgres';
    process.env.COMMERCIAL_PGHOST = '/tmp/commercial-partner-unreadable-socket';
    process.env.COMMERCIAL_PGUSER = 'nobody';
    process.env.COMMERCIAL_PGDATABASE = 'none';
    await closeCommercialPostgresPool();
    const failed = await partnerDesk({
      role: 'admin',
      authUserId: 'admin',
      previewPartnerId: 'partner-northwind',
    });
    expect(failed.closed).toBe('unsuccessful');
    expect(failed.partner).toBeNull();
    expect(failed.agreements).toEqual([]);
    expect(JSON.stringify(failed)).not.toContain('partner-harbor');
    expect(JSON.stringify(failed)).not.toContain('Northwind');
    expect(JSON.stringify(failed)).not.toContain('Harbor');
    expect(JSON.stringify(failed)).not.toContain('agr-nw-v1');
    expect(partnerDeskHttpStatus(failed)).toBe(503);
    const editorWhileDown = await partnerDesk({ role: 'editor', authUserId: 'auth_synthetic_harbor' });
    expect(editorWhileDown.closed).toBe('unauthorized');
    expect(editorWhileDown.partner).toBeNull();
    expect(JSON.stringify(editorWhileDown)).not.toContain('Harbor');
    expect(partnerDeskHttpStatus(editorWhileDown)).toBe(403);
  });

  test('a stored audit id is not reused for the next edit', async () => {
    await resetCommercialWorkspace();
    const host = globalThis as typeof globalThis & { [SYNTHETIC_STORE_SLOT]?: { state: CommercialState } };
    const slot = host[SYNTHETIC_STORE_SLOT];
    const copy = structuredClone(slot!.state);
    copy.offers = [];
    copy.audit = [
      {
        id: 'audit-2',
        at: '2026-01-15T00:00:00.000Z',
        actor: 'stored-writer',
        action: 'record_fact',
        detail: 'kept',
      },
    ];
    slot!.state = copy;
    const saved = await act(
      { type: 'create_offer', name: 'After history', category: 'Nutrition OS' },
      '2026-12-06T21:00:00.000Z',
    );
    expect(saved.ok).toBe(true);
    const state = await getCommercialState();
    const ids = state.audit.map((event) => event.id);
    expect(ids).toContain('audit-2');
    expect(new Set(ids).size).toBe(ids.length);
    expect(state.offers.map((offer) => offer.name)).toEqual(['After history']);
  });

  test('fixture initialization is refused once any stored row exists', () => {
    expect(fixtureInitializationAllowed([0, 0, 0])).toBe(true);
    expect(fixtureInitializationAllowed([0, 1])).toBe(false);
    expect(() => assertDestructiveTestHost('127.0.0.1')).toThrow(/loopback/);
    expect(() => assertDestructiveTestHost('localhost')).toThrow(/loopback/);
    expect(() => assertDestructiveTestHost('::1')).toThrow(/loopback/);
    expect(() => assertDestructiveTestHost('/tmp/nds01a_abcdef0123456789/sock')).not.toThrow();
  });

  test('reset does not write fixtures when COMMERCIAL_PGHOST is exported', async () => {
    process.env.COMMERCIAL_STORE = 'local_postgres';
    process.env.COMMERCIAL_PGHOST = '/tmp/commercial-reset-must-not-connect';
    process.env.COMMERCIAL_PGUSER = 'nobody';
    process.env.COMMERCIAL_PGDATABASE = 'none';
    process.env.COMMERCIAL_PGPASSWORD = '';
    await expect(resetCommercialWorkspace()).resolves.toBeUndefined();
    delete process.env.COMMERCIAL_STORE;
    await resetCommercialWorkspace();
    const saved = await act({
      type: 'create_offer',
      name: 'Ambient host ignored',
      category: 'Nutrition OS',
    });
    expect(saved.ok).toBe(true);
    expect(await commercialPersistence()).toMatchObject({ kind: 'synthetic', hostedDatabaseWrite: false });
  });
});

describe('draft SQL', () => {
  const root = path.join(process.cwd(), 'scripts/sql/commercial');
  const draft = fs.readFileSync(path.join(root, '001_draft_commercial_management.sql'), 'utf8');
  const fixture = fs.readFileSync(path.join(root, '002_synthetic_fixtures.sql'), 'utf8');
  const facts = fs.readFileSync(path.join(root, '003_draft_operational_facts.sql'), 'utf8');
  const rollback = fs.readFileSync(path.join(root, '099_rollback_draft.sql'), 'utf8');

  test('the draft does not seed live offers or Stripe prices', () => {
    const combined = `${draft}\n${fixture}`.toLowerCase();
    expect(combined).not.toMatch(/insert\s+into\s+public\.offers\s*\(/);
    expect(combined).not.toMatch(/insert\s+into\s+public\.price_options\s*\(/);
    expect(combined).toContain('do not run against hosted');
    expect(draft).toContain('stripe_price_id IS NULL');
    expect(draft).toContain('baseline_during_trial = FALSE');
    expect(fixture).toContain('7999');
    expect(fixture).toContain('2999');
    expect(fixture).not.toMatch(/'price_[A-Za-z0-9]+'/);
    expect(facts).toContain('commercial_costs_not_stored');
    expect(facts).toContain('stored_renewal_fact');
    expect(rollback).toContain('commercial_renewal_facts');
    expect(rollback).not.toMatch(/drop\s+table\s+if\s+exists\s+public\.offers/i);
    expect(draft).toContain('Affiliate Payout remains the owner');
    expect(`${draft}\n${facts}`).not.toMatch(/commercial_(payout|ledger)/);
    const drops = rollback
      .split(/\r?\n/)
      .map((line) => line.match(/^DROP TABLE IF EXISTS public\.([a-z0-9_]+);$/i)?.[1])
      .filter((name): name is string => Boolean(name));
    expect(drops).toEqual([...COMMERCIAL_TABLES]);
  });

  test('the API revoke removes audit privileges without deleting audit rows', () => {
    const revoke = fs.readFileSync(path.join(root, '005_revoke_commercial_api_grants.sql'), 'utf8');
    expect(revoke).toContain('REVOKE ALL ON TABLE public.%I FROM anon, authenticated, service_role, PUBLIC');
    for (const table of COMMERCIAL_TABLES) {
      expect(revoke).toContain(`'${table}'`);
    }
    expect(revoke).toContain('commercial_audit is still granted to an API role');
    expect(revoke).toContain('commercial_runtime can truncate commercial_audit');
    expect(revoke).not.toMatch(/\bdelete\s+from\b/i);
    expect(revoke).not.toMatch(/\btruncate\s+(table\s+)?public\./i);
    expect(revoke).not.toMatch(/\bdrop\s+table\b/i);
    expect(revoke).not.toMatch(/alter\s+role\s+commercial_runtime/i);
    expect(revoke).not.toMatch(/password/i);
  });
});

describe('operational persistence', () => {
  const previousPersistence = process.env.COMMERCIAL_PERSISTENCE;
  const previousUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const previousSql = process.env.SUPABASE_DB_URL;

  afterEach(async () => {
    if (previousPersistence === undefined) delete process.env.COMMERCIAL_PERSISTENCE;
    else process.env.COMMERCIAL_PERSISTENCE = previousPersistence;
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = previousUrl;
    if (previousSql === undefined) delete process.env.SUPABASE_DB_URL;
    else process.env.SUPABASE_DB_URL = previousSql;
    await closeCommercialPostgresPool();
    await resetCommercialWorkspace();
  });

  test('fixture initialization and reset stay off, and the SQL host must be the app project', async () => {
    process.env.COMMERCIAL_PERSISTENCE = 'fine_diet';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    delete process.env.SUPABASE_DB_URL;
    await expect(resetCommercialWorkspace()).rejects.toThrow(/refused in an operational environment/);
    await expect(postgresStore.save(createFixtureState())).rejects.toThrow(/refused in an operational environment/);
    await expect(postgresStore.load()).rejects.toThrow(/no SQL connection/);
    expect(postgresStore.kind).toBe('fine_diet');
    const target = assertOperationalFineDietTarget({
      NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_DB_URL: 'postgres://commercial_runtime:local-not-a-secret@db.example.supabase.co:5432/postgres',
    });
    expect(target).toMatchObject({
      projectRef: 'example',
      database: 'postgres',
      role: 'commercial_runtime',
      sqlHost: 'db.example.supabase.co',
      transport: 'direct',
    });
    const pooler = assertOperationalFineDietTarget({
      NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_DB_URL: `postgres://commercial_runtime.example:local-not-a-secret@${FINE_DIET_SUPAVISOR_HOST}:6543/postgres`,
    });
    expect(pooler).toMatchObject({
      projectRef: 'example',
      role: 'commercial_runtime.example',
      sqlHost: FINE_DIET_SUPAVISOR_HOST,
      port: 6543,
      transport: 'supavisor',
    });
    expect(() =>
      assertOperationalFineDietTarget({
        NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_DB_URL: 'postgres://commercial_runtime:local-not-a-secret@db.other.supabase.co:5432/postgres',
      }),
    ).toThrow(/outside the existing Fine Diet project/);
  });

  test('the pooler guard rejects a mismatched project, an unauthorized role, and an untrusted endpoint', () => {
    const api = { NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co' };
    const reject = (url: string, pattern: RegExp) => {
      expect(() => assertOperationalFineDietTarget({ ...api, SUPABASE_DB_URL: url })).toThrow(pattern);
    };
    reject(
      'postgres://commercial_runtime.other:local-not-a-secret@aws-1-us-east-2.pooler.supabase.com:6543/postgres',
      /outside the existing Fine Diet project/,
    );
    reject(
      'postgres://commercial_runtime:local-not-a-secret@notdb.example.supabase.co:5432/postgres',
      /untrusted SQL endpoint/,
    );
    reject(
      'postgres://app_role:local-not-a-secret@db.example.supabase.co:5432/postgres',
      /unauthorized database role/,
    );
    reject(
      'postgres://postgres:local-not-a-secret@db.example.supabase.co:5432/postgres',
      /unauthorized database role/,
    );
    reject(
      'postgres://commercial_runtime:local-not-a-secret@aws-1-us-east-2.pooler.supabase.com:6543/postgres',
      /unauthorized database role/,
    );
    reject(
      'postgres://postgres.example:local-not-a-secret@aws-1-us-east-2.pooler.supabase.com:6543/postgres',
      /unauthorized database role/,
    );
    reject(
      'postgres://commercial_runtime.example:local-not-a-secret@db.example.supabase.co:5432/postgres',
      /unauthorized database role/,
    );
    reject('postgres://commercial_runtime:local-not-a-secret@evil.example:5432/postgres', /untrusted SQL endpoint/);
    reject(
      'postgres://commercial_runtime.example:local-not-a-secret@aws-0-us-east-2.pooler.supabase.com:6543/postgres',
      /untrusted SQL endpoint/,
    );
    reject(
      'postgres://commercial_runtime.example:local-not-a-secret@aws-1-us-east-2.pooler.supabase.com.evil.example:6543/postgres',
      /untrusted SQL endpoint/,
    );
    reject(
      'postgres://commercial_runtime.example:local-not-a-secret@aws-1-us-east-2.pooler.supabase.com:5432/postgres',
      /untrusted SQL endpoint/,
    );
    reject(
      'postgres://commercial_runtime:local-not-a-secret@db.example.supabase.co:6543/postgres',
      /untrusted SQL endpoint/,
    );
    reject(
      'postgres://commercial_runtime.example:local-not-a-secret@aws-1-us-east-2.pooler.supabase.com:6543/postgres?sslmode=disable',
      /untrusted SQL endpoint/,
    );
  });

  test('a failed operational read stays empty when the module started on the fixture', async () => {
    delete process.env.COMMERCIAL_PERSISTENCE;
    await resetCommercialWorkspace();
    const fixture = await getCommercialState();
    expect(fixture.amounts.some((row) => row.amountCents === 7999)).toBe(true);

    process.env.COMMERCIAL_PERSISTENCE = 'fine_diet';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co';
    delete process.env.SUPABASE_DB_URL;

    const desk = await partnerDesk({ role: 'user', authUserId: 'fd-staging-member', previewPartnerId: null });
    expect(desk.closed).toBe('unsuccessful');
    expect(desk.partner).toBeNull();
    expect(desk.agreements).toEqual([]);

    const emptied = await getCommercialState();
    expect(emptied.persistence).toBe('fine_diet');
    expect(emptied.offers).toEqual([]);
    expect(emptied.checkouts).toEqual([]);
    expect(emptied.amounts).toEqual([]);
    expect(emptied.amounts.some((row) => row.amountCents === 7999)).toBe(false);

    const view = await buildOperationalView({}, '2026-12-06T18:00:00.000Z');
    expect(view.reconciliation.confirmedChargeCents).toBe(0);
    expect(view.reconciliation.collectedCashCents).toBeNull();
    expect(view.reconciliation.usesListPrice).toBe(false);
    const persistence = await commercialPersistence();
    expect(persistence.kind).toBe('fine_diet');
    expect(persistence.durable).toBe(false);
    expect(persistence.blocked).toMatch(/No fixture was written/);
  });
});

describe('scoped commercial writes', () => {
  function base(): CommercialState {
    const state = createEmptyOperationalState();
    state.offers = [
      {
        id: 'offer-kept',
        offerKey: 'kept',
        name: 'Kept',
        category: 'Nutrition OS',
        acceptance: 'draft',
        deployment: 'not_deployed',
        channelAvailable: false,
        waitlistOnly: true,
        liveActivationAuthorized: false,
        createdAt: '2026-12-01T00:00:00.000Z',
        prices: [
          {
            id: 'price-kept',
            offerId: 'offer-kept',
            version: 1,
            name: 'Annual',
            interval: 'annual',
            billingShape: 'recurring',
            packageKeys: [],
            termMonths: 12,
            amountCents: 100,
            trialDays: 0,
            currency: 'usd',
            classification: 'standard',
            includesBaseline: true,
            baselineDuringTrial: false,
            stripePriceId: null,
            effectiveFrom: null,
            effectiveTo: null,
            createdAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        targets: [],
      },
      {
        id: 'offer-drop',
        offerKey: 'drop',
        name: 'Drop',
        category: 'Nutrition OS',
        acceptance: 'draft',
        deployment: 'not_deployed',
        channelAvailable: false,
        waitlistOnly: true,
        liveActivationAuthorized: false,
        createdAt: '2026-12-01T00:00:00.000Z',
        prices: [
          {
            id: 'price-drop',
            offerId: 'offer-drop',
            version: 1,
            name: 'Annual',
            interval: 'annual',
            billingShape: 'recurring',
            packageKeys: [],
            termMonths: 12,
            amountCents: 100,
            trialDays: 0,
            currency: 'usd',
            classification: 'standard',
            includesBaseline: true,
            baselineDuringTrial: false,
            stripePriceId: null,
            effectiveFrom: null,
            effectiveTo: null,
            createdAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        targets: [
          {
            id: 'target-drop',
            version: 1,
            label: 'Starts',
            comparator: 'at_least',
            low: 1,
            high: null,
            unit: 'count',
            actual: null,
            actualSource: null,
          },
        ],
      },
    ];
    state.checkouts = [
      {
        id: 'checkout-kept',
        sessionId: 'sess-kept',
        eventType: 'checkout_started',
        occurredAt: '2026-12-02T00:00:00.000Z',
        offerKey: 'kept',
        priceOptionKey: null,
        acquisitionSource: 'organic',
        accessChannel: 'web',
        placement: null,
        journey: 'direct',
      },
    ];
    state.audit = [
      {
        id: 'audit-kept',
        at: '2026-12-02T00:00:00.000Z',
        actor: 'person-admin',
        action: 'seed',
        detail: 'existing history',
      },
    ];
    return state;
  }

  test('a scoped write leaves unrelated facts and only appends audit', () => {
    const previous = base();
    const next = structuredClone(previous);
    const renamed = next.offers.find((offer) => offer.id === 'offer-kept');
    if (!renamed) throw new Error('missing kept offer');
    renamed.name = 'Kept renamed';
    next.offers = next.offers.filter((offer) => offer.id !== 'offer-drop');
    next.audit.push({
      id: 'audit-new',
      at: '2026-12-07T15:00:00.000Z',
      actor: 'person-admin',
      action: 'rename',
      detail: 'kept offer renamed',
    });

    const plan = planScopedCommercialWrite(previous, next);
    expect(plan.filter((change) => change.action === 'delete').map((change) => change.id)).toEqual([
      'target-drop',
      'price-drop',
      'offer-drop',
    ]);
    expect(plan).toContainEqual({ table: 'commercial_offers', id: 'offer-kept', action: 'update' });
    expect(plan).toContainEqual({ table: 'commercial_audit', id: 'audit-new', action: 'insert' });
    expect(plan.some((change) => change.id === 'checkout-kept' || change.id === 'price-kept' || change.id === 'audit-kept')).toBe(
      false,
    );
    expect(plan.some((change) => change.table === 'commercial_audit' && change.action !== 'insert')).toBe(false);
    const priceDelete = plan.findIndex((change) => change.id === 'price-drop');
    const offerDelete = plan.findIndex((change) => change.id === 'offer-drop');
    expect(offerDelete).toBeGreaterThan(priceDelete);
  });

  test('audit history cannot be removed or rewritten', () => {
    const previous = base();
    const removed = structuredClone(previous);
    removed.audit = [];
    expect(() => planScopedCommercialWrite(previous, removed)).toThrow(/audit history cannot be removed/);

    const rewritten = structuredClone(previous);
    rewritten.audit[0].detail = 'changed';
    expect(() => planScopedCommercialWrite(previous, rewritten)).toThrow(/audit history cannot be rewritten/);
  });

  test('a later writer planned after the first commit keeps the first writer’s rows', () => {
    const previous = base();
    const afterFirst = structuredClone(previous);
    afterFirst.offers.push({
      id: 'offer-first',
      offerKey: 'first',
      name: 'First',
      category: 'Nutrition OS',
      acceptance: 'draft',
      deployment: 'not_deployed',
      channelAvailable: false,
      waitlistOnly: true,
      liveActivationAuthorized: false,
      createdAt: '2026-12-07T15:01:00.000Z',
      prices: [],
      targets: [],
    });
    afterFirst.audit.push({
      id: 'audit-first',
      at: '2026-12-07T15:01:00.000Z',
      actor: 'person-admin',
      action: 'create_offer',
      detail: 'first writer',
    });
    const firstPlan = planScopedCommercialWrite(previous, afterFirst);
    expect(firstPlan.filter((change) => change.action === 'delete')).toEqual([]);
    expect(firstPlan).toEqual([
      { table: 'commercial_offers', id: 'offer-first', action: 'insert' },
      { table: 'commercial_audit', id: 'audit-first', action: 'insert' },
    ]);

    const afterSecond = structuredClone(afterFirst);
    afterSecond.checkouts.push({
      id: 'checkout-second',
      sessionId: 'sess-second',
      eventType: 'checkout_completed',
      occurredAt: '2026-12-07T15:02:00.000Z',
      offerKey: 'kept',
      priceOptionKey: null,
      acquisitionSource: 'direct',
      accessChannel: 'web',
      placement: null,
      journey: 'direct',
    });
    afterSecond.audit.push({
      id: 'audit-second',
      at: '2026-12-07T15:02:00.000Z',
      actor: 'person-admin',
      action: 'record_checkout',
      detail: 'second writer',
    });
    const secondPlan = planScopedCommercialWrite(afterFirst, afterSecond);
    expect(secondPlan.some((change) => change.id === 'offer-first' || change.id === 'offer-kept' || change.id === 'checkout-kept')).toBe(
      false,
    );
    expect(secondPlan).toEqual([
      { table: 'commercial_checkout_facts', id: 'checkout-second', action: 'insert' },
      { table: 'commercial_audit', id: 'audit-second', action: 'insert' },
    ]);
  });
});
