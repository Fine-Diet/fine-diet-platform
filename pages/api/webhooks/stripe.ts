/**
 * Stripe webhook: signed events route work; current provider objects determine
 * access. The atomic path commits business writes and the receipt together.
 * Legacy sandbox behavior remains for staged migration, never for live mode.
 */
import { randomUUID } from 'node:crypto';
import type { NextApiRequest, NextApiResponse } from 'next';
import { buffer } from 'micro';
import Stripe from 'stripe';
import { stripe } from '@/lib/stripe/stripeServer';
import { getStripeAccountContext } from '@/lib/stripe/stripeAccountContext';
import { createSupabaseAdmin } from '@/lib/supabaseServerClient';
import { handleStripeCheckoutCompleted as ensureProgramAssignmentFromStripe } from '@/lib/plans/programAssignmentAutomationServerService';
import { resolveEffectiveOfferEntitlementMappings } from '@/lib/access/offerEntitlementMappings';
import { claimStripeEvent, completeStripeEvent, releaseStripeEvent, type StripeEventClaim } from '@/lib/stripe/stripeWebhookEventStore';
import { atomicFulfillmentEnabled, commitStripeFulfillment, type FulfillmentInstance, type FulfillmentReceipt } from '@/lib/stripe/stripeAtomicFulfillment';
import { checkoutPaymentReady, readFineDietAttribution, stripeReferenceId, subscriptionAccessState, type PurchaseAccessState } from '@/lib/stripe/stripeLifecyclePolicy';
import {
  confirmedInvoiceTrial, insertVerifiedChargeFact, internalLedgerRef, invoiceCheckoutSession, planSubscriptionInvoiceCharge,
  resolveSubscriptionInvoicePayment,
  provenCheckoutCharge, verifiedChargeFact, verifiedChargeLedgerEnabled, VerifiedChargeConflict,
  type InvoicePaymentProof,
} from '@/lib/stripe/verifiedChargeLedger';
import { resolveRenewalAccess, type RenewalAccessDecision } from '@/lib/stripe/stripeRenewalCoverage';
import { fetchWithSignal, startWebhookAttemptBudget, stripeWebhookRequestOptions, WEBHOOK_RELEASE_BUDGET_MS, WebhookAttemptBudgetExceeded } from '@/lib/stripe/stripeWebhookBudget';
import { writeCheckoutEvent } from '@/lib/commercial/sourceEventWrite';

type WebhookDb = ReturnType<typeof createSupabaseAdmin>;

export const config = { api: { bodyParser: false }, maxDuration: 15 };
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
interface PurchaseInstance extends FulfillmentInstance {
  status: string;
  stripe_checkout_session_id: string | null;
  stripe_subscription_id: string | null;
  stripe_payment_intent_id: string | null;
}
interface Attempt {
  receipt: FulfillmentReceipt;
  context: ReturnType<typeof getStripeAccountContext>;
  atomic: boolean;
  db: WebhookDb;
}
const INSTANCE_FIELDS = 'id, person_id, offer_key, status, stripe_customer_id, stripe_checkout_session_id, stripe_subscription_id, stripe_payment_intent_id, price_option_key';
async function findInstance(column: 'stripe_checkout_session_id' | 'stripe_subscription_id' | 'stripe_payment_intent_id', value: string, atomic: boolean, db: WebhookDb): Promise<PurchaseInstance | null> {
  const fields = atomic ? `${INSTANCE_FIELDS}, fulfillment_revision` : INSTANCE_FIELDS;
  const { data, error } = await db.from('stripe_offer_instances').select(fields).eq(column, value).maybeSingle();
  if (error) throw error;
  return data as PurchaseInstance | null;
}
function assertObjectMode(object: { livemode: boolean }): void {
  if (object.livemode !== getStripeAccountContext().livemode) throw new Error('Retrieved Stripe object mode mismatch');
}
function assertAttribution(instance: PurchaseInstance, metadata: Stripe.Metadata | null | undefined): void {
  const attribution = readFineDietAttribution(metadata);
  if (attribution && (attribution.personId !== instance.person_id || attribution.offerKey !== instance.offer_key)) {
    throw new Error('Stripe attribution conflicts with the durable purchase');
  }
}
function assertCustomer(instance: PurchaseInstance, customer: unknown): void {
  if (!instance.stripe_customer_id || stripeReferenceId(customer) !== instance.stripe_customer_id) throw new Error('Stripe customer conflicts with the durable purchase');
}

/** Legacy sandbox path only; atomic fulfillment performs these writes in SQL. */
async function grantEntitlementsForOffer(personId: string, offerKey: string, sourceRef: string, db: WebhookDb): Promise<void> {
  const { data: mappings, error: mappingError } = await db.from('offer_entitlements')
    .select('entitlement_key, duration_days, is_active').eq('offer_key', offerKey).eq('is_active', true);
  if (mappingError) throw mappingError;
  const effective = resolveEffectiveOfferEntitlementMappings(offerKey, mappings);
  if (!effective.length) throw new Error(`No active entitlement mappings for purchased offer ${offerKey}`);
  const now = new Date();
  for (const mapping of effective) {
    const { data: existing, error: readError } = await db.from('person_entitlements')
      .select('id, is_active, ends_at').eq('person_id', personId).eq('entitlement_key', mapping.entitlement_key)
      .eq('source', 'stripe').eq('source_ref', sourceRef).maybeSingle();
    if (readError) throw readError;
    if (existing) {
      if (existing.ends_at && new Date(existing.ends_at).getTime() <= now.getTime()) continue;
      if (existing.is_active) continue;
      const { data: updated, error } = await db.from('person_entitlements')
        .update({ is_active: true, updated_at: now.toISOString() }).eq('id', existing.id).select('id');
      if (error) throw error;
      if (!updated || updated.length !== 1) throw new Error('Entitlement recovery did not update the expected row');
      continue;
    }
    const row: Record<string, unknown> = {
      person_id: personId, entitlement_key: mapping.entitlement_key, is_active: true,
      starts_at: now.toISOString(), source: 'stripe', source_ref: sourceRef,
      note: `Granted via Stripe checkout for offer: ${offerKey}`,
    };
    if (mapping.duration_days && mapping.duration_days > 0) {
      const endsAt = new Date(now); endsAt.setDate(endsAt.getDate() + mapping.duration_days); row.ends_at = endsAt.toISOString();
    }
    const { error } = await db.from('person_entitlements').insert(row);
    if (error) throw error;
  }
}
async function revokeEntitlementsBySourceRef(personId: string, sourceRef: string, db: WebhookDb): Promise<void> {
  const { data: active, error: readError } = await db.from('person_entitlements')
    .select('id').eq('person_id', personId).eq('source', 'stripe').eq('source_ref', sourceRef).eq('is_active', true);
  if (readError) throw readError;
  for (const entitlement of active || []) {
    const { data: updated, error } = await db.from('person_entitlements')
      .update({ is_active: false, updated_at: new Date().toISOString() }).eq('id', entitlement.id).select('id');
    if (error) throw error;
    if (!updated || updated.length !== 1) throw new Error('Entitlement revocation did not update the expected row');
  }
}

