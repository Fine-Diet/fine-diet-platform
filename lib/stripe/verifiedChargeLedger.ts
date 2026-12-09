/**
 * One row in the existing commercial amount ledger for a captured provider charge.
 * The charge id is the primary key, so checkout, charge, and invoice retries
 * cannot insert a second amount. Trials, uncaptured charges, and
 * no-payment-required sessions never reach this insert.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'fs';
import path from 'path';

import { Pool } from 'pg';

import { assertDisposablePostgresHost } from '@/lib/commercial/store/safety';
import {
  assertOperationalFineDietTarget,
  type FineDietSqlTarget,
  FINE_DIET_SUPAVISOR_HOST,
  fineDietProjectRef,
  isOperationalCommercialEnvironment,
} from '@/lib/commercial/store/operationalTarget';

const PRODUCTION_PROJECT_REF = 'tssvlflebugqhtogqdfs';
const PRODUCTION_VERCEL_PROJECT_ID = 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I';
export const PRODUCTION_STRIPE_ACCOUNT = 'acct_1T1s7CAYq7P6MYjH';
const PRODUCTION_HOST = /^fine-diet-platform-[a-z0-9]+-fine-diet\.vercel\.app$/;
const STAGING_PROJECT_REF = 'kifelefcrypszqmelokc';
const STAGING_VERCEL_PROJECT_ID = 'prj_F2jPUL8H0Z42nskzha5Rbvma7pC7';
const SANDBOX_STRIPE_ACCOUNT = 'acct_1T1s86ARcbgSDadA';
const STAGING_HOST = /^fine-diet-traffic-conversion-v1-[a-z0-9]+-fine-diet\.vercel\.app$/;

/**
 * Default off. Trust Vercel's deployment identity, never the request Host.
 * Reject unsafe or cross-project production targets before provider or SQL IO.
 */
export function verifiedChargeLedgerEnabled(
  livemode: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.FD_VERIFIED_CHARGE_LEDGER?.trim() !== 'on') return false;
  if (livemode) return hostedProductionLedger(env);
  if (env.VERCEL_ENV?.trim() === 'production') return false;
  if (vercelIdentityPresent(env)) return hostedStagingLedger(env);
  if (env.NODE_ENV !== 'test') return false;
  if (isOperationalCommercialEnvironment(env) && fineDietProjectRef(env) !== STAGING_PROJECT_REF) return false;
  return true;
}

export function isProductionChargeDeployment(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VERCEL_ENV === 'production'
    && env.VERCEL_PROJECT_ID === PRODUCTION_VERCEL_PROJECT_ID
    && (!env.VERCEL_TARGET_ENV || env.VERCEL_TARGET_ENV === 'production')
    && PRODUCTION_HOST.test(env.VERCEL_URL ?? '');
}

export function isLiveChargeCredential(key: string | undefined): boolean {
  return /^(?:sk|rk)_live_[a-zA-Z0-9_]+$/.test(key ?? '');
}

function hostedProductionLedger(env: NodeJS.ProcessEnv): boolean {
  return isProductionChargeDeployment(env)
    && env.STRIPE_ATOMIC_FULFILLMENT === '1'
    && env.STRIPE_ACCOUNT_ID === PRODUCTION_STRIPE_ACCOUNT
    && isLiveChargeCredential(env.STRIPE_SECRET_KEY)
    && productionChargeSqlTarget(env) !== null;
}

function productionChargeSqlTarget(env: NodeJS.ProcessEnv): FineDietSqlTarget | null {
  try {
    const api = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? env.SUPABASE_URL ?? '');
    const sql = new URL(env.SUPABASE_DB_URL ?? '');
    const modes = sql.searchParams.getAll('sslmode');
    const target = assertOperationalFineDietTarget(env);
    const matches = api.origin === 'https://' + PRODUCTION_PROJECT_REF + '.supabase.co'
      && api.pathname === '/' && !api.username && !api.password && !api.search && !api.hash
      && (sql.protocol === 'postgres:' || sql.protocol === 'postgresql:')
      && modes.length === 1 && modes[0] === 'verify-full'
      && target.projectRef === PRODUCTION_PROJECT_REF && target.transport === 'supavisor';
    return matches ? target : null;
  } catch {
    return null;
  }
}

