import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { describe, expect, test, beforeEach, afterEach } from '@jest/globals';

import { phaseIncludesBaseline } from '@/lib/commercial/baselineBenefit';
import { deriveLive } from '@/lib/commercial/liveStatus';
import { defaultPlanningAssumptions, evaluatePlanning } from '@/lib/commercial/planning';
import { commissionVisibility, reconcileCheckout } from '@/lib/commercial/reconciliation';
import { buildTrafficReport } from '@/lib/commercial/traffic';
import { canManageCommercial, visiblePartnerIds } from '@/lib/commercial/permissions';
import { buildAssessmentEventRows, assessmentEventFailure } from '@/lib/commercial/assessmentEvents';
import { createFixtureState } from '@/lib/commercial/fixtures';
import {
  agreementSha256,
  applyCommercialAction,
  commercialPersistence,
  getCommercialState,
  listOffers,
  partnerDesk,
  reloadCommercialWorkspace,
  resetCommercialWorkspace,
} from '@/lib/commercial/workspace';
import { buildOperationalView } from '@/lib/commercial/operationalView';
import { buildStripeOfferReadinessReport } from '@/lib/admin/stripeOfferReadinessReport';

describe('Nutrition OS baseline and live status', () => {
  test('the full 21-Day Baseline is paid-only', () => {
    expect(phaseIncludesBaseline('trial')).toBe(false);
    expect(phaseIncludesBaseline('paid')).toBe(true);
  });

  test('accepted Nutrition OS prices are not live without activation', () => {
    resetCommercialWorkspace();
    const offers = listOffers('2026-12-06T18:00:00.000Z');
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
    expect(result.display.contribution).toBe(779.57);
    expect(result.operatingMargin).toBeNull();
    expect(result.renewal.laterCommission).toBe(0);
    expect(result.renewal.fourQuarterComparison).toBeCloseTo(119.96, 2);
    expect(result.discountDollars).toBe(0);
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

  test('landing conversion stays blank when visits were not measured', () => {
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
    expect(measured?.conversion).not.toBeNull();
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

  test('editors cannot manage commercial data and partners cannot see each other', () => {
    expect(canManageCommercial('admin')).toBe(true);
    expect(canManageCommercial('editor')).toBe(false);
    const partners = fixture.partners;
    expect(visiblePartnerIds(partners, { role: 'editor', authUserId: 'auth_synthetic_harbor' }).ids).toEqual([]);
    expect(
      visiblePartnerIds(partners, { role: 'user', authUserId: 'auth_synthetic_harbor' }).ids,
    ).toEqual(['partner-harbor']);
    const harbor = partnerDesk({ role: 'user', authUserId: 'auth_synthetic_harbor' });
    expect(harbor.partner?.id).toBe('partner-harbor');
    expect(harbor.agreements).toHaveLength(0);
    expect(harbor.payments.owedCents).toBeNull();
    const northwind = partnerDesk({
      role: 'admin',
      authUserId: 'admin',
      previewPartnerId: 'partner-northwind',
    });
    expect(northwind.mode).toBe('admin_preview');
    expect(northwind.partner?.id).toBe('partner-northwind');
    expect(northwind.performance.attributedCheckouts).toBeNull();
  });
});

describe('workspace actions', () => {
  beforeEach(() => resetCommercialWorkspace());

  test('price versions append and activation, payout, and mail are refused', () => {
    const before = getCommercialState().offers[0].prices.map((price) => ({ ...price }));
    const added = applyCommercialAction({
      type: 'add_price_version',
      offerId: 'offer-nutrition-os',
      name: 'Annual prepaid revised',
      interval: 'annual',
      amountCents: 8999,
      trialDays: 14,
      actor: 'admin',
    });
    expect(added.ok).toBe(true);
    const prices = getCommercialState().offers[0].prices;
    expect(prices.find((price) => price.id === 'price-nos-annual-v1')).toMatchObject(before[0]);
    expect(prices.filter((price) => price.interval === 'annual')).toHaveLength(2);
    expect(applyCommercialAction({ type: 'activate_live_price', offerId: 'offer-nutrition-os' })).toMatchObject({
      ok: false,
      code: 'PRICE_ACTIVATION_BLOCKED',
    });
    expect(applyCommercialAction({ type: 'execute_payout', partnerId: 'partner-northwind' })).toMatchObject({
      ok: false,
      code: 'PAYOUT_EXECUTION_BLOCKED',
    });
    expect(applyCommercialAction({ type: 'send_partner_message', partnerId: 'partner-northwind', template: 'hello' })).toMatchObject({
      ok: false,
      code: 'AUTOMATION_SEND_BLOCKED',
    });
    expect(listOffers('2026-12-06T18:00:00.000Z')[0].live).toBe('not_live');
  });

  test('care compensation cannot be priced and sign-off is auditable', () => {
    applyCommercialAction({
      type: 'create_offer',
      name: 'Care consult',
      category: 'Integrative Care',
      actor: 'admin',
    });
    const care = getCommercialState().offers.find((offer) => offer.name === 'Care consult');
    expect(care).toBeTruthy();
    expect(
      applyCommercialAction({
        type: 'add_price_version',
        offerId: care!.id,
        name: 'Care',
        interval: 'quarterly',
        amountCents: 7900,
        trialDays: 0,
        actor: 'admin',
      }).ok,
    ).toBe(false);
    const version = getCommercialState().agreements[0];
    const hash = agreementSha256(version.body);
    const signed = applyCommercialAction({
      type: 'record_signoff',
      agreementVersionId: version.id,
      actorId: 'person-admin',
      documentSha256: hash,
    });
    expect(signed).toMatchObject({ ok: true, code: 'applied' });
    expect(
      applyCommercialAction({
        type: 'record_signoff',
        agreementVersionId: version.id,
        actorId: 'person-admin',
        documentSha256: hash,
      }),
    ).toMatchObject({ ok: true, code: 'duplicate_signoff' });
    expect(getCommercialState().signoffs).toHaveLength(1);
    expect(getCommercialState().automations.every((item) => item.status === 'not_sent')).toBe(true);
  });

  test('the operating view does not invent cash or owed commission', () => {
    const view = buildOperationalView({}, '2026-12-06T18:00:00.000Z');
    expect(view.productionWrite).toBe(false);
    expect(view.reconciliation.collectedCashCents).toBeNull();
    expect(view.overview.find((item) => item.label === 'Commission owed')?.meaning).toBe('blank');
    expect(view.costs.every((cost) => cost.amountCents === null)).toBe(true);
    expect(JSON.stringify(view)).not.toMatch(/answer|@example|24\.99|199\.99/);
  });
});

describe('local file persistence', () => {
  let directory = '';
  const previous = process.env.COMMERCIAL_WORKSPACE_FILE;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'commercial-workspace-'));
    process.env.COMMERCIAL_WORKSPACE_FILE = path.join(directory, 'workspace.json');
    resetCommercialWorkspace();
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.COMMERCIAL_WORKSPACE_FILE;
    else process.env.COMMERCIAL_WORKSPACE_FILE = previous;
    resetCommercialWorkspace();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  test('a workspace write survives a reload and a new process', () => {
    const file = process.env.COMMERCIAL_WORKSPACE_FILE!;
    const saved = applyCommercialAction(
      { type: 'create_offer', name: 'Restart check', category: 'Nutrition OS', actor: 'admin' },
      '2026-12-06T20:00:00.000Z',
    );
    expect(saved).toMatchObject({
      ok: true,
      code: 'applied',
      message: 'Saved on this machine. A restart keeps this workspace. No hosted database was written.',
    });
    expect(commercialPersistence()).toMatchObject({ medium: 'local_file', durable: true, blocked: null });
    reloadCommercialWorkspace();
    expect(getCommercialState().offers.some((offer) => offer.name === 'Restart check')).toBe(true);
    expect(getCommercialState().offers.every((offer) => offer.liveActivationAuthorized === false)).toBe(true);
    expect(getCommercialState().offers.every((offer) => offer.prices.every((price) => price.stripePriceId === null))).toBe(true);

    const child = spawnSync(
      path.join(process.cwd(), 'node_modules', '.bin', 'tsx'),
      [
        '-e',
        `import { getCommercialState } from './lib/commercial/workspace';
const names = getCommercialState().offers.map((offer) => offer.name);
if (!names.includes('Restart check')) process.exit(1);
const prices = getCommercialState().offers.flatMap((offer) => offer.prices);
if (prices.some((price) => price.stripePriceId !== null)) process.exit(2);`,
      ],
      {
        cwd: process.cwd(),
        env: { ...process.env, COMMERCIAL_WORKSPACE_FILE: file },
        encoding: 'utf8',
      },
    );
    expect(child.status).toBe(0);

    const savedFile = JSON.parse(fs.readFileSync(file, 'utf8')) as {
      state: { offers: Array<{ name: string }> };
    };
    const renamed = savedFile.state.offers.find((offer) => offer.name === 'Restart check');
    if (!renamed) throw new Error('missing restart offer');
    renamed.name = 'Seen from disk';
    fs.writeFileSync(file, JSON.stringify(savedFile));
    expect(getCommercialState().offers.some((offer) => offer.name === 'Seen from disk')).toBe(true);
  });

  test('an unreadable file is left unchanged and blocks the write', () => {
    const file = process.env.COMMERCIAL_WORKSPACE_FILE!;
    fs.writeFileSync(file, '{"stripePriceId":"price_live"}\n');
    reloadCommercialWorkspace();
    const blocked = applyCommercialAction({
      type: 'create_offer',
      name: 'Should not save',
      category: 'Nutrition OS',
      actor: 'admin',
    });
    expect(blocked).toMatchObject({ ok: false, code: 'LOCAL_FILE_UNREADABLE' });
    expect(fs.readFileSync(file, 'utf8')).toBe('{"stripePriceId":"price_live"}\n');
    expect(getCommercialState().offers.some((offer) => offer.name === 'Should not save')).toBe(false);
  });

  test('refused price activation does not create a workspace file change', () => {
    const file = process.env.COMMERCIAL_WORKSPACE_FILE!;
    const before = fs.readFileSync(file, 'utf8');
    const refused = applyCommercialAction({ type: 'activate_live_price', offerId: 'offer-nutrition-os' });
    expect(refused).toMatchObject({ ok: false, code: 'PRICE_ACTIVATION_BLOCKED' });
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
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

describe('draft SQL', () => {
  const root = path.join(process.cwd(), 'scripts/sql/commercial');
  const draft = fs.readFileSync(path.join(root, '001_draft_commercial_management.sql'), 'utf8');
  const fixture = fs.readFileSync(path.join(root, '002_synthetic_fixtures.sql'), 'utf8');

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
  });
});