/** Returns true only if the atomic RPC also completed the delivery receipt. */
async function applyPurchaseState(
  instance: PurchaseInstance, state: PurchaseAccessState, sourceRef: string, attempt: Attempt,
  identifiers: Record<string, string | null> = {}, checkoutRecord: Record<string, string | null> | null = null,
  paidThrough: string | null = null,
): Promise<boolean> {
  if (!['pending', 'active', 'canceled', 'ended'].includes(instance.status)) throw new Error('Unknown purchase state');
  const nextState = instance.status === 'ended' ? 'ended' : state;
  if (attempt.atomic) {
    await commitStripeFulfillment({ instance, state: nextState, sourceRef, identifiers,
      paidThrough: nextState === 'active' ? paidThrough : null,
      checkoutRecord: nextState === 'active' ? checkoutRecord : null, context: attempt.context, receipt: attempt.receipt, db: attempt.db });
    return true;
  }
  const { data: updated, error } = await attempt.db.from('stripe_offer_instances')
    .update({ ...identifiers, status: nextState }).eq('id', instance.id).eq('person_id', instance.person_id)
    .eq('offer_key', instance.offer_key).eq('stripe_customer_id', instance.stripe_customer_id).eq('status', instance.status).select('id');
  if (error) throw error;
  if (!updated || updated.length !== 1) throw new Error('Purchase changed during reconciliation; retry required');
  if (nextState !== 'active') {
    await revokeEntitlementsBySourceRef(instance.person_id, sourceRef, attempt.db); return false;
  }
  await grantEntitlementsForOffer(instance.person_id, instance.offer_key, sourceRef, attempt.db);
  const assignment = await ensureProgramAssignmentFromStripe({ personId: instance.person_id, offerKey: instance.offer_key, sourceRef });
  if (assignment.action === 'skipped_error') throw new Error(`Program assignment failed: ${assignment.reason}`);
  return false;
}
async function retrieveSubscription(id: string, instance: PurchaseInstance): Promise<Stripe.Subscription> {
  const subscription = await stripe.subscriptions.retrieve(id, { expand: ['latest_invoice'] }, stripeWebhookRequestOptions);
  if (subscription.id !== id) throw new Error('Retrieved subscription identity mismatch');
  assertObjectMode(subscription); assertCustomer(instance, subscription.customer); assertAttribution(instance, subscription.metadata);
  return subscription;
}
async function currentAccessState(subscription: Stripe.Subscription, instance: PurchaseInstance, attempt: Attempt): Promise<RenewalAccessDecision> {
  // Every invoice read happens after the purchase revision was captured. A
  // concurrent commit invalidates it; failed evidence reads never imply revoke.
  if (attempt.atomic) return resolveRenewalAccess(subscription, instance.status);
  return { state: subscriptionAccessState(subscription, instance.status), paidThrough: null };
}
function checkoutRecord(session: Stripe.Checkout.Session): Record<string, string | null> {
  const metadata = session.metadata ?? {};
  return {
    stripe_checkout_session_id: session.id, placement: metadata.placement || null, source: metadata.source || null,
    session_id: metadata.fd_sid || null, utm_source: metadata.utm_source || null, utm_medium: metadata.utm_medium || null,
    utm_campaign: metadata.utm_campaign || null, utm_content: metadata.utm_content || null, utm_term: metadata.utm_term || null,
  };
}
async function recordCompletedCheckout(session: Stripe.Checkout.Session, instance: PurchaseInstance, db: WebhookDb): Promise<void> {
  const { data: existing, error: readError } = await db.from('checkout_events')
    .select('id').eq('event_type', 'checkout_completed').eq('stripe_checkout_session_id', session.id).maybeSingle();
  if (readError) throw readError;
  if (existing) return;
  const record = checkoutRecord(session);
  await writeCheckoutEvent({
    event_type: 'checkout_completed',
    person_id: instance.person_id,
    offer_key: instance.offer_key,
    placement: record.placement,
    source: record.source,
    session_id: record.session_id,
    utm_source: record.utm_source,
    utm_medium: record.utm_medium,
    utm_campaign: record.utm_campaign,
    utm_content: record.utm_content,
    utm_term: record.utm_term,
    stripe_checkout_session_id: record.stripe_checkout_session_id,
    stripe_subscription_id: stripeReferenceId(session.subscription),
    stripe_payment_intent_id: stripeReferenceId(session.payment_intent),
  }, async (row) => {
    const { error } = await db.from('checkout_events').insert(row);
    return error;
  });
}
async function reconcileCheckout(snapshot: Stripe.Checkout.Session, eventType: string, attempt: Attempt): Promise<{ committed: boolean; ledger: 'ready' | 'retry' }> {
  // Capture the database revision BEFORE the provider read. Reversing this order
  // can apply stale provider data after a competing event has already committed.
  const instance = await findInstance('stripe_checkout_session_id', snapshot.id, attempt.atomic, attempt.db);
  const session = await stripe.checkout.sessions.retrieve(snapshot.id, {}, stripeWebhookRequestOptions);
  if (session.id !== snapshot.id) throw new Error('Retrieved checkout identity mismatch');
  assertObjectMode(session);
  const attribution = readFineDietAttribution(session.metadata), originalAttribution = readFineDietAttribution(snapshot.metadata);
  if (!instance) {
    if (!attribution && !originalAttribution) return { committed: false, ledger: 'ready' };
    throw new Error('Attributed checkout has no durable purchase instance yet');
  }
  assertAttribution(instance, session.metadata); assertAttribution(instance, snapshot.metadata); assertCustomer(instance, session.customer);
  const subscriptionId = stripeReferenceId(session.subscription), paymentIntentId = stripeReferenceId(session.payment_intent);
  if (instance.stripe_subscription_id && instance.stripe_subscription_id !== subscriptionId) throw new Error('Checkout subscription conflicts with the durable purchase');
  if (instance.stripe_payment_intent_id && instance.stripe_payment_intent_id !== paymentIntentId) throw new Error('Checkout payment conflicts with the durable purchase');
  const sourceRef = subscriptionId || paymentIntentId || session.id;
  const identifiers = { stripe_subscription_id: subscriptionId, stripe_payment_intent_id: paymentIntentId };
  if (!checkoutPaymentReady(session)) {
    if (eventType === 'checkout.session.async_payment_failed') {
      return { committed: await applyPurchaseState(instance, instance.status === 'ended' ? 'ended' : 'canceled', sourceRef, attempt, identifiers), ledger: 'ready' };
    }
    return { committed: false, ledger: 'ready' };
  }
  let state: PurchaseAccessState = instance.status === 'ended' ? 'ended' : 'active';
  let paidThrough: string | null = null;
  if (session.mode === 'subscription') {
    if (!subscriptionId) throw new Error('Subscription checkout is missing a subscription');
    const decision = await currentAccessState(await retrieveSubscription(subscriptionId, instance), instance, attempt);
    state = decision.state; paidThrough = decision.paidThrough;
  } else if (session.mode !== 'payment') throw new Error('Unsupported checkout mode for purchased access');
  const committed = await applyPurchaseState(instance, state, sourceRef, attempt, identifiers,
    state === 'active' ? checkoutRecord(session) : null, paidThrough);
  // The atomic path commits its receipt together with access. Legacy sandbox
  // completion keeps the historical attribution record only; schedule APIs
  // are deliberately disabled for unsupported billing models.
  if (!(committed || state !== 'active')) await recordCompletedCheckout(session, instance, attempt.db);
  // Access is already committed. A missing charge must not roll that back.
  // The handler completes a non-atomic receipt before it turns a ledger retry into 500.
  const ledger = state === 'active'
    && (eventType === 'checkout.session.completed' || eventType === 'checkout.session.async_payment_succeeded')
    ? await settlePaidCheckoutCharge(session, instance, attempt.context.livemode, internalLedgerRef(attempt.receipt.eventId))
    : 'ready';
  return { committed, ledger };
}
async function reconcileSubscription(subscriptionId: string, attempt: Attempt, snapshotMetadata?: Stripe.Metadata | null): Promise<boolean> {
  const instance = await findInstance('stripe_subscription_id', subscriptionId, attempt.atomic, attempt.db);
  const subscription = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['latest_invoice'] }, stripeWebhookRequestOptions);
  if (subscription.id !== subscriptionId) throw new Error('Retrieved subscription identity mismatch');
  assertObjectMode(subscription);
  const attribution = readFineDietAttribution(subscription.metadata), originalAttribution = readFineDietAttribution(snapshotMetadata);
  if (!instance) {
    if (!attribution && !originalAttribution) return false;
    throw new Error('Attributed subscription has no linked purchase instance yet');
  }
  assertCustomer(instance, subscription.customer); assertAttribution(instance, subscription.metadata); assertAttribution(instance, snapshotMetadata);
  const decision = await currentAccessState(subscription, instance, attempt);
  return applyPurchaseState(instance, decision.state, subscriptionId, attempt, {}, null, decision.paidThrough);
}
async function recordStripeRiskEvent(event: Stripe.Event, attempt: Attempt): Promise<boolean> {
  const eventObject = event.data.object as unknown as Record<string, unknown>;
  const riskKind = event.type === 'charge.refunded' ? 'refund'
    : event.type === 'charge.dispute.created' ? 'dispute' : 'early_fraud_warning';
  const chargeRef = riskKind === 'refund' ? eventObject.id
    : riskKind === 'dispute' ? stripeReferenceId(eventObject.charge)
      : stripeReferenceId(eventObject.charge);
  if (typeof chargeRef !== 'string' || !/^ch_[A-Za-z0-9]+$/.test(chargeRef)) {
    throw new Error('Risk event has no valid charge reference');
  }
  const charge = await stripe.charges.retrieve(chargeRef, { expand: ['invoice'] }, stripeWebhookRequestOptions) as unknown as Stripe.Charge & { invoice?: Stripe.Invoice | string | null };
  if (charge.id !== chargeRef) throw new Error('Retrieved risk charge identity mismatch');
  assertObjectMode(charge);
  const customerId = stripeReferenceId(charge.customer);
  if (!customerId) throw new Error('Risk charge has no customer');
  const paymentIntentId = stripeReferenceId(charge.payment_intent);
  const invoice = typeof charge.invoice === 'object' && charge.invoice ? charge.invoice as Stripe.Invoice : null;
  const subscriptionId = invoice ? invoiceSubscriptionId(invoice) : null;
  let instance = subscriptionId
    ? await findInstance('stripe_subscription_id', subscriptionId, attempt.atomic, attempt.db)
    : null;
  if (!instance && paymentIntentId) instance = await findInstance('stripe_payment_intent_id', paymentIntentId, attempt.atomic, attempt.db);
  if (instance) assertCustomer(instance, customerId);
  const sourceRef = instance?.stripe_subscription_id || subscriptionId || paymentIntentId || chargeRef;
  const { data, error } = await attempt.db.rpc('fd_record_stripe_risk_review', { p_input: {
    event_id: event.id, token: attempt.receipt.token,
    account_id: attempt.context.accountId, livemode: attempt.context.livemode,
    risk_kind: riskKind, source_ref: sourceRef,
    instance_id: instance?.id ?? null, person_id: instance?.person_id ?? null,
    customer_id: instance?.stripe_customer_id ?? null,
  } });
  if (error) throw error;
  if (!data || data.receipt_completed !== true ||
      (data.status !== 'committed' && data.status !== 'already_processed')) {
    throw new Error('Risk review event was not durably recorded');
  }
  return true;
}
async function recordVerifiedProviderCharge(
  chargeId: string | null,
  livemode: boolean,
  checkoutSessionId: string | null,
): Promise<void> {
  if (!verifiedChargeLedgerEnabled(livemode)) return;
  // A bare charge event has no invoice payment. It is not stored from this path.
  if (!checkoutSessionId) return;
  if (!chargeId) return;
  const charge = await stripe.charges.retrieve(chargeId, {}, stripeWebhookRequestOptions);
  if (charge.id !== chargeId) throw new Error('Retrieved charge identity mismatch');
  const fact = provenCheckoutCharge({
    id: charge.id,
    status: charge.status,
    captured: charge.captured === true,
    paid: charge.paid === true,
    amount: charge.amount,
    amount_captured: typeof charge.amount_captured === 'number' ? charge.amount_captured : 0,
    currency: charge.currency,
    livemode: charge.livemode,
    created: charge.created,
  }, livemode, checkoutSessionId);
  if (!fact) return;
  await insertVerifiedChargeFact(fact, livemode, 'checkout_payment');
}
const PAID_CHECKOUT_REPAIR = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded']);