/** Shared by the writer and read-only attestation. Never serialize this configuration. */
export function productionChargeSqlConfig(env: NodeJS.ProcessEnv = process.env) {
  const target = productionChargeSqlTarget(env);
  return target ? operationalSqlConfig(target, env) : null;
}

function vercelIdentityPresent(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.VERCEL_ENV?.trim() || env.VERCEL_PROJECT_ID?.trim() || env.VERCEL_URL?.trim());
}

function hostedStagingLedger(env: NodeJS.ProcessEnv): boolean {
  if (env.VERCEL_ENV?.trim() !== 'preview') return false;
  if (env.VERCEL_PROJECT_ID?.trim() !== STAGING_VERCEL_PROJECT_ID) return false;
  const host = (env.VERCEL_URL || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
  if (!STAGING_HOST.test(host)) return false;
  if (env.STRIPE_ACCOUNT_ID?.trim() !== SANDBOX_STRIPE_ACCOUNT) return false;
  if (!/^(?:sk|rk|rkcs)_test_/.test(env.STRIPE_SECRET_KEY || '')) return false;
  return isOperationalCommercialEnvironment(env) && fineDietProjectRef(env) === STAGING_PROJECT_REF;
}

export interface ProviderChargeSnapshot {
  id: string;
  status: string;
  captured: boolean;
  paid: boolean;
  amount: number;
  amount_captured: number;
  currency: string;
  livemode: boolean;
  created: number;
}

export interface VerifiedChargeFact {
  id: string;
  checkoutSessionId: string | null;
  amountCents: number;
  occurredAt: string;
}

/** The first stored fact stays. The message carries no amount, session, or customer. */
export class VerifiedChargeConflict extends Error {
  constructor() {
    super('Stored charge fact conflicts with this checkout.');
    this.name = 'VerifiedChargeConflict';
  }
}

let pool: Pool | null = null;
let liveAccountVerified = false;

/**
 * A verified acquisition charge is a captured charge tied to the checkout
 * session that started it. Subscription renewals are stored by the invoice
 * planner without that session, so they remain cash and cannot become another
 * paid_verified customer. Refunds and disputes stay on the risk-review path.
 */
export function provenCheckoutCharge(
  charge: ProviderChargeSnapshot,
  expectedLivemode: boolean,
  checkoutSessionId: string | null,
): VerifiedChargeFact | null {
  if (!checkoutSessionId) return null;
  return verifiedChargeFact(charge, expectedLivemode, checkoutSessionId);
}

export function verifiedChargeFact(
  charge: ProviderChargeSnapshot,
  expectedLivemode: boolean,
  checkoutSessionId: string | null,
): VerifiedChargeFact | null {
  if (charge.livemode !== expectedLivemode) {
    throw new Error('Charge livemode does not match this deployment.');
  }
  if (checkoutSessionId != null && !/^cs_[A-Za-z0-9_]+$/.test(checkoutSessionId)) {
    throw new Error('Checkout session id is not a provider session id.');
  }
  if (!/^ch_[A-Za-z0-9_]+$/.test(charge.id)) return null;
  if (charge.status !== 'succeeded' || charge.captured !== true || charge.paid !== true) return null;
  if (charge.currency !== 'usd') return null;
  if (!Number.isInteger(charge.amount_captured) || charge.amount_captured <= 0) return null;
  if (!Number.isInteger(charge.amount) || charge.amount_captured > charge.amount) return null;
  if (!Number.isInteger(charge.created) || charge.created <= 0) return null;
  return {
    id: charge.id,
    checkoutSessionId,
    amountCents: charge.amount_captured,
    occurredAt: new Date(charge.created * 1000).toISOString(),
  };
}

/**
 * Safe operator reference for one webhook delivery. It is not a provider id,
 * a customer, or a payload. An operator can match it to the stored event id
 * by comparing this prefix of sha256(event id).
 */
export function internalLedgerRef(eventId: string): string {
  if (!eventId) return 'unknown';
  return createHash('sha256').update(eventId).digest('hex').slice(0, 12);
}

export interface InvoicePaymentProof {
  status: string;
  type: string;
  paymentIntentId: string | null;
  chargeId: string | null;
}

export interface EarlierInvoiceProof {
  /** Another invoice may hold captured cash, but that charge is not proven yet. */
  unproven: boolean;
  /** Unix seconds of proven captured charges on other invoices. Order is not arrival order. */
  capturedCreated: number[];
  /** Unix seconds of earlier zero invoices that can prove a trial. */
  trialInvoiceCreated: number[];
}

export type InvoiceChargeRole = 'subscription_initial' | 'subscription_first_after_trial' | 'subscription_renewal';
export type PaymentRole = 'checkout_payment' | InvoiceChargeRole;
export type InvoiceHistoryStatus = 'complete' | 'bounded' | 'excluded';

export type SubscriptionInvoicePlan =
  | { outcome: 'ready'; reason: 'ineligible' | 'ambiguous' | 'conflict' | 'history_bounded' | 'history_excluded' }
  | { outcome: 'retry' }
  | { outcome: 'store'; role: InvoiceChargeRole; paymentIntentId: string | null; chargeId: string | null };

export type SubscriptionPaymentLink =
  | { outcome: 'ready'; reason: 'ineligible' | 'ambiguous' }
  | { outcome: 'retry' }
  | { outcome: 'linked'; paymentIntentId: string | null; chargeId: string | null };

function unique(values: string[]): string[] {
  return values.filter((value, index) => values.indexOf(value) === index);
}

/**
 * Resolves the one payment this invoice may store. Credit, out-of-band, manual,
 * zero, and payment-record invoices are outside the supported subset.
 */
export function resolveSubscriptionInvoicePayment(input: {
  billingReason: string | null;
  paymentsComplete: boolean;
  payments: InvoicePaymentProof[];
  excluded: boolean;
}): SubscriptionPaymentLink {
  if (input.excluded) return { outcome: 'ready', reason: 'ineligible' };
  if (!input.paymentsComplete) return { outcome: 'retry' };
  const paid = input.payments.filter((payment) => payment.status === 'paid');
  const intents = unique(paid.filter((payment) => payment.type === 'payment_intent' && payment.paymentIntentId).map((payment) => payment.paymentIntentId as string));
  const bareCharges = unique(paid.filter((payment) => payment.type === 'charge' && payment.chargeId).map((payment) => payment.chargeId as string));
  const recordsOnly = paid.some((payment) => payment.type === 'payment_record') && intents.length === 0 && bareCharges.length === 0;
  if (recordsOnly || (intents.length === 0 && bareCharges.length === 0)) return { outcome: 'ready', reason: 'ineligible' };
  if (intents.length > 1 || bareCharges.length > 1 || (intents.length > 0 && bareCharges.length > 0)) {
    return { outcome: 'ready', reason: 'ambiguous' };
  }
  if (input.billingReason !== 'subscription_create' && input.billingReason !== 'subscription_cycle') {
    return { outcome: 'ready', reason: 'ineligible' };
  }
  return intents.length === 1
    ? { outcome: 'linked', paymentIntentId: intents[0], chargeId: null }
    : { outcome: 'linked', paymentIntentId: null, chargeId: bareCharges[0] };
}

/**
 * Classifies one subscription invoice by the earliest proven captured charge,
 * not by webhook arrival or by the mere existence of another invoice.
 * A later captured invoice does not make this one a renewal. A cycle is
 * first-after-trial only when a zero invoice is earlier than this charge.
 * More than 20 other invoices, or an excluded invoice in that history, is not
 * a guess and is not a retry. A renewal is stored without a checkout session.
 */
export function planSubscriptionInvoiceCharge(input: {
  billingReason: string | null;
  chargeCreated: number;
  paymentsComplete: boolean;
  payments: InvoicePaymentProof[];
  history: InvoiceHistoryStatus;
  earlier: EarlierInvoiceProof;
  excluded: boolean;
}): SubscriptionInvoicePlan {
  const payment = resolveSubscriptionInvoicePayment(input);
  if (payment.outcome !== 'linked') return payment;
  if (input.history === 'bounded') return { outcome: 'ready', reason: 'history_bounded' };
  if (input.history === 'excluded') return { outcome: 'ready', reason: 'history_excluded' };
  if (input.earlier.unproven || !Number.isInteger(input.chargeCreated) || input.chargeCreated <= 0) return { outcome: 'retry' };
  const link = { paymentIntentId: payment.paymentIntentId, chargeId: payment.chargeId };
  const earlier = input.earlier.capturedCreated.filter((created) => created < input.chargeCreated);
  const sameTime = input.earlier.capturedCreated.filter((created) => created === input.chargeCreated);
  if (sameTime.length > 0) return { outcome: 'ready', reason: 'ambiguous' };
  if (earlier.length > 0) {
    if (input.billingReason === 'subscription_create') return { outcome: 'ready', reason: 'conflict' };
    return { outcome: 'store', role: 'subscription_renewal', ...link };
  }
  if (input.billingReason === 'subscription_create') return { outcome: 'store', role: 'subscription_initial', ...link };
  if (input.earlier.trialInvoiceCreated.some((created) => created < input.chargeCreated)) {
    return { outcome: 'store', role: 'subscription_first_after_trial', ...link };
  }
  return { outcome: 'ready', reason: 'ineligible' };
}

/** A live first-after-trial label requires the subscription and the paid service period. */
export function confirmedInvoiceTrial(
  trialStart: number | null,
  trialEnd: number | null,
  zeroInvoiceTimes: number[],
  servicePeriodStart: number | undefined,
  capturedAt: number,
): boolean {
  return typeof trialStart === 'number' && Number.isSafeInteger(trialStart) && trialStart > 0
    && typeof trialEnd === 'number' && Number.isSafeInteger(trialEnd) && trialEnd > trialStart
    && servicePeriodStart === trialEnd && capturedAt >= trialEnd
    && zeroInvoiceTimes.some((created) => created >= trialStart && created < trialEnd);
}

/** Renewal cash keeps a null checkout session so it cannot count as a new acquired customer. */
export function invoiceCheckoutSession(role: InvoiceChargeRole, checkoutSessionId: string | null): string | null {
  if (role === 'subscription_renewal') return null;
  return checkoutSessionId;
}

function operationalSsl(host: string, env: NodeJS.ProcessEnv): { rejectUnauthorized: true; ca: string; servername: string } {
  const direct = /^db\.[a-z0-9]+\.supabase\.co$/.test(host);
  const pooler = host === FINE_DIET_SUPAVISOR_HOST;
  if (!direct && !pooler) {
    throw new Error('Verified charge facts refuse an untrusted SQL endpoint. Nothing was written.');
  }
  const configured = env.SUPABASE_DB_SSL_CERT?.trim();
  const bundled = path.resolve(process.cwd(), 'certs/supabase-root-2021.crt');
  const caPath = configured && existsSync(configured) ? configured : existsSync(bundled) ? bundled : '';
  if (!caPath) {
    throw new Error('Verified charge facts have no Supabase root to verify. Nothing was written.');
  }
  return { rejectUnauthorized: true, ca: readFileSync(caPath, 'utf8'), servername: host };
}

function operationalSqlConfig(target: FineDietSqlTarget, env: NodeJS.ProcessEnv) {
  return {
    host: target.sqlHost,
    user: target.role,
    database: target.database,
    password: target.password,
    port: target.port,
    ssl: operationalSsl(target.sqlHost, env),
  };
}

function ledgerConfig(livemode: boolean) {
  if (livemode) {
    const config = productionChargeSqlConfig();
    if (!config) throw new Error('Verified charge facts require the approved production database.');
    return config;
  }
  if (isOperationalCommercialEnvironment()) {
    const target = assertOperationalFineDietTarget();
    if (target.projectRef === PRODUCTION_PROJECT_REF) {
      throw new Error('Verified charge facts require the database matching Stripe mode.');
    }
    return operationalSqlConfig(target, process.env);
  }
  const host = process.env.COMMERCIAL_PGHOST?.trim() ?? '';
  assertDisposablePostgresHost(host);
  const user = process.env.COMMERCIAL_PGUSER?.trim() ?? '';
  const database = process.env.COMMERCIAL_PGDATABASE?.trim() ?? '';
  const password = process.env.COMMERCIAL_PGPASSWORD ?? '';
  const port = Number(process.env.COMMERCIAL_PGPORT || 5432);
  if (!user || !database || !password || !Number.isInteger(port) || port <= 0) {
    throw new Error('Verified charge facts need the disposable commercial database role. Nothing was written.');
  }
  return { host, user, database, password, port, ssl: false as const };
}

function getPool(livemode: boolean): Pool {
  if (!pool) pool = new Pool({ ...ledgerConfig(livemode), max: 2, ...(livemode ? { connectionTimeoutMillis: 2000 } : {}) });
  return pool;
}

export async function closeVerifiedChargePool(): Promise<void> {
  if (!pool) return;
  const current = pool;
  pool = null;
  await current.end();
}

/**
 * Inserts one captured charge. A repeated id does not add a second row and
 * does not replace the first role, including a legacy null role.
 * A missing checkout session can be filled later only when the stored role is
 * not a renewal. A different amount, a different non-null checkout session,
 * or a different role is a conflict: the first fact stays and the statement
 * rolls back.
 */
export async function insertVerifiedChargeFact(
  fact: VerifiedChargeFact,
  livemode = false,
  paymentRole: PaymentRole | null = null,
): Promise<'inserted' | 'duplicate'> {
  if (!verifiedChargeLedgerEnabled(livemode)) {
    throw new Error('Verified charge ledger is disabled. Nothing was written.');
  }
  if (livemode && !liveAccountVerified) {
    const { stripe } = await import('./stripeServer');
    const account = await stripe.accounts.retrieve({ timeout: 2000, maxNetworkRetries: 0 });
    if (account.id !== PRODUCTION_STRIPE_ACCOUNT) throw new Error('Stripe credential account mismatch.');
    liveAccountVerified = true;
  }
  const client = await getPool(livemode).connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query(
      `INSERT INTO public.commercial_amount_facts (
         id, stripe_object_id, checkout_session_id, kind, amount_cents, currency, occurred_at, source, payment_role
       ) VALUES ($1, $1, $2, 'charge', $3, 'usd', $4, 'stripe_amount_ledger', $5)
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [fact.id, fact.checkoutSessionId, fact.amountCents, fact.occurredAt, paymentRole],
    );
    if ((inserted.rowCount ?? 0) === 1) {
      await client.query('COMMIT');
      return 'inserted';
    }
    const existing = await client.query<{ amount_cents: number; checkout_session_id: string | null; payment_role: string | null }>(
      'SELECT amount_cents, checkout_session_id, payment_role FROM public.commercial_amount_facts WHERE id = $1',
      [fact.id],
    );
    const row = existing.rows[0];
    if (!row || row.amount_cents !== fact.amountCents) throw new VerifiedChargeConflict();
    if (row.payment_role && paymentRole && row.payment_role !== paymentRole) throw new VerifiedChargeConflict();
    if (row.payment_role === 'subscription_renewal' && fact.checkoutSessionId) throw new VerifiedChargeConflict();
    if (row.checkout_session_id && fact.checkoutSessionId && row.checkout_session_id !== fact.checkoutSessionId) {
      throw new VerifiedChargeConflict();
    }
    if (!row.checkout_session_id && fact.checkoutSessionId && row.payment_role !== 'subscription_renewal') {
      const filled = await client.query(
        `UPDATE public.commercial_amount_facts
         SET checkout_session_id = $2
         WHERE id = $1 AND checkout_session_id IS NULL AND payment_role IS DISTINCT FROM 'subscription_renewal'
         RETURNING id`,
        [fact.id, fact.checkoutSessionId],
      );
      if ((filled.rowCount ?? 0) !== 1) {
        const again = await client.query<{ amount_cents: number; checkout_session_id: string | null; payment_role: string | null }>(
          'SELECT amount_cents, checkout_session_id, payment_role FROM public.commercial_amount_facts WHERE id = $1',
          [fact.id],
        );
        const current = again.rows[0];
        if (!current || current.amount_cents !== fact.amountCents || current.checkout_session_id !== fact.checkoutSessionId || current.payment_role === 'subscription_renewal') {
          throw new VerifiedChargeConflict();
        }
      }
    }
    await client.query('COMMIT');
    return 'duplicate';
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
