import { createHash } from 'crypto';

import {
  isCommercialActor,
  type CommercialAction,
  type CommercialActor,
} from '@/lib/commercial/actionSchema';
import { deriveLive } from '@/lib/commercial/liveStatus';
import { commissionVisibility } from '@/lib/commercial/reconciliation';
import { visiblePartnerIds, type PartnerViewer } from '@/lib/commercial/permissions';
import { createEmptyOperationalState, createFixtureState } from '@/lib/commercial/fixtures';
import { commercialStore } from '@/lib/commercial/store';
import { isOperationalCommercialEnvironment } from '@/lib/commercial/store/operationalTarget';
import { resetSyntheticStore } from '@/lib/commercial/store/syntheticStore';
import type {
  AgreementVersion,
  CommercialCategory,
  CommercialOffer,
  CommercialState,
  KpiTarget,
  OfferView,
  PartnerDeskSlice,
  PriceVersion,
} from '@/lib/commercial/types';

/**
 * Commercial workspace.
 * Reads and writes go through a server-side store: disposable local Postgres when configured,
 * otherwise an in-process synthetic store. Neither path reads or writes a .local JSON file.
 * This module does not import Supabase, Stripe, or mail, and it does not write a hosted database.
 */

let state: CommercialState = isOperationalCommercialEnvironment()
  ? createEmptyOperationalState()
  : createFixtureState();
let persistenceBlockedReason: string | null = null;

async function loadCommercialState(): Promise<{ ok: true; state: CommercialState } | { ok: false; message: string }> {
  try {
    const loaded = await commercialStore().load();
    state = loaded;
    persistenceBlockedReason = null;
    return { ok: true, state: loaded };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'The commercial store could not be read. It was not overwritten.';
    persistenceBlockedReason = message;
    if (isOperationalCommercialEnvironment()) state = createEmptyOperationalState();
    return { ok: false, message };
  }
}

async function refreshFromStore(): Promise<void> {
  await loadCommercialState();
}

export async function resetCommercialWorkspace(): Promise<void> {
  if (isOperationalCommercialEnvironment()) {
    throw new Error('Reset is refused in an operational environment. Stored commercial rows were not changed.');
  }
  resetSyntheticStore();
  state = createFixtureState();
  persistenceBlockedReason = null;
}

/** Re-read the server store. This is the same load a new process performs. */
export async function reloadCommercialWorkspace(): Promise<void> {
  await refreshFromStore();
}

export async function commercialPersistence(): Promise<{
  kind: 'synthetic' | 'local_postgres' | 'fine_diet';
  durable: boolean;
  localFile: false;
  hostedDatabaseWrite: false;
  blocked: string | null;
}> {
  await refreshFromStore();
  const store = commercialStore();
  return {
    kind: store.kind,
    durable: store.kind !== 'synthetic' && !persistenceBlockedReason,
    localFile: false,
    hostedDatabaseWrite: false,
    blocked: persistenceBlockedReason,
  };
}

export async function getCommercialState(): Promise<CommercialState> {
  await refreshFromStore();
  return structuredClone(state);
}