function ledgerDiagnostic(
  code: 'verified_charge_conflict' | 'verified_charge_retry' | 'verified_charge_identity_conflict' | 'subscription_checkout_charge_unproven' | 'verified_charge_ambiguous' | 'verified_charge_unlinked' | 'verified_charge_history_bounded' | 'verified_charge_history_excluded',
  ref?: string,
): void {
  console.error(ref ? `[stripe-webhook] ${code} ref=${ref}` : `[stripe-webhook] ${code}`);
}

/**
 * Records one captured checkout charge after access is committed.
 * The session argument must already be the object retrieved from the provider.
 * A subscription session with no payment intent is blocked: this does not read
 * the subscription's latest invoice or assign a later invoice to the acquisition.
 * `retry` means the charge was expected and is still unproven. `ready` means
 * the attempt is finished: stored, already stored, ineligible, blocked, or a
 * permanent conflict that preserved the first fact.
 */
async function settlePaidCheckoutCharge(
  session: Stripe.Checkout.Session,
  instance: PurchaseInstance,
  livemode: boolean,
  ref?: string,
): Promise<'ready' | 'retry'> {
  if (!verifiedChargeLedgerEnabled(livemode)) return 'ready';
  if (session.payment_status !== 'paid') return 'ready';
  const paymentIntentId = stripeReferenceId(session.payment_intent);
  if (session.mode === 'subscription' && !paymentIntentId) {
    ledgerDiagnostic('subscription_checkout_charge_unproven', ref);
    return 'ready';
  }
  if (!paymentIntentId) {
    ledgerDiagnostic('verified_charge_retry', ref);
    return 'retry';
  }
  if (instance.stripe_payment_intent_id && instance.stripe_payment_intent_id !== paymentIntentId) {
    ledgerDiagnostic('verified_charge_identity_conflict', ref);
    return 'ready';
  }
  try {
    const intent = await stripe.paymentIntents.retrieve(paymentIntentId, {}, stripeWebhookRequestOptions);
    if (intent.id !== paymentIntentId || intent.livemode !== livemode) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    if (stripeReferenceId(intent.customer) !== instance.stripe_customer_id) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    const chargeId = stripeReferenceId(intent.latest_charge);
    if (!chargeId) {
      ledgerDiagnostic('verified_charge_retry', ref);
      return 'retry';
    }
    const charge = await stripe.charges.retrieve(chargeId, {}, stripeWebhookRequestOptions);
    if (charge.id !== chargeId || charge.livemode !== livemode) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    if (stripeReferenceId(charge.customer) !== instance.stripe_customer_id) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    const chargeIntent = stripeReferenceId(charge.payment_intent);
    if (chargeIntent && chargeIntent !== paymentIntentId) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    const fact = provenCheckoutCharge({
      id: charge.id,
      status: charge.status,
      captured: charge.captured === true,
      paid: charge.paid === true,
      amount: charge.amount,
      amount_captured: typeof charge.amount_captured === 'number' ? charge.amount_captured : 0,
      currency: charge.currency,
      livemode: charge.livemode,
      created: charge.created,
    }, livemode, session.id);
    if (!fact) return 'ready';
    await insertVerifiedChargeFact(fact, livemode, 'checkout_payment');
    return 'ready';
  } catch (error) {
    if (error instanceof VerifiedChargeConflict) {
      ledgerDiagnostic('verified_charge_conflict', ref);
      return 'ready';
    }
    ledgerDiagnostic('verified_charge_retry', ref);
    return 'retry';
  }
}

