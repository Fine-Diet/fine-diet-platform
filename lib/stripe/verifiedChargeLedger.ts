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
  FINE_DIET_SUPAVISOR_HOST,
  fineDietProjectRef,
  isOperationalCommercialEnvironment,
} from '@/lib/commercial/store/operationalTarget';

const PRODUCTION_PROJECT_REF = 'tssvlflebugqhtogqdfs';
const STAGING_PROJECT_REF = 'kifelefcrypszqmelokc';

/**
 * Default off. Production, preview, and live mode cannot turn it on.
 * A disposable local test or the staging project can opt in with
 * FD_VERIFIED_CHARGE_LEDGER=on while the deployment is not live.
 * The caller must return before any provider read or database connection
 * when this is false, so a disabled writer cannot block fulfillment.
 */
export function verifiedChargeLedgerEnabled(
  livemode: boolean,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (livemode) return false;
  if (env.FD_VERIFIED_CHARGE_LEDGER?.trim() !== 'on') return false;
  if (env.NODE_ENV === 'production' || env.VERCEL_ENV?.trim() === 'production') return false;
  if (isOperationalCommercialEnvironment(env) && fineDietProjectRef(env) !== STAGING_PROJECT_REF) return false;
  return true;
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
  /** Another invoice on this subscription has a proven positive captured charge. */
  captured: boolean;
  /** Another invoice may hold captured cash, but that charge is not proven yet. */
  unproven: boolean;
}

export type InvoiceChargeRole = 'subscription_initial' | 'subscription_first_after_trial' | 'subscription_renewal';

export type SubscriptionInvoicePlan =
  | { outcome: 'ready'; reason: 'ineligible' | 'ambiguous' | 'conflict' }
  | { outcome: 'retry' }
  | { outcome: 'store'; role: InvoiceChargeRole; paymentIntentId: string | null; chargeId: string | null };

function unique(values: string[]): string[] {
  return values.filter((value, index) => values.indexOf(value) === index);
}

/**
 * Classifies one subscription invoice after the provider objects are already
 * proven. It does not read an API and it does not treat the invoice total,
 * the customer, or the subscription's latest invoice as the captured charge.
 * A renewal is planned without a checkout session. The 30-day cohort function
 * is unchanged; a payment_role column is still required before unlinked cash
 * can be stored beside renewal cash.
 */
export function planSubscriptionInvoiceCharge(input: {
  billingReason: string | null;
  paymentsComplete: boolean;
  payments: InvoicePaymentProof[];
  historyComplete: boolean;
  earlier: EarlierInvoiceProof;
}): SubscriptionInvoicePlan {
  if (!input.paymentsComplete || !input.historyComplete || input.earlier.unproven) return { outcome: 'retry' };
  const paid = input.payments.filter((payment) => payment.status === 'paid');
  const intents = unique(paid.filter((payment) => payment.type === 'payment_intent' && payment.paymentIntentId).map((payment) => payment.paymentIntentId as string));
  const bareCharges = unique(paid.filter((payment) => payment.type === 'charge' && payment.chargeId).map((payment) => payment.chargeId as string));
  const recordsOnly = paid.some((payment) => payment.type === 'payment_record') && intents.length === 0 && bareCharges.length === 0;
  if (recordsOnly) return { outcome: 'ready', reason: 'ineligible' };
  if (intents.length > 1 || bareCharges.length > 1 || (intents.length > 0 && bareCharges.length > 0)) {
    return { outcome: 'ready', reason: 'ambiguous' };
  }
  if (intents.length === 0 && bareCharges.length === 0) return { outcome: 'ready', reason: 'ineligible' };
  const link = intents.length === 1
    ? { paymentIntentId: intents[0], chargeId: null }
    : { paymentIntentId: null, chargeId: bareCharges[0] };
  if (input.billingReason === 'subscription_create') {
    if (input.earlier.captured) return { outcome: 'ready', reason: 'conflict' };
    return { outcome: 'store', role: 'subscription_initial', ...link };
  }
  if (input.billingReason === 'subscription_cycle') {
    return {
      outcome: 'store',
      role: input.earlier.captured ? 'subscription_renewal' : 'subscription_first_after_trial',
      ...link,
    };
  }
  return { outcome: 'ready', reason: 'ineligible' };
}