export async function listOffers(nowIso: string): Promise<OfferView[]> {
  await refreshFromStore();
  return state.offers
    .map((offer) => decorateOffer(offer, nowIso))
    .sort((a, b) => {
      if (a.live !== b.live) return a.live === 'live' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
}

export function decorateOffer(offer: CommercialOffer, nowIso: string): OfferView {
  const sellable = offer.prices.filter((price) => price.classification === 'standard');
  const derivations = (sellable.length > 0 ? sellable : offer.prices).map((price) =>
    deriveLive({
      acceptance: offer.acceptance,
      deployment: offer.deployment,
      channelAvailable: offer.channelAvailable,
      waitlistOnly: offer.waitlistOnly,
      stripePriceId: price.stripePriceId,
      liveActivationAuthorized: offer.liveActivationAuthorized,
      effectiveFrom: price.effectiveFrom,
      effectiveTo: price.effectiveTo,
      held: price.classification === 'held',
      nowIso,
    }),
  );
  const live = derivations.some((item) => item.state === 'live') ? 'live' : 'not_live';
  const reasons = derivations[0]?.reasons ?? ['No price version exists.'];
  return { ...offer, live, liveReasons: live === 'live' ? [] : reasons };
}

export type { CommercialAction, CommercialActor };

export type ActionResult =
  | { ok: true; code: 'applied' | 'duplicate_signoff'; message?: string }
  | { ok: false; code: string; message: string };

function priceShape(interval: PriceVersion['interval']): {
  termMonths: number;
  billingShape: PriceVersion['billingShape'];
} {
  if (interval === 'annual') return { termMonths: 12, billingShape: 'recurring' };
  if (interval === 'quarterly') return { termMonths: 3, billingShape: 'recurring' };
  if (interval === 'one_time') return { termMonths: 0, billingShape: 'one_time' };
  if (interval === 'package') return { termMonths: 0, billingShape: 'package' };
  return { termMonths: 1, billingShape: 'recurring' };
}

function saved(code: 'applied' | 'duplicate_signoff'): ActionResult {
  const kind = commercialStore().kind;
  const where =
    kind === 'fine_diet'
      ? 'Saved on the existing Fine Diet database.'
      : kind === 'local_postgres'
        ? 'Saved on the disposable local database.'
        : 'Saved in the synthetic server store.';
  return {
    ok: true,
    code,
    message: `${where} No .local JSON file was written. No hosted database was written.`,
  };
}

const CATEGORIES: CommercialCategory[] = [
  'Nutrition OS',
  'Integrative Care',
  'Innovative Care',
  'Media & Sponsorships',
  'Affiliate, Commerce & Partnerships',
];

export async function applyCommercialAction(
  action: CommercialAction,
  nowIso = new Date().toISOString(),
  actor?: CommercialActor,
): Promise<ActionResult> {
  if (action.type === 'activate_live_price') {
    return {
      ok: false,
      code: 'PRICE_ACTIVATION_BLOCKED',
      message: 'Live price activation is not authorized. No Stripe price was created.',
    };
  }
  if (action.type === 'send_partner_message') {
    return {
      ok: false,
      code: 'AUTOMATION_SEND_BLOCKED',
      message: 'Partner messages stay unsent in this milestone.',
    };
  }
  if (action.type === 'execute_payout') {
    return {
      ok: false,
      code: 'PAYOUT_EXECUTION_BLOCKED',
      message: 'Affiliate Payout owns payout execution. This workspace cannot move money.',
    };
  }
  if (!isCommercialActor(actor)) {
    return {
      ok: false,
      code: 'AUDIT_ACTOR_REQUIRED',
      message: 'The audit identity comes from the signed-in session. Nothing was written.',
    };
  }
  const sessionActor = actor;

  try {
    return await commercialStore().update((draft) => {
      state = draft;
      return reduceCommercialAction(action, nowIso, sessionActor);
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'The commercial store could not be written. The change was not kept.';
    if (message.includes('could not be read')) {
      persistenceBlockedReason = message;
      return { ok: false, code: 'STORE_UNREADABLE', message };
    }
    return { ok: false, code: 'STORE_NOT_WRITTEN', message };
  }
}

function reduceCommercialAction(
  action: CommercialAction,
  nowIso: string,
  actor: CommercialActor,
): ActionResult {
  if (action.type === 'create_offer') {
    const name = action.name.trim();
    if (!name) return { ok: false, code: 'NAME_REQUIRED', message: 'An offer needs a name.' };
    if (!CATEGORIES.includes(action.category)) {
      return { ok: false, code: 'CATEGORY_UNKNOWN', message: 'Choose a known commercial category.' };
    }
    const offerKey = action.cmsOfferKey ? action.cmsOfferKey.trim() : slug(name);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(offerKey)) {
      return {
        ok: false,
        code: 'OFFER_KEY_INVALID',
        message: 'The CMS offer key must be lowercase letters, numbers, and hyphens. Nothing was written.',
      };
    }
    if (state.offers.some((offer) => offer.offerKey === offerKey)) {
      return {
        ok: false,
        code: 'DUPLICATE_OFFER_KEY',
        message: 'That offer key is already stored. Nothing was written.',
      };
    }
    const id = `offer-${offerKey}-${state.offers.length + 1}`;
    state.offers.push({
      id,
      offerKey,
      name,
      category: action.category,
      acceptance: 'draft',
      deployment: 'not_deployed',
      channelAvailable: false,
      waitlistOnly: false,
      liveActivationAuthorized: false,
      createdAt: nowIso,
      prices: [],
      targets: [],
    });
    audit(nowIso, actor.id, 'create_offer', id);
    return saved('applied');
  }

  if (action.type === 'add_price_version') {
    const offer = findOffer(action.offerId);
    if (!offer) return { ok: false, code: 'OFFER_NOT_FOUND', message: 'Offer was not found.' };
    if (!Number.isInteger(action.amountCents) || action.amountCents < 0) {
      return { ok: false, code: 'AMOUNT_INVALID', message: 'Amount must be zero or more cents.' };
    }
    if (action.interval === 'monthly_held') {
      return {
        ok: false,
        code: 'MONTHLY_HELD',
        message: 'Standalone monthly stays held. It is not a new launch price.',
      };
    }
    const shape = priceShape(action.interval);
    const packageKeys = action.packageKeys ?? [];
    if (action.interval === 'package' && packageKeys.length === 0) {
      return {
        ok: false,
        code: 'PACKAGE_KEYS_REQUIRED',
        message: 'A package names existing CMS entitlement or offer keys. It does not copy the catalog.',
      };
    }
    if (action.interval !== 'package' && packageKeys.length > 0) {
      return {
        ok: false,
        code: 'PACKAGE_KEYS_UNEXPECTED',
        message: 'Only a package price carries component keys. Nothing was written.',
      };
    }
    const siblingVersions = offer.prices.filter((price) => price.interval === action.interval);
    const nextVersion = siblingVersions.reduce((max, price) => Math.max(max, price.version), 0) + 1;
    const price: PriceVersion = {
      id: `${offer.id}-${action.interval}-v${nextVersion}`,
      offerId: offer.id,
      version: nextVersion,
      name: action.name.trim() || action.interval,
      interval: action.interval,
      billingShape: shape.billingShape,
      packageKeys,
      termMonths: shape.termMonths,
      amountCents: action.amountCents,
      trialDays: action.trialDays,
      currency: 'usd',
      classification: 'standard',
      includesBaseline: true,
      baselineDuringTrial: false,
      stripePriceId: null,
      effectiveFrom: null,
      effectiveTo: null,
      createdAt: nowIso,
    };
    offer.prices.push(price);
    audit(nowIso, actor.id, 'add_price_version', price.id);
    return saved('applied');
  }

  if (action.type === 'set_acceptance') {
    const offer = findOffer(action.offerId);
    if (!offer) return { ok: false, code: 'OFFER_NOT_FOUND', message: 'Offer was not found.' };
    offer.acceptance = action.acceptance;
    audit(nowIso, actor.id, 'set_acceptance', `${offer.id}:${action.acceptance}`);
    return saved('applied');
  }

  if (action.type === 'record_deployment') {
    const offer = findOffer(action.offerId);
    if (!offer) return { ok: false, code: 'OFFER_NOT_FOUND', message: 'Offer was not found.' };
    offer.deployment = action.deployment;
    offer.channelAvailable = action.channelAvailable;
    offer.waitlistOnly = action.waitlistOnly;
    offer.liveActivationAuthorized = false;
    audit(nowIso, actor.id, 'record_deployment', `${offer.id}:${action.deployment}:${action.note}`);
    return saved('applied');
  }

  if (action.type === 'set_kpi_targets') {
    const offer = findOffer(action.offerId);
    if (!offer) return { ok: false, code: 'OFFER_NOT_FOUND', message: 'Offer was not found.' };
    const nextVersion = offer.targets.reduce((max, target) => Math.max(max, target.version), 0) + 1;
    const additions: KpiTarget[] = [];
    for (let index = 0; index < action.targets.length; index += 1) {
      const target = action.targets[index];
      if (offer.targets.some((item) => item.id === target.id) || additions.some((item) => item.id === target.id)) {
        return {
          ok: false,
          code: 'DUPLICATE_KPI_ID',
          message: 'A KPI version needs a new id. The previous version stays.',
        };
      }
      if (target.comparator === 'at_least' && target.low == null) {
        return { ok: false, code: 'KPI_BOUND_REQUIRED', message: 'An at-least target needs a lower bound. Nothing was written.' };
      }
      if (target.comparator === 'below' && target.high == null) {
        return { ok: false, code: 'KPI_BOUND_REQUIRED', message: 'A below target needs an upper bound. Nothing was written.' };
      }
      if (target.comparator === 'between' && (target.low == null || target.high == null || target.low > target.high)) {
        return { ok: false, code: 'KPI_BOUND_REQUIRED', message: 'A between target needs a lower and an upper bound, with the lower bound first. Nothing was written.' };
      }
      additions.push({
        id: target.id,
        version: nextVersion,
        label: target.label,
        comparator: target.comparator,
        low: target.low,
        high: target.high,
        unit: target.unit,
        actual: null,
        actualSource: target.metric ?? null,
      });
    }
    for (let index = 0; index < additions.length; index += 1) offer.targets.push(additions[index]);
    audit(nowIso, actor.id, 'set_kpi_targets', `${offer.id}:v${nextVersion}`);
    return saved('applied');
  }

  if (action.type === 'set_onboarding') {
    const partner = state.partners.find((item) => item.id === action.partnerId);
    if (!partner) return { ok: false, code: 'PARTNER_NOT_FOUND', message: 'Partner was not found.' };
    partner.onboarding = action.onboarding;
    audit(nowIso, actor.id, 'set_onboarding', `${partner.id}:${action.onboarding}`);
    return saved('applied');
  }

  if (action.type === 'add_agreement_version') {
    const partner = state.partners.find((item) => item.id === action.partnerId);
    if (!partner) return { ok: false, code: 'PARTNER_NOT_FOUND', message: 'Partner was not found.' };
    const existing = state.agreements.filter((item) => item.partnerId === partner.id);
    for (const prior of existing) {
      if (prior.status !== 'superseded') prior.status = 'superseded';
    }
    const version = existing.reduce((max, item) => Math.max(max, item.version), 0) + 1;
    const record: AgreementVersion = {
      id: `${partner.id}-agr-v${version}`,
      partnerId: partner.id,
      title: action.title.trim() || 'Untitled agreement',
      version,
      status: 'draft',
      effectiveFrom: null,
      effectiveTo: null,
      body: action.body.trim(),
      createdAt: nowIso,
    };
    state.agreements.push(record);
    audit(nowIso, actor.id, 'add_agreement_version', record.id);
    return saved('applied');
  }

  if (action.type === 'record_signoff') {
    const version = state.agreements.find((item) => item.id === action.agreementVersionId);
    if (!version) return { ok: false, code: 'AGREEMENT_NOT_FOUND', message: 'Agreement version was not found.' };
    if (version.status === 'superseded') {
      return { ok: false, code: 'SUPERSEDED', message: 'A superseded version cannot be signed. Record the current version.' };
    }
    const hash = action.documentSha256.trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(hash)) {
      return { ok: false, code: 'HASH_REQUIRED', message: 'Sign-off requires the SHA-256 of the version text.' };
    }
    const expected = sha256(version.body);
    if (hash !== expected) {
      return { ok: false, code: 'HASH_MISMATCH', message: 'The signature hash does not match this version text.' };
    }
    const duplicate = state.signoffs.find(
      (item) =>
        item.agreementVersionId === version.id &&
        item.actorId === actor.id &&
        item.documentSha256 === hash,
    );
    if (duplicate) return saved('duplicate_signoff');
    state.signoffs.push({
      id: `sign-${state.signoffs.length + 1}`,
      agreementVersionId: version.id,
      actorId: actor.id,
      signedAt: nowIso,
      documentSha256: hash,
      method: 'recorded_acknowledgement',
      note: 'Recorded in the commercial workspace. No e-sign vendor was called and no message was sent.',
    });
    version.status = 'signed';
    audit(nowIso, actor.id, 'record_signoff', version.id);
    return saved('applied');
  }

  if (action.type === 'record_governed_cost') {
    const note = action.note.trim();
    if (!note) {
      return { ok: false, code: 'COST_NOTE_REQUIRED', message: 'A governed cost needs a note. Nothing was written.' };
    }
    if (!Number.isInteger(action.amountCents) || action.amountCents < 0) {
      return { ok: false, code: 'AMOUNT_INVALID', message: 'A governed cost must be zero or more cents.' };
    }
    state.costs.push({
      id: `cost-${action.kind}-${state.costs.length + 1}`,
      kind: action.kind,
      amountCents: action.amountCents,
      source: 'governed_input',
      note,
      enteredBy: actor.id,
      effectiveOn: action.effectiveOn ?? null,
    });
    audit(nowIso, actor.id, 'record_governed_cost', `${action.kind}:${action.amountCents}`);
    return saved('applied');
  }

  if (action.type === 'recruit_partner') {
    const name = action.displayName.trim();
    if (!name) return { ok: false, code: 'NAME_REQUIRED', message: 'A partner needs a name. Nothing was written.' };
    const key = slug(name);
    if (state.partners.some((partner) => partner.displayName.toLowerCase() === name.toLowerCase())) {
      return { ok: false, code: 'DUPLICATE_PARTNER', message: 'That partner is already stored. Nothing was written.' };
    }
    const id = `partner-${key}-${state.partners.length + 1}`;
    state.partners.push({
      id,
      displayName: name,
      kind: action.kind,
      partnership: action.partnership,
      onboarding: 'invited',
      assignedOfferKey: null,
      authUserId: null,
      ledger: null,
    });
    audit(nowIso, actor.id, 'recruit_partner', id);
    return saved('applied');
  }

  if (action.type === 'assign_partner') {
    const partner = state.partners.find((item) => item.id === action.partnerId);
    if (!partner) return { ok: false, code: 'PARTNER_NOT_FOUND', message: 'Partner was not found.' };
    const offer = state.offers.find((item) => item.offerKey === action.offerKey);
    if (!offer) return { ok: false, code: 'OFFER_NOT_FOUND', message: 'Offer was not found. Nothing was assigned.' };
    partner.assignedOfferKey = offer.offerKey;
    audit(nowIso, actor.id, 'assign_partner', `${partner.id}:${offer.offerKey}`);
    return saved('applied');
  }

  if (action.type === 'record_checkout_fact') {
    const offer = state.offers.find((item) => item.offerKey === action.offerKey);
    if (!offer) return { ok: false, code: 'OFFER_NOT_FOUND', message: 'Offer was not found. No checkout fact was written.' };
    if (Number.isNaN(Date.parse(action.occurredAt))) {
      return { ok: false, code: 'PERIOD_INVALID', message: 'The checkout time is not a timestamp. Nothing was written.' };
    }
    const id = `checkout-${action.sessionId}-${action.eventType}`;
    if (state.checkouts.some((row) => row.id === id)) {
      return { ok: true, code: 'duplicate_signoff', message: 'That synthetic checkout fact is already stored. Nothing was written.' };
    }
    state.checkouts.push({
      id,
      sessionId: action.sessionId,
      eventType: action.eventType,
      occurredAt: action.occurredAt,
      offerKey: offer.offerKey,
      priceOptionKey: null,
      acquisitionSource: action.acquisitionSource,
      accessChannel: action.accessChannel,
      placement: action.placement,
      journey: action.journey,
    });
    audit(nowIso, actor.id, 'record_checkout_fact', id);
    return saved('applied');
  }

  if (action.type === 'record_amount_fact') {
    if (Number.isNaN(Date.parse(action.occurredAt))) {
      return { ok: false, code: 'PERIOD_INVALID', message: 'The amount time is not a timestamp. Nothing was written.' };
    }
    const id = `amount-${action.stripeObjectId}`;
    if (state.amounts.some((row) => row.id === id)) {
      return { ok: true, code: 'duplicate_signoff', message: 'That synthetic amount fact is already stored. Nothing was written.' };
    }
    state.amounts.push({
      id,
      stripeObjectId: action.stripeObjectId,
      checkoutSessionId: action.checkoutSessionId,
      kind: action.kind,
      amountCents: action.amountCents,
      currency: 'usd',
      occurredAt: action.occurredAt,
      source: 'stripe_amount_ledger',
    });
    audit(nowIso, actor.id, 'record_amount_fact', id);
    return saved('applied');
  }

  if (action.type === 'record_renewal_fact') {
    const offer = state.offers.find((item) => item.offerKey === action.offerKey);
    if (!offer) return { ok: false, code: 'OFFER_NOT_FOUND', message: 'Offer was not found. No renewal fact was written.' };
    if (Number.isNaN(Date.parse(action.termStartedAt))) {
      return { ok: false, code: 'PERIOD_INVALID', message: 'The renewal term start is not a timestamp. Nothing was written.' };
    }
    const id = `renewal-${offer.offerKey}-${state.renewals.length + 1}`;
    state.renewals.push({
      id,
      offerKey: offer.offerKey,
      termStartedAt: action.termStartedAt,
      renewed: action.renewed,
      source: 'stored_renewal_fact',
    });
    audit(nowIso, actor.id, 'record_renewal_fact', id);
    return saved('applied');
  }

  if (action.type === 'record_page_view') {
    if (Number.isNaN(Date.parse(action.occurredAt))) {
      return { ok: false, code: 'PERIOD_INVALID', message: 'The page-view time is not a timestamp. Nothing was written.' };
    }
    const id = `view-${state.pageViews.length + 1}-${slug(action.route)}`;
    state.pageViews.push({
      id,
      route: action.route,
      occurredAt: action.occurredAt,
      acquisitionSource: action.acquisitionSource,
      accessChannel: action.accessChannel,
    });
    audit(nowIso, actor.id, 'record_page_view', id);
    return saved('applied');
  }

  if (action.type === 'record_landing') {
    const offer = state.offers.find((item) => item.offerKey === action.offerKey);
    if (!offer) return { ok: false, code: 'OFFER_NOT_FOUND', message: 'Offer was not found. No landing was written.' };
    if (state.landings.some((page) => page.route === action.route)) {
      return { ok: false, code: 'DUPLICATE_LANDING', message: 'That route is already stored. Nothing was written.' };
    }
    state.landings.push({
      id: `landing-${slug(action.route)}`,
      route: action.route,
      version: 'synthetic-staging',
      classification: action.classification,
      publication: 'draft',
      offerKey: offer.offerKey,
      primaryCta: 'Internal staging proof',
      objective: action.objective,
      waitlistOnly: false,
    });
    audit(nowIso, actor.id, 'record_landing', action.route);
    return saved('applied');
  }

  if (action.type === 'record_assessment_observation') {
    if (Number.isNaN(Date.parse(action.occurredAt))) {
      return { ok: false, code: 'PERIOD_INVALID', message: 'The assessment time is not a timestamp. Nothing was written.' };
    }
    const id = `assessment-${state.assessments.length + 1}`;
    state.assessments.push({
      id,
      occurredAt: action.occurredAt,
      status: action.status,
      questionIndex: action.questionIndex,
      version: 'synthetic-staging',
    });
    audit(nowIso, actor.id, 'record_assessment_observation', id);
    return saved('applied');
  }

  if (action.type === 'add_resource') {
    const partner = state.partners.find((item) => item.id === action.partnerId);
    if (!partner) return { ok: false, code: 'PARTNER_NOT_FOUND', message: 'Partner was not found.' };
    state.resources.push({
      id: `res-${state.resources.length + 1}`,
      partnerId: partner.id,
      title: action.title.trim() || 'Untitled resource',
      kind: 'guide',
    });
    audit(nowIso, actor.id, 'add_resource', partner.id);
    return saved('applied');
  }

  return { ok: false, code: 'UNKNOWN_ACTION', message: 'That action is not part of this workspace.' };
}

export function agreementSha256(body: string): string {
  return sha256(body);
}

function closedDesk(
  closed: 'unsuccessful' | 'ambiguous' | 'unauthorized',
  reason: string,
): PartnerDeskSlice {
  return {
    mode: 'unavailable',
    closed,
    closedReason: reason,
    partner: null,
    agreements: [],
    signoffs: [],
    resources: [],
    performance: { attributedCheckouts: null, clicks: null, reason },
    payments: commissionVisibility(null),
    paymentHistory: [],
    paymentHistoryReason: reason,
    automations: [],
  };
}

export function partnerDeskHttpStatus(desk: PartnerDeskSlice): 200 | 403 | 409 | 503 {
  if (desk.closed === 'unauthorized') return 403;
  if (desk.closed === 'ambiguous') return 409;
  if (desk.closed === 'unsuccessful') return 503;
  return 200;
}

function viewerMayReadPartnerDesk(viewer: PartnerViewer): boolean {
  if (viewer.role === 'admin' && viewer.previewPartnerId) return true;
  return viewer.role === 'user' && Boolean(viewer.authUserId);
}

export async function partnerDesk(viewer: PartnerViewer): Promise<PartnerDeskSlice> {
  if (!viewerMayReadPartnerDesk(viewer)) {
    return closedDesk(
      'unauthorized',
      'This sign-in cannot read a partner desk. No partner records were returned.',
    );
  }
  const loaded = await loadCommercialState();
  if (!loaded.ok) {
    return closedDesk(
      'unsuccessful',
      'The partner desk could not be read. No partner records were returned.',
    );
  }
  const current = loaded.state;
  const visible = visiblePartnerIds(current.partners, viewer);
  if (visible.mode === 'unauthorized') {
    return closedDesk(
      'unauthorized',
      'This sign-in cannot read a partner desk. No partner records were returned.',
    );
  }
  if (visible.mode === 'ambiguous') {
    return closedDesk(
      'ambiguous',
      'More than one partner matches this sign-in. No partner records were returned.',
    );
  }
  const partner = current.partners.find((item) => visible.ids.includes(item.id)) ?? null;
  if (!partner) {
    return {
      mode: visible.mode === 'admin_preview' ? 'admin_preview' : 'none',
      closed: null,
      closedReason: null,
      partner: null,
      agreements: [],
      signoffs: [],
      resources: [],
      performance: {
        attributedCheckouts: null,
        clicks: null,
        reason: 'No partner profile is linked, so there is no performance to show.',
      },
      payments: commissionVisibility(null),
      paymentHistory: [],
      paymentHistoryReason: 'Affiliate Payout owns payment history. This account has no partner row, so no ledger lines are shown.',
      automations: [],
    };
  }
  const agreements = current.agreements.filter((item) => item.partnerId === partner.id);
  const agreementIds = new Set(agreements.map((item) => item.id));
  return {
    mode: visible.mode === 'admin_preview' ? 'admin_preview' : 'self',
    closed: null,
    closedReason: null,
    partner,
    agreements,
    signoffs: current.signoffs.filter((item) => agreementIds.has(item.agreementVersionId)),
    resources: current.resources.filter((item) => item.partnerId === partner.id),
    performance: {
      attributedCheckouts: null,
      clicks: null,
      reason:
        'Checkout events store an acquisition source, not a partner id. Attributed conversions and clicks stay blank rather than borrowing another partner’s or the company’s totals.',
    },
    payments: commissionVisibility(partner.ledger),
    paymentHistory: [],
    paymentHistoryReason:
      'Affiliate Payout owns the ledger. This desk has no payout lines to list. Owed and paid stay blank until that ledger supplies a contract.',
    automations: current.automations.filter((item) => item.delivery === 'disabled_this_milestone'),
  };
}

function findOffer(id: string): CommercialOffer | undefined {
  return state.offers.find((offer) => offer.id === id);
}

function audit(at: string, actor: string, action: string, detail: string): void {
  const used = new Set(state.audit.map((event) => event.id));
  let n = state.audit.length + 1;
  let id = `audit-${n}`;
  while (used.has(id)) {
    n += 1;
    id = `audit-${n}`;
  }
  state.audit.push({ id, at, actor, action, detail });
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'offer';
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