/**
 * A processed checkout redelivery repairs only the paid-charge fact.
 * It does not grant access, write a checkout event, or change the receipt.
 */
async function repairProcessedCheckoutCharge(event: Stripe.Event, attempt: Attempt): Promise<'ready' | 'retry'> {
  if (!PAID_CHECKOUT_REPAIR.has(event.type) || !verifiedChargeLedgerEnabled(attempt.context.livemode)) return 'ready';
  const snapshot = event.data.object as Stripe.Checkout.Session;
  if (!snapshot?.id) return 'ready';
  const ref = internalLedgerRef(event.id);
  try {
    const session = await stripe.checkout.sessions.retrieve(snapshot.id, {}, stripeWebhookRequestOptions);
    if (session.id !== snapshot.id || session.livemode !== event.livemode || session.livemode !== attempt.context.livemode) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    if (snapshot.mode && session.mode !== snapshot.mode) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    if (snapshot.customer && stripeReferenceId(snapshot.customer) !== stripeReferenceId(session.customer)) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    assertObjectMode(session);
    const instance = await findInstance('stripe_checkout_session_id', session.id, attempt.atomic, attempt.db);
    if (!instance) return 'ready';
    assertCustomer(instance, session.customer);
    assertAttribution(instance, session.metadata);
    assertAttribution(instance, snapshot.metadata);
    return settlePaidCheckoutCharge(session, instance, attempt.context.livemode, ref);
  } catch (error) {
    if (error instanceof VerifiedChargeConflict) {
      ledgerDiagnostic('verified_charge_conflict', ref);
      return 'ready';
    }
    if (error instanceof Error && /conflicts with the durable purchase|Retrieved Stripe object mode mismatch/.test(error.message)) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    ledgerDiagnostic('verified_charge_retry', ref);
    return 'retry';
  }
}
function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const legacy = invoice as Stripe.Invoice & { subscription?: unknown };
  return stripeReferenceId(invoice.parent?.subscription_details?.subscription ?? legacy.subscription);
}