/** Renewal cash keeps a null checkout session so it cannot count as a new acquired customer. */
export function invoiceCheckoutSession(role: InvoiceChargeRole, checkoutSessionId: string | null): string | null {
  if (role === 'subscription_renewal') return null;
  return checkoutSessionId;
}

function operationalSsl(host: string): { rejectUnauthorized: true; ca: string; servername: string } {
  const direct = /^db\.[a-z0-9]+\.supabase\.co$/.test(host);
  const pooler = host === FINE_DIET_SUPAVISOR_HOST;
  if (!direct && !pooler) {
    throw new Error('Verified charge facts refuse an untrusted SQL endpoint. Nothing was written.');
  }
  const configured = process.env.SUPABASE_DB_SSL_CERT?.trim();
  const bundled = path.resolve(process.cwd(), 'certs/supabase-root-2021.crt');
  const caPath = configured && existsSync(configured) ? configured : existsSync(bundled) ? bundled : '';
  if (!caPath) {
    throw new Error('Verified charge facts have no Supabase root to verify. Nothing was written.');
  }
  return { rejectUnauthorized: true, ca: readFileSync(caPath, 'utf8'), servername: host };
}

function ledgerConfig() {
  if (isOperationalCommercialEnvironment()) {
    const target = assertOperationalFineDietTarget();
    if (target.projectRef === PRODUCTION_PROJECT_REF) {
      throw new Error('Verified charge facts are refused on the production project.');
    }
    return {
      host: target.sqlHost,
      user: target.role,
      database: target.database,
      password: target.password,
      port: target.port,
      ssl: operationalSsl(target.sqlHost),
    };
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

function getPool(): Pool {
  if (!pool) pool = new Pool({ ...ledgerConfig(), max: 2 });
  return pool;
}

export async function closeVerifiedChargePool(): Promise<void> {
  if (!pool) return;
  const current = pool;
  pool = null;
  await current.end();
}

/**
 * Inserts one captured charge. A repeated id does not add a second row.
 * A missing checkout session can be filled later. A different amount, or a
 * different non-null checkout session, is a conflict: the first fact stays
 * and the statement rolls back.
 */
export async function insertVerifiedChargeFact(fact: VerifiedChargeFact, livemode = false): Promise<'inserted' | 'duplicate'> {
  if (!verifiedChargeLedgerEnabled(livemode)) {
    throw new Error('Verified charge ledger is disabled. Nothing was written.');
  }
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query(
      `INSERT INTO public.commercial_amount_facts (
         id, stripe_object_id, checkout_session_id, kind, amount_cents, currency, occurred_at, source
       ) VALUES ($1, $1, $2, 'charge', $3, 'usd', $4, 'stripe_amount_ledger')
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [fact.id, fact.checkoutSessionId, fact.amountCents, fact.occurredAt],
    );
    if ((inserted.rowCount ?? 0) === 1) {
      await client.query('COMMIT');
      return 'inserted';
    }
    const existing = await client.query<{ amount_cents: number; checkout_session_id: string | null }>(
      'SELECT amount_cents, checkout_session_id FROM public.commercial_amount_facts WHERE id = $1',
      [fact.id],
    );
    const row = existing.rows[0];
    if (!row || row.amount_cents !== fact.amountCents) throw new VerifiedChargeConflict();
    if (row.checkout_session_id && fact.checkoutSessionId && row.checkout_session_id !== fact.checkoutSessionId) {
      throw new VerifiedChargeConflict();
    }
    if (!row.checkout_session_id && fact.checkoutSessionId) {
      const filled = await client.query(
        `UPDATE public.commercial_amount_facts
         SET checkout_session_id = $2
         WHERE id = $1 AND checkout_session_id IS NULL
         RETURNING id`,
        [fact.id, fact.checkoutSessionId],
      );
      if ((filled.rowCount ?? 0) !== 1) {
        const again = await client.query<{ amount_cents: number; checkout_session_id: string | null }>(
          'SELECT amount_cents, checkout_session_id FROM public.commercial_amount_facts WHERE id = $1',
          [fact.id],
        );
        const current = again.rows[0];
        if (!current || current.amount_cents !== fact.amountCents || current.checkout_session_id !== fact.checkoutSessionId) {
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