const PAID_INVOICE_REPAIR = new Set(['invoice.paid', 'invoice.payment_succeeded']);
const MAX_OTHER_INVOICES = 20;

function paymentProof(payment: Stripe.InvoicePayment): InvoicePaymentProof {
  const link = payment.payment;
  return {
    status: payment.status,
    type: link?.type ?? '',
    paymentIntentId: link?.type === 'payment_intent' ? stripeReferenceId(link.payment_intent) : null,
    chargeId: link?.type === 'charge' ? stripeReferenceId(link.charge) : null,
  };
}

function cashExpectation(invoice: Stripe.Invoice): 'none' | 'expected' | 'unknown' {
  return typeof invoice.amount_paid === 'number' ? (invoice.amount_paid > 0 ? 'expected' : 'none') : 'unknown';
}

/**
 * Reads the invoice payment list. A missing or incomplete page is temporary.
 * The invoice total is not a charge.
 */
async function invoicePaymentProofs(invoice: Stripe.Invoice): Promise<{ complete: boolean; payments: InvoicePaymentProof[] }> {
  let page = invoice.payments;
  if (!page || page.has_more) {
    page = await stripe.invoicePayments.list({ invoice: invoice.id, limit: 100 }, stripeWebhookRequestOptions);
  }
  if (!page || page.has_more) return { complete: false, payments: [] };
  return { complete: true, payments: page.data.map(paymentProof) };
}

function invoiceExcluded(invoice: Stripe.Invoice): boolean {
  const credited = invoice.post_payment_credit_notes_amount > 0 || invoice.pre_payment_credit_notes_amount > 0;
  const outOfBand = (invoice as Stripe.Invoice & { paid_out_of_band?: boolean }).paid_out_of_band === true;
  return credited || outOfBand;
}

/**
 * Reads the other invoices on this subscription. The earliest captured charge
 * is decided by charge time, so the walk does not stop at the first capture.
 * More than 20 other invoices, or a page that continues, is a bounded stop.
 * Credit, out-of-band, and non-subscription invoices are excluded rather than
 * classified. Does not use the subscription's latest invoice or an invoice total.
 */
async function earlierCapturedProof(
  subscriptionId: string,
  current: Stripe.Invoice,
  customerId: string,
  livemode: boolean,
): Promise<{ status: 'complete' | 'bounded' | 'excluded'; unproven: boolean; capturedCreated: number[]; trialInvoiceCreated: number[] }> {
  const empty = { unproven: false, capturedCreated: [] as number[], trialInvoiceCreated: [] as number[] };
  const page = await stripe.invoices.list({ subscription: subscriptionId, limit: 100 }, stripeWebhookRequestOptions);
  if (page.has_more) return { status: 'bounded', ...empty };
  const others = page.data.filter((invoice) => invoice.id !== current.id);
  if (others.length > MAX_OTHER_INVOICES) return { status: 'bounded', ...empty };
  const capturedCreated: number[] = [];
  const trialInvoiceCreated: number[] = [];
  for (const invoice of others) {
    if (invoice.livemode !== livemode || stripeReferenceId(invoice.customer) !== customerId) {
      if (invoice.status === 'paid') return { status: 'complete', unproven: true, capturedCreated: [], trialInvoiceCreated: [] };
      continue;
    }
    if (invoice.status !== 'paid') continue;
    if (invoiceExcluded(invoice)) return { status: 'excluded', ...empty };
    if (invoice.billing_reason !== 'subscription_create' && invoice.billing_reason !== 'subscription_cycle') {
      return { status: 'excluded', ...empty };
    }
    if (!Number.isInteger(invoice.created) || invoice.created <= 0) {
      return { status: 'complete', unproven: true, capturedCreated: [], trialInvoiceCreated: [] };
    }
    const proof = await invoicePaymentProofs(invoice);
    if (!proof.complete) return { status: 'complete', unproven: true, capturedCreated: [], trialInvoiceCreated: [] };
    const paid = proof.payments.filter((payment) => payment.status === 'paid' && (payment.paymentIntentId || payment.chargeId));
    if (paid.length === 0) {
      const expectation = cashExpectation(invoice);
      if (expectation === 'none') {
        trialInvoiceCreated.push(invoice.created);
        continue;
      }
      return { status: 'complete', unproven: true, capturedCreated: [], trialInvoiceCreated: [] };
    }
    if (paid.length !== 1) return { status: 'excluded', ...empty };
    const payment = paid[0];
    const chargeId = payment.chargeId || await chargeIdForPaymentIntent(payment.paymentIntentId, livemode, customerId);
    if (!chargeId) return { status: 'complete', unproven: true, capturedCreated: [], trialInvoiceCreated: [] };
    const charge = await stripe.charges.retrieve(chargeId, {}, stripeWebhookRequestOptions);
    if (charge.id !== chargeId || charge.livemode !== livemode || stripeReferenceId(charge.customer) !== customerId) {
      return { status: 'complete', unproven: true, capturedCreated: [], trialInvoiceCreated: [] };
    }
    const intent = stripeReferenceId(charge.payment_intent);
    if (payment.paymentIntentId && intent !== payment.paymentIntentId) return { status: 'complete', unproven: true, capturedCreated: [], trialInvoiceCreated: [] };
    if (!payment.paymentIntentId && intent) return { status: 'complete', unproven: true, capturedCreated: [], trialInvoiceCreated: [] };
    if (charge.status === 'succeeded' && charge.captured === true && charge.paid === true && charge.currency === 'usd' && charge.amount_captured > 0 && Number.isInteger(charge.created) && charge.created > 0) {
      capturedCreated.push(charge.created);
      continue;
    }
    return { status: 'complete', unproven: true, capturedCreated: [], trialInvoiceCreated: [] };
  }
  return { status: 'complete', unproven: false, capturedCreated, trialInvoiceCreated };
}

async function chargeIdForPaymentIntent(paymentIntentId: string | null, livemode: boolean, customerId: string): Promise<string | null> {
  if (!paymentIntentId) return null;
  const intent = await stripe.paymentIntents.retrieve(paymentIntentId, {}, stripeWebhookRequestOptions);
  if (intent.id !== paymentIntentId || intent.livemode !== livemode || stripeReferenceId(intent.customer) !== customerId) return null;
  return stripeReferenceId(intent.latest_charge);
}

/**
 * Stores one subscription invoice's captured charge after access is committed.
 * The invoice id comes from the signed event. The subscription's latest invoice
 * is not read. Turning the ledger on does not scan older events; only this
 * delivery, or a later redelivery of this same event, can write its charge.
 */
async function settlePaidInvoiceCharge(snapshot: Stripe.Invoice, attempt: Attempt, ref: string): Promise<'ready' | 'retry'> {
  const livemode = attempt.context.livemode;
  if (!verifiedChargeLedgerEnabled(livemode)) return 'ready';
  if (!snapshot?.id) return 'ready';
  try {
    const invoice = await stripe.invoices.retrieve(snapshot.id, { expand: ['payments'] }, stripeWebhookRequestOptions);
    if (invoice.id !== snapshot.id || invoice.livemode !== livemode) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    if (snapshot.customer && stripeReferenceId(snapshot.customer) !== stripeReferenceId(invoice.customer)) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    const subscriptionId = invoiceSubscriptionId(invoice);
    const snapshotSubscriptionId = invoiceSubscriptionId(snapshot);
    if (snapshotSubscriptionId && snapshotSubscriptionId !== subscriptionId) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    if (!subscriptionId) return 'ready';
    if (invoice.status !== 'paid') {
      if (invoice.status === 'open') {
        ledgerDiagnostic('verified_charge_retry', ref);
        return 'retry';
      }
      return 'ready';
    }
    const customerId = stripeReferenceId(invoice.customer);
    if (!customerId) {
      ledgerDiagnostic('verified_charge_retry', ref);
      return 'retry';
    }
    const instance = await findInstance('stripe_subscription_id', subscriptionId, attempt.atomic, attempt.db);
    if (!instance) {
      ledgerDiagnostic('verified_charge_unlinked', ref);
      return 'ready';
    }
    if (instance.stripe_customer_id !== customerId || instance.stripe_subscription_id !== subscriptionId) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    const payments = await invoicePaymentProofs(invoice);
    if (!payments.complete) {
      ledgerDiagnostic('verified_charge_retry', ref);
      return 'retry';
    }
    const linked = resolveSubscriptionInvoicePayment({
      billingReason: invoice.billing_reason,
      paymentsComplete: payments.complete,
      payments: payments.payments,
      excluded: invoiceExcluded(invoice),
    });
    if (linked.outcome === 'retry') {
      ledgerDiagnostic('verified_charge_retry', ref);
      return 'retry';
    }
    if (linked.outcome === 'ready') {
      if (linked.reason === 'ambiguous') ledgerDiagnostic('verified_charge_ambiguous', ref);
      return 'ready';
    }
    const retrieved = await provenInvoiceCharge(linked, customerId, livemode, ref);
    if (retrieved === 'retry') return 'retry';
    if (retrieved === 'conflict' || retrieved === 'ineligible') return 'ready';
    const earlier = await earlierCapturedProof(subscriptionId, invoice, customerId, livemode);
    const plan = planSubscriptionInvoiceCharge({
      billingReason: invoice.billing_reason,
      chargeCreated: retrieved.created,
      paymentsComplete: payments.complete,
      payments: payments.payments,
      history: earlier.status,
      earlier,
      excluded: false,
    });
    if (plan.outcome === 'retry') {
      ledgerDiagnostic('verified_charge_retry', ref);
      return 'retry';
    }
    if (plan.outcome === 'ready') {
      if (plan.reason === 'ambiguous') ledgerDiagnostic('verified_charge_ambiguous', ref);
      if (plan.reason === 'conflict') ledgerDiagnostic('verified_charge_identity_conflict', ref);
      if (plan.reason === 'history_bounded') ledgerDiagnostic('verified_charge_history_bounded', ref);
      if (plan.reason === 'history_excluded') ledgerDiagnostic('verified_charge_history_excluded', ref);
      return 'ready';
    }
    const checkoutSessionId = invoiceCheckoutSession(plan.role, instance.stripe_checkout_session_id);
    if (plan.role !== 'subscription_renewal' && !checkoutSessionId) {
      ledgerDiagnostic('verified_charge_unlinked', ref);
      return 'ready';
    }
    const fact = verifiedChargeFact(retrieved, livemode, checkoutSessionId);
    if (!fact) return 'ready';
    if ((plan.paymentIntentId && plan.paymentIntentId !== linked.paymentIntentId) || (plan.chargeId && plan.chargeId !== linked.chargeId)) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'ready';
    }
    if (livemode && plan.role === 'subscription_first_after_trial') {
      const subscription = await stripe.subscriptions.retrieve(subscriptionId, {}, stripeWebhookRequestOptions);
      if (subscription.id !== subscriptionId || !subscription.livemode || stripeReferenceId(subscription.customer) !== customerId) {
        ledgerDiagnostic('verified_charge_identity_conflict', ref);
        return 'ready';
      }
      const line = invoice.lines.has_more || invoice.lines.data.length !== 1 ? undefined : invoice.lines.data[0];
      const details = line?.parent?.subscription_item_details;
      const servicePeriodStart = details?.proration === false && stripeReferenceId(details.subscription) === subscriptionId
        ? line?.period.start
        : undefined;
      if (!confirmedInvoiceTrial(subscription.trial_start, subscription.trial_end, earlier.trialInvoiceCreated, servicePeriodStart, retrieved.created)) {
        // Keep captured cash with unknown classification and without acquisition attribution.
        await insertVerifiedChargeFact({ ...fact, checkoutSessionId: null }, livemode);
        return 'ready';
      }
    }
    await insertVerifiedChargeFact(fact, livemode, plan.role);
    return 'ready';
  } catch (error) {
    if (error instanceof VerifiedChargeConflict) {
      ledgerDiagnostic('verified_charge_conflict', ref);
      return 'ready';
    }
    ledgerDiagnostic('verified_charge_retry', ref);
    return 'retry';
  }
}

async function provenInvoiceCharge(
  plan: { paymentIntentId: string | null; chargeId: string | null },
  customerId: string,
  livemode: boolean,
  ref: string,
): Promise<Parameters<typeof verifiedChargeFact>[0] | 'retry' | 'conflict' | 'ineligible'> {
  if (plan.paymentIntentId) {
    const intent = await stripe.paymentIntents.retrieve(plan.paymentIntentId, {}, stripeWebhookRequestOptions);
    if (intent.id !== plan.paymentIntentId || intent.livemode !== livemode || stripeReferenceId(intent.customer) !== customerId) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'conflict';
    }
    const chargeId = stripeReferenceId(intent.latest_charge);
    if (!chargeId) {
      ledgerDiagnostic('verified_charge_retry', ref);
      return 'retry';
    }
    const charge = await stripe.charges.retrieve(chargeId, {}, stripeWebhookRequestOptions);
    if (charge.id !== chargeId || stripeReferenceId(charge.payment_intent) !== plan.paymentIntentId) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'conflict';
    }
    if (charge.livemode !== livemode || stripeReferenceId(charge.customer) !== customerId) {
      ledgerDiagnostic('verified_charge_identity_conflict', ref);
      return 'conflict';
    }
    return {
      id: charge.id,
      status: charge.status,
      captured: charge.captured === true,
      paid: charge.paid === true,
      amount: charge.amount,
      amount_captured: typeof charge.amount_captured === 'number' ? charge.amount_captured : 0,
      currency: charge.currency,
      livemode: charge.livemode,
      created: charge.created,
    };
  }
  if (!plan.chargeId) return 'ineligible';
  const charge = await stripe.charges.retrieve(plan.chargeId, {}, stripeWebhookRequestOptions);
  if (charge.id !== plan.chargeId || stripeReferenceId(charge.payment_intent) || charge.livemode !== livemode || stripeReferenceId(charge.customer) !== customerId) {
    ledgerDiagnostic('verified_charge_identity_conflict', ref);
    return 'conflict';
  }
  return {
    id: charge.id,
    status: charge.status,
    captured: charge.captured === true,
    paid: charge.paid === true,
    amount: charge.amount,
    amount_captured: typeof charge.amount_captured === 'number' ? charge.amount_captured : 0,
    currency: charge.currency,
    livemode: charge.livemode,
    created: charge.created,
  };
}

/**
 * A processed invoice redelivery repairs only that invoice's charge fact.
 * It does not grant access again and it does not replay any other event.
 */
async function repairProcessedInvoiceCharge(event: Stripe.Event, attempt: Attempt): Promise<'ready' | 'retry'> {
  if (!PAID_INVOICE_REPAIR.has(event.type) || !verifiedChargeLedgerEnabled(attempt.context.livemode)) return 'ready';
  return settlePaidInvoiceCharge(event.data.object as Stripe.Invoice, attempt, internalLedgerRef(event.id));
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return res.status(405).end('Method Not Allowed'); }
  if (!webhookSecret) return res.status(500).json({ error: 'Webhook secret not configured' });
  let rawBody: Buffer;
  try { rawBody = await buffer(req); } catch { return res.status(400).json({ error: 'Failed to read request body' }); }
  const signature = req.headers['stripe-signature'];
  if (!signature) return res.status(400).json({ error: 'Missing stripe-signature header' });
  let event: Stripe.Event;
  try { event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret); }
  catch { return res.status(400).json({ error: 'Webhook signature verification failed' }); }
  let context: ReturnType<typeof getStripeAccountContext>;
  try { context = getStripeAccountContext(); } catch { return res.status(503).json({ error: 'Stripe deployment context unavailable' }); }
  if (event.livemode !== context.livemode || (event.account && event.account !== context.accountId)) return res.status(400).json({ error: 'Stripe event does not match this deployment' });
  let atomic: boolean;
  try { atomic = atomicFulfillmentEnabled(context.livemode); }
  catch { return res.status(503).json({ error: 'Atomic Stripe fulfillment is required before live activation' }); }
  let token: string | undefined;
  const budget = startWebhookAttemptBudget();
  const attemptDb = createSupabaseAdmin(fetchWithSignal(budget.signal));
  const releaseClaim = async () => {
    if (!token) return;
    const releaseController = new AbortController();
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    const releaseBudget = new Promise<void>((resolve) => {
      releaseTimer = setTimeout(() => {
        releaseController.abort();
        resolve();
      }, WEBHOOK_RELEASE_BUDGET_MS);
    });
    const releaseDb = createSupabaseAdmin(fetchWithSignal(releaseController.signal));
    try {
      await Promise.race([
        releaseStripeEvent(event.id, token, releaseDb).catch((releaseError) => {
          console.error('[stripe-webhook] Event lease release failed:', releaseError);
        }),
        releaseBudget,
      ]);
    } finally {
      if (releaseTimer) clearTimeout(releaseTimer);
    }
  };
  const budgetExpired = new Promise<never>((_, reject) => {
    const fail = () => reject(budget.signal.reason ?? new WebhookAttemptBudgetExceeded());
    if (budget.signal.aborted) fail();
    else budget.signal.addEventListener('abort', fail, { once: true });
  });
  const work = (async () => {
    const preparedToken = randomUUID();
    // Keep the token before the insert response returns. An aborted response can
    // hide a lease that was already stored, and this is the only value that can release it.
    token = preparedToken;
    let claim: StripeEventClaim;
    try {
      claim = await claimStripeEvent(event, { token: preparedToken, db: attemptDb });
    } catch (error) {
      if (budget.signal.aborted) throw new WebhookAttemptBudgetExceeded();
      console.error('[stripe-webhook] Could not claim event:', error);
      return 'claim_rejected' as const;
    }
    if (claim.status === 'processed') {
      // This attempt does not own a lease. Clear it before repair so a later
      // failure cannot release another worker's row.
      token = undefined;
      // Flag-off duplicates stop here: no provider read and no ledger query.
      // A paid checkout or invoice redelivery repairs only that event's charge.
      // It does not scan older events and it does not grant access again.
      if (verifiedChargeLedgerEnabled(context.livemode)) {
        const repairAttempt = { context, atomic, receipt: { eventId: event.id, token: preparedToken }, db: attemptDb };
        const repair = PAID_CHECKOUT_REPAIR.has(event.type)
          ? await repairProcessedCheckoutCharge(event, repairAttempt)
          : PAID_INVOICE_REPAIR.has(event.type)
            ? await repairProcessedInvoiceCharge(event, repairAttempt)
            : 'ready' as const;
        if (repair === 'retry') return 'ledger_retry' as const;
      }
      return 'duplicate' as const;
    }
    token = claim.token;
    const attempt: Attempt = { context, atomic, receipt: { eventId: event.id, token: claim.token }, db: attemptDb };
    try {
      let committed = false;
      let ledger: 'ready' | 'retry' = 'ready';
      switch (event.type) {
        case 'charge.refunded':
        case 'charge.dispute.created':
        case 'radar.early_fraud_warning.created':
          committed = await recordStripeRiskEvent(event, attempt); break;
        case 'charge.succeeded':
          await recordVerifiedProviderCharge((event.data.object as Stripe.Charge).id, context.livemode, null); break;
        case 'checkout.session.completed':
        case 'checkout.session.async_payment_succeeded':
        case 'checkout.session.async_payment_failed': {
          const checkout = await reconcileCheckout(event.data.object as Stripe.Checkout.Session, event.type, attempt);
          committed = checkout.committed;
          ledger = checkout.ledger;
          break;
        }
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
        case 'customer.subscription.paused':
        case 'customer.subscription.resumed': {
          const subscription = event.data.object as Stripe.Subscription;
          committed = await reconcileSubscription(subscription.id, attempt, subscription.metadata); break;
        }
        case 'invoice.paid':
        case 'invoice.payment_succeeded':
        case 'invoice.payment_failed':
        case 'invoice.payment_action_required': {
          const invoice = event.data.object as Stripe.Invoice;
          const subscriptionId = invoiceSubscriptionId(invoice);
          if (subscriptionId) committed = await reconcileSubscription(subscriptionId, attempt);
          if (event.type === 'invoice.paid' || event.type === 'invoice.payment_succeeded') {
            ledger = await settlePaidInvoiceCharge(invoice, attempt, internalLedgerRef(event.id));
          }
          break;
        }
        default: break;
      }
      // The SQL path completed this marker in the SAME transaction as access.
      // A non-atomic receipt is completed before a ledger retry, so the retry
      // cannot release the lease or run fulfillment again.
      if (!committed) await completeStripeEvent(event.id, claim.token, attemptDb);
      if (ledger === 'retry') {
        token = undefined;
        return 'ledger_retry' as const;
      }
      return 'ok' as const;
    } catch (error) {
      console.error(`[stripe-webhook] Error processing ${event.type}:`, error);
      throw error;
    }
  })();
  // Promise.race does not cancel the loser. Swallow its later rejection so a
  // budget win cannot surface as an unhandled rejection after the response.
  work.catch(() => undefined);
  try {
    const outcome = await Promise.race([work, budgetExpired]);
    if (outcome === 'duplicate') return res.status(200).json({ received: true, duplicate: true });
    if (outcome === 'ledger_retry') return res.status(500).json({ error: 'Verified charge was not recorded' });
    if (outcome === 'claim_rejected') {
      await releaseClaim();
      return res.status(503).json({ error: 'Stripe event temporarily unavailable' });
    }
    return res.status(200).json({ received: true });
  } catch (error) {
    // Release outside the aborted attempt so this cleanup fetch is not cancelled
    // by the same signal that stopped the hung provider or database call.
    // The wait itself is bounded so an unavailable database cannot hold the relay open.
    await releaseClaim();
    if (error instanceof WebhookAttemptBudgetExceeded) {
      console.error(`[stripe-webhook] Error processing ${event.type}:`, error);
    }
    return res.status(500).json({ error: 'Stripe event processing failed' });
  } finally {
    budget.clear();
  }
}
