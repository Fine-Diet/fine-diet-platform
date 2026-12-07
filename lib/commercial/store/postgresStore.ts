import { existsSync, readFileSync } from 'fs';
import path from 'path';

import { Pool, type PoolClient } from 'pg';

import { createEmptyOperationalState, createFixtureState } from '@/lib/commercial/fixtures';
import {
  assertOperationalFineDietTarget,
  isOperationalCommercialEnvironment,
} from '@/lib/commercial/store/operationalTarget';
import {
  assertDisposablePostgresHost,
  assertSafeCommercialState,
  COMMERCIAL_TABLES,
  fixtureInitializationAllowed,
} from '@/lib/commercial/store/safety';
import type {
  AgreementVersion,
  AuditEvent,
  AutomationSpec,
  CommercialOffer,
  CommercialState,
  CostLine,
  KpiTarget,
  PartnerRecord,
  PartnerResource,
  PriceVersion,
  RenewalFact,
  SalesCustomer,
  SignoffRecord,
  SubscriptionCount,
} from '@/lib/commercial/types';
import type { AssessmentObservation, LandingPageRecord, PageViewFact } from '@/lib/commercial/traffic';
import type { AmountFact, CheckoutFact } from '@/lib/commercial/reconciliation';

let pool: Pool | null = null;

export function postgresStoreConfigured(): boolean {
  return Boolean(process.env.COMMERCIAL_PGHOST?.trim());
}

function connectionConfig() {
  if (isOperationalCommercialEnvironment()) {
    const target = assertOperationalFineDietTarget();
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
  if (!user || !database) {
    throw new Error('Commercial Postgres user and database are required for a local store.');
  }
  return { host, user, database, password };
}

/**
 * Supabase presents a private root. Node's default trust store rejects that
 * chain, and a rejected read must not be papered over by disabling verification.
 * The public Supabase root is used only for a `*.supabase.co` host.
 */
function operationalSsl(host: string): { rejectUnauthorized: true; ca?: string } {
  if (!host.endsWith('.supabase.co')) return { rejectUnauthorized: true };
  const configured = process.env.SUPABASE_DB_SSL_CERT?.trim();
  const bundled = path.resolve(process.cwd(), 'certs/supabase-root-2021.crt');
  const caPath = configured && existsSync(configured) ? configured : existsSync(bundled) ? bundled : '';
  if (!caPath) return { rejectUnauthorized: true };
  return { rejectUnauthorized: true, ca: readFileSync(caPath, 'utf8') };
}

function storedPersistence(): 'local_postgres' | 'fine_diet' {
  return isOperationalCommercialEnvironment() ? 'fine_diet' : 'local_postgres';
}

function getPool(): Pool {
  if (!pool) {
    const config = connectionConfig();
    pool = new Pool({ ...config, max: 4 });
  }
  return pool;
}

/** Test helper. The next call opens a new pool from the current environment. */
export async function closeCommercialPostgresPool(): Promise<void> {
  if (!pool) return;
  const current = pool;
  pool = null;
  await current.end();
}

export const postgresStore = {
  get kind(): 'local_postgres' | 'fine_diet' {
    return storedPersistence();
  },
  hostedDatabaseWrite: false as const,
  async load(): Promise<CommercialState> {
    const client = await getPool().connect();
    try {
      await assertSchema(client);
      return await readDraft(client);
    } finally {
      client.release();
    }
  },
  async update<T extends { ok: boolean }>(change: (draft: CommercialState) => T): Promise<T> {
    const client = await getPool().connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await assertSchema(client);
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('fine-diet-commercial-store'))`);
      await lockCommercialTables(client);
      const draft = await readDraft(client);
      const result = change(draft);
      if (result.ok) {
        draft.persistence = storedPersistence();
        draft.productionWrite = false;
        draft.liveActivationAuthorized = false;
        assertSafeCommercialState(draft);
        await replaceState(client, draft);
      }
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  },
  async save(next: CommercialState): Promise<void> {
    if (isOperationalCommercialEnvironment()) {
      throw new Error(
        'Fixture initialization is refused in an operational environment. Nothing was overwritten.',
      );
    }
    const copy = structuredClone(next);
    copy.persistence = 'local_postgres';
    copy.productionWrite = false;
    copy.liveActivationAuthorized = false;
    assertSafeCommercialState(copy);
    const client = await getPool().connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      await assertSchema(client);
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('fine-diet-commercial-store'))`);
      await lockCommercialTables(client);
      await assertFixtureTargetIsEmpty(client);
      await replaceState(client, copy);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  },
};

async function lockCommercialTables(client: PoolClient): Promise<void> {
  await client.query(
    `LOCK TABLE ${COMMERCIAL_TABLES.map((table) => `public.${table}`).join(', ')} IN SHARE ROW EXCLUSIVE MODE`,
  );
}

async function commercialTablesAreEmpty(client: PoolClient): Promise<boolean> {
  const present = COMMERCIAL_TABLES.map((table) => `EXISTS (SELECT 1 FROM public.${table})`).join(' OR ');
  const found = await client.query<{ present: boolean }>(`SELECT (${present}) AS present`);
  return !found.rows[0]?.present;
}

/** Fixture initialization is a write into an empty database. A later edit uses `update`. */
async function assertFixtureTargetIsEmpty(client: PoolClient): Promise<void> {
  if (!fixtureInitializationAllowed([await commercialTablesAreEmpty(client) ? 0 : 1])) {
    throw new Error(
      'Fixture initialization will not overwrite stored facts or audit history. Nothing was overwritten.',
    );
  }
}

async function readDraft(client: PoolClient): Promise<CommercialState> {
  if (await commercialTablesAreEmpty(client)) {
    if (isOperationalCommercialEnvironment()) {
      const empty = createEmptyOperationalState();
      assertSafeCommercialState(empty);
      return empty;
    }
    const fixture = createFixtureState();
    fixture.persistence = 'local_postgres';
    assertSafeCommercialState(fixture);
    return fixture;
  }
  const state = await readState(client);
  assertSafeCommercialState(state);
  return state;
}

async function assertSchema(client: PoolClient): Promise<void> {
  const found = await client.query<{ name: string | null }>(
    `SELECT to_regclass('public.commercial_offers') AS name`,
  );
  if (!found.rows[0]?.name) {
    throw new Error(
      'Commercial tables are not installed on this disposable database. No local JSON file was used.',
    );
  }
  const facts = await client.query<{ name: string | null }>(
    `SELECT to_regclass('public.commercial_renewal_facts') AS name`,
  );
  if (!facts.rows[0]?.name) {
    throw new Error(
      'Operational fact tables are not installed. Apply 003 after 001 on the disposable database. No local JSON file was used.',
    );
  }
}

async function readState(client: PoolClient): Promise<CommercialState> {
  const offers = await client.query<OfferRow>(
    `SELECT id, offer_key, name, category, acceptance, deployment, channel_available, waitlist_only, created_at
     FROM public.commercial_offers ORDER BY name`,
  );
  const prices = await client.query<PriceRow>(
    `SELECT id, offer_id, version, name, interval, term_months, amount_cents, trial_days, classification,
            effective_from, effective_to, created_at
     FROM public.commercial_price_versions`,
  );
  const targets = await client.query<TargetRow>(
    `SELECT id, offer_id, label, comparator, low, high, unit, actual, actual_source FROM public.commercial_kpi_targets`,
  );
  const checkouts = await client.query<CheckoutRow>(
    `SELECT id, session_id, event_type, occurred_at, offer_key, price_option_key, acquisition_source, access_channel, placement, journey
     FROM public.commercial_checkout_facts`,
  );
  const amounts = await client.query<AmountRow>(
    `SELECT id, stripe_object_id, checkout_session_id, kind, amount_cents, occurred_at FROM public.commercial_amount_facts`,
  );
  const views = await client.query<ViewRow>(
    `SELECT id, route, occurred_at, acquisition_source, access_channel FROM public.commercial_page_views`,
  );
  const landings = await client.query<LandingRow>(
    `SELECT id, route, version, classification, publication, offer_key, primary_cta, objective, waitlist_only
     FROM public.commercial_landings`,
  );
  const assessments = await client.query<AssessmentRow>(
    `SELECT id, occurred_at, status, question_index, version FROM public.commercial_assessment_observations`,
  );
  const partners = await client.query<PartnerRow>(
    `SELECT id, display_name, kind, partnership, onboarding, auth_user_id FROM public.commercial_partners`,
  );
  const agreements = await client.query<AgreementRow>(
    `SELECT id, partner_id, title, version, status, effective_from, effective_to, body, created_at FROM public.commercial_agreements`,
  );
  const signoffs = await client.query<SignoffRow>(
    `SELECT id, agreement_version_id, actor_id, signed_at, document_sha256, note FROM public.commercial_signoffs`,
  );
  const resources = await client.query<ResourceRow>(
    `SELECT id, partner_id, title, kind FROM public.commercial_resources`,
  );
  const automations = await client.query<AutomationRow>(
    `SELECT id, key, label, idempotency_key FROM public.commercial_automation_specs`,
  );
  const customers = await client.query<CustomerRow>(
    `SELECT id, display_name, person_status, entitlement_keys, offer_instance_status, acquisition_source FROM public.commercial_customers`,
  );
  const subscriptions = await client.query<SubscriptionRow>(
    `SELECT id, status, count FROM public.commercial_subscription_counts`,
  );
  const costs = await client.query<CostRow>(`SELECT id, kind, note FROM public.commercial_cost_lines`);
  const renewals = await client.query<RenewalRow>(
    `SELECT id, offer_key, term_started_at, renewed FROM public.commercial_renewal_facts`,
  );
  const audit = await client.query<AuditRow>(
    `SELECT id, at, actor, action, detail FROM public.commercial_audit ORDER BY at`,
  );

  const pricesByOffer = group(prices.rows, (row) => row.offer_id);
  const targetsByOffer = group(targets.rows, (row) => row.offer_id);
  const state: CommercialState = {
    persistence: storedPersistence(),
    productionWrite: false,
    liveActivationAuthorized: false,
    reportingZone: 'America/Chicago',
    offers: offers.rows.map((row) => offerFrom(row, pricesByOffer.get(row.id) ?? [], targetsByOffer.get(row.id) ?? [])),
    checkouts: checkouts.rows.map(checkoutFrom),
    amounts: amounts.rows.map(amountFrom),
    pageViews: views.rows.map(viewFrom),
    landings: landings.rows.map(landingFrom),
    assessments: assessments.rows.map(assessmentFrom),
    partners: partners.rows.map(partnerFrom),
    agreements: agreements.rows.map(agreementFrom),
    signoffs: signoffs.rows.map(signoffFrom),
    resources: resources.rows.map(resourceFrom),
    automations: automations.rows.map(automationFrom),
    customers: customers.rows.map(customerFrom),
    subscriptions: subscriptions.rows.map(subscriptionFrom),
    costs: costs.rows.map(costFrom),
    renewals: renewals.rows.map(renewalFrom),
    audit: audit.rows.map(auditFrom),
  };
  return state;
}

async function replaceState(client: PoolClient, state: CommercialState): Promise<void> {
  for (const table of COMMERCIAL_TABLES) {
    await client.query(`DELETE FROM public.${table}`);
  }
  for (const offer of state.offers) {
    await client.query(
      `INSERT INTO public.commercial_offers (
         id, offer_key, name, category, acceptance, deployment, channel_available, waitlist_only, live_activation_authorized, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9)`,
      [
        offer.id,
        offer.offerKey,
        offer.name,
        offer.category,
        offer.acceptance,
        offer.deployment,
        offer.channelAvailable,
        offer.waitlistOnly,
        offer.createdAt,
      ],
    );
    for (const price of offer.prices) {
      await client.query(
        `INSERT INTO public.commercial_price_versions (
           id, offer_id, version, name, interval, term_months, amount_cents, trial_days, currency, classification,
           includes_baseline, baseline_during_trial, stripe_price_id, activation_authorized, effective_from, effective_to, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'usd',$9,TRUE,FALSE,NULL,FALSE,$10,$11,$12)`,
        [
          price.id,
          offer.id,
          price.version,
          price.name,
          price.interval,
          price.termMonths,
          price.amountCents,
          price.trialDays,
          price.classification,
          price.effectiveFrom,
          price.effectiveTo,
          price.createdAt,
        ],
      );
    }
    for (const target of offer.targets) {
      await client.query(
        `INSERT INTO public.commercial_kpi_targets (id, offer_id, label, comparator, low, high, unit, actual, actual_source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,NULL)`,
        [target.id, offer.id, target.label, target.comparator, target.low, target.high, target.unit],
      );
    }
  }
  for (const partner of state.partners) {
    await client.query(
      `INSERT INTO public.commercial_partners (id, display_name, kind, partnership, onboarding, auth_user_id)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [partner.id, partner.displayName, partner.kind, partner.partnership, partner.onboarding, partner.authUserId],
    );
  }
  for (const agreement of state.agreements) {
    await client.query(
      `INSERT INTO public.commercial_agreements (
         id, partner_id, title, version, status, effective_from, effective_to, body, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        agreement.id,
        agreement.partnerId,
        agreement.title,
        agreement.version,
        agreement.status,
        agreement.effectiveFrom,
        agreement.effectiveTo,
        agreement.body,
        agreement.createdAt,
      ],
    );
  }
  for (const signoff of state.signoffs) {
    await client.query(
      `INSERT INTO public.commercial_signoffs (id, agreement_version_id, actor_id, signed_at, document_sha256, method, note)
       VALUES ($1,$2,$3,$4,$5,'recorded_acknowledgement',$6)`,
      [signoff.id, signoff.agreementVersionId, signoff.actorId, signoff.signedAt, signoff.documentSha256, signoff.note],
    );
  }
  for (const resource of state.resources) {
    await client.query(
      `INSERT INTO public.commercial_resources (id, partner_id, title, kind) VALUES ($1,$2,$3,$4)`,
      [resource.id, resource.partnerId, resource.title, resource.kind],
    );
  }
  for (const automation of state.automations) {
    await client.query(
      `INSERT INTO public.commercial_automation_specs (id, key, label, status, delivery, idempotency_key)
       VALUES ($1,$2,$3,'not_sent','disabled_this_milestone',$4)`,
      [automation.id, automation.key, automation.label, automation.idempotencyKey],
    );
  }
  for (const row of state.checkouts) {
    await client.query(
      `INSERT INTO public.commercial_checkout_facts (
         id, session_id, event_type, occurred_at, offer_key, price_option_key, acquisition_source, access_channel, placement, journey
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        row.id,
        row.sessionId,
        row.eventType,
        row.occurredAt,
        row.offerKey,
        row.priceOptionKey,
        row.acquisitionSource,
        row.accessChannel,
        row.placement,
        row.journey,
      ],
    );
  }
  for (const row of state.amounts) {
    await client.query(
      `INSERT INTO public.commercial_amount_facts (
         id, stripe_object_id, checkout_session_id, kind, amount_cents, currency, occurred_at, source
       ) VALUES ($1,$2,$3,$4,$5,'usd',$6,'stripe_amount_ledger')`,
      [row.id, row.stripeObjectId, row.checkoutSessionId, row.kind, row.amountCents, row.occurredAt],
    );
  }
  for (const row of state.pageViews) {
    await client.query(
      `INSERT INTO public.commercial_page_views (id, route, occurred_at, acquisition_source, access_channel)
       VALUES ($1,$2,$3,$4,$5)`,
      [row.id, row.route, row.occurredAt, row.acquisitionSource, row.accessChannel],
    );
  }
  for (const row of state.landings) {
    await client.query(
      `INSERT INTO public.commercial_landings (
         id, route, version, classification, publication, offer_key, primary_cta, objective, waitlist_only
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        row.id,
        row.route,
        row.version,
        row.classification,
        row.publication,
        row.offerKey,
        row.primaryCta,
        row.objective,
        row.waitlistOnly,
      ],
    );
  }
  for (const row of state.assessments) {
    await client.query(
      `INSERT INTO public.commercial_assessment_observations (id, occurred_at, status, question_index, version)
       VALUES ($1,$2,$3,$4,$5)`,
      [row.id, row.occurredAt, row.status, row.questionIndex, row.version],
    );
  }
  for (const row of state.customers) {
    await client.query(
      `INSERT INTO public.commercial_customers (
         id, display_name, person_status, entitlement_keys, offer_instance_status, acquisition_source
       ) VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        row.id,
        row.displayName,
        row.personStatus,
        JSON.stringify(row.entitlementKeys),
        row.offerInstanceStatus,
        row.acquisitionSource,
      ],
    );
  }
  for (const row of state.subscriptions) {
    await client.query(
      `INSERT INTO public.commercial_subscription_counts (id, status, count, source) VALUES ($1,$2,$3,$4)`,
      [row.id, row.status, row.count, row.source],
    );
  }
  for (const row of state.costs) {
    await client.query(
      `INSERT INTO public.commercial_cost_lines (id, kind, amount_cents, source, note) VALUES ($1,$2,NULL,'not_stored',$3)`,
      [row.id, row.kind, row.note],
    );
  }
  for (const row of state.renewals) {
    await client.query(
      `INSERT INTO public.commercial_renewal_facts (id, offer_key, term_started_at, renewed, source)
       VALUES ($1,$2,$3,$4,'stored_renewal_fact')`,
      [row.id, row.offerKey, row.termStartedAt, row.renewed],
    );
  }
  for (const row of state.audit) {
    await client.query(
      `INSERT INTO public.commercial_audit (id, at, actor, action, detail) VALUES ($1,$2,$3,$4,$5)`,
      [row.id, row.at, row.actor, row.action, row.detail],
    );
  }
}

function group<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const list = map.get(id) ?? [];
    list.push(row);
    map.set(id, list);
  }
  return map;
}

function iso(value: Date | string | null): string | null {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function offerFrom(row: OfferRow, prices: PriceRow[], targets: TargetRow[]): CommercialOffer {
  return {
    id: row.id,
    offerKey: row.offer_key,
    name: row.name,
    category: row.category,
    acceptance: row.acceptance,
    deployment: row.deployment,
    channelAvailable: row.channel_available,
    waitlistOnly: row.waitlist_only,
    liveActivationAuthorized: false,
    createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
    prices: prices.map(priceFrom),
    targets: targets.map(targetFrom),
  };
}

function priceFrom(row: PriceRow): PriceVersion {
  return {
    id: row.id,
    offerId: row.offer_id,
    version: row.version,
    name: row.name,
    interval: row.interval,
    termMonths: row.term_months,
    amountCents: row.amount_cents,
    trialDays: row.trial_days,
    currency: 'usd',
    classification: row.classification,
    includesBaseline: true,
    baselineDuringTrial: false,
    stripePriceId: null,
    effectiveFrom: iso(row.effective_from),
    effectiveTo: iso(row.effective_to),
    createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
  };
}

function targetFrom(row: TargetRow): KpiTarget {
  return {
    id: row.id,
    label: row.label,
    comparator: row.comparator,
    low: row.low == null ? null : Number(row.low),
    high: row.high == null ? null : Number(row.high),
    unit: row.unit,
    actual: null,
    actualSource: null,
  };
}

function checkoutFrom(row: CheckoutRow): CheckoutFact {
  return {
    id: row.id,
    sessionId: row.session_id,
    eventType: row.event_type,
    occurredAt: iso(row.occurred_at) ?? new Date(0).toISOString(),
    offerKey: row.offer_key,
    priceOptionKey: row.price_option_key,
    acquisitionSource: row.acquisition_source,
    accessChannel: row.access_channel,
    placement: row.placement,
    journey: row.journey,
  };
}

function amountFrom(row: AmountRow): AmountFact {
  return {
    id: row.id,
    stripeObjectId: row.stripe_object_id,
    checkoutSessionId: row.checkout_session_id,
    kind: row.kind,
    amountCents: row.amount_cents,
    currency: 'usd',
    occurredAt: iso(row.occurred_at) ?? new Date(0).toISOString(),
    source: 'stripe_amount_ledger',
  };
}

function viewFrom(row: ViewRow): PageViewFact {
  return {
    id: row.id,
    route: row.route,
    occurredAt: iso(row.occurred_at) ?? new Date(0).toISOString(),
    acquisitionSource: row.acquisition_source,
    accessChannel: row.access_channel,
  };
}

function landingFrom(row: LandingRow): LandingPageRecord {
  return {
    id: row.id,
    route: row.route,
    version: row.version,
    classification: row.classification,
    publication: row.publication,
    offerKey: row.offer_key,
    primaryCta: row.primary_cta,
    objective: row.objective,
    waitlistOnly: row.waitlist_only,
  };
}

function assessmentFrom(row: AssessmentRow): AssessmentObservation {
  return {
    id: row.id,
    occurredAt: iso(row.occurred_at) ?? new Date(0).toISOString(),
    status: row.status,
    questionIndex: row.question_index,
    version: row.version,
  };
}

function partnerFrom(row: PartnerRow): PartnerRecord {
  return {
    id: row.id,
    displayName: row.display_name,
    kind: row.kind,
    partnership: row.partnership,
    onboarding: row.onboarding,
    authUserId: row.auth_user_id,
    ledger: null,
  };
}

function agreementFrom(row: AgreementRow): AgreementVersion {
  return {
    id: row.id,
    partnerId: row.partner_id,
    title: row.title,
    version: row.version,
    status: row.status,
    effectiveFrom: iso(row.effective_from),
    effectiveTo: iso(row.effective_to),
    body: row.body,
    createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
  };
}

function signoffFrom(row: SignoffRow): SignoffRecord {
  return {
    id: row.id,
    agreementVersionId: row.agreement_version_id,
    actorId: row.actor_id,
    signedAt: iso(row.signed_at) ?? new Date(0).toISOString(),
    documentSha256: row.document_sha256,
    method: 'recorded_acknowledgement',
    note: row.note,
  };
}

function resourceFrom(row: ResourceRow): PartnerResource {
  return { id: row.id, partnerId: row.partner_id, title: row.title, kind: row.kind };
}

function automationFrom(row: AutomationRow): AutomationSpec {
  return {
    id: row.id,
    key: row.key,
    label: row.label,
    status: 'not_sent',
    delivery: 'disabled_this_milestone',
    idempotencyKey: row.idempotency_key,
  };
}

function customerFrom(row: CustomerRow): SalesCustomer {
  let keys: string[] = [];
  try {
    const parsed = JSON.parse(row.entitlement_keys) as unknown;
    if (Array.isArray(parsed)) keys = parsed.filter((item): item is string => typeof item === 'string');
  } catch {
    keys = [];
  }
  return {
    id: row.id,
    displayName: row.display_name,
    personStatus: row.person_status,
    entitlementKeys: keys,
    offerInstanceStatus: row.offer_instance_status,
    acquisitionSource: row.acquisition_source,
  };
}

function subscriptionFrom(row: SubscriptionRow): SubscriptionCount {
  return { id: row.id, status: row.status, count: row.count, source: 'synthetic_stripe_offer_instances' };
}

function costFrom(row: CostRow): CostLine {
  return { id: row.id, kind: row.kind, amountCents: null, source: 'not_stored', note: row.note };
}

function renewalFrom(row: RenewalRow): RenewalFact {
  return {
    id: row.id,
    offerKey: row.offer_key,
    termStartedAt: iso(row.term_started_at) ?? new Date(0).toISOString(),
    renewed: row.renewed,
    source: 'stored_renewal_fact',
  };
}

function auditFrom(row: AuditRow): AuditEvent {
  return {
    id: row.id,
    at: iso(row.at) ?? new Date(0).toISOString(),
    actor: row.actor,
    action: row.action,
    detail: row.detail,
  };
}

interface OfferRow {
  id: string;
  offer_key: string;
  name: string;
  category: CommercialOffer['category'];
  acceptance: CommercialOffer['acceptance'];
  deployment: CommercialOffer['deployment'];
  channel_available: boolean;
  waitlist_only: boolean;
  created_at: Date;
}
interface PriceRow {
  id: string;
  offer_id: string;
  version: number;
  name: string;
  interval: PriceVersion['interval'];
  term_months: number;
  amount_cents: number;
  trial_days: number;
  classification: PriceVersion['classification'];
  effective_from: Date | null;
  effective_to: Date | null;
  created_at: Date;
}
interface TargetRow {
  id: string;
  offer_id: string;
  label: string;
  comparator: KpiTarget['comparator'];
  low: string | null;
  high: string | null;
  unit: KpiTarget['unit'];
  actual: string | null;
  actual_source: string | null;
}
interface CheckoutRow {
  id: string;
  session_id: string;
  event_type: CheckoutFact['eventType'];
  occurred_at: Date;
  offer_key: string | null;
  price_option_key: string | null;
  acquisition_source: CheckoutFact['acquisitionSource'];
  access_channel: CheckoutFact['accessChannel'];
  placement: string | null;
  journey: CheckoutFact['journey'];
}
interface AmountRow {
  id: string;
  stripe_object_id: string;
  checkout_session_id: string | null;
  kind: AmountFact['kind'];
  amount_cents: number;
  occurred_at: Date;
}
interface ViewRow {
  id: string;
  route: string;
  occurred_at: Date;
  acquisition_source: PageViewFact['acquisitionSource'];
  access_channel: PageViewFact['accessChannel'];
}
interface LandingRow {
  id: string;
  route: string;
  version: string;
  classification: LandingPageRecord['classification'];
  publication: LandingPageRecord['publication'];
  offer_key: string | null;
  primary_cta: string;
  objective: LandingPageRecord['objective'];
  waitlist_only: boolean;
}
interface AssessmentRow {
  id: string;
  occurred_at: Date;
  status: AssessmentObservation['status'];
  question_index: number | null;
  version: string;
}
interface PartnerRow {
  id: string;
  display_name: string;
  kind: PartnerRecord['kind'];
  partnership: PartnerRecord['partnership'];
  onboarding: PartnerRecord['onboarding'];
  auth_user_id: string | null;
}
interface AgreementRow {
  id: string;
  partner_id: string;
  title: string;
  version: number;
  status: AgreementVersion['status'];
  effective_from: Date | null;
  effective_to: Date | null;
  body: string;
  created_at: Date;
}
interface SignoffRow {
  id: string;
  agreement_version_id: string;
  actor_id: string;
  signed_at: Date;
  document_sha256: string;
  note: string;
}
interface ResourceRow {
  id: string;
  partner_id: string;
  title: string;
  kind: PartnerResource['kind'];
}
interface AutomationRow {
  id: string;
  key: string;
  label: string;
  idempotency_key: string;
}
interface CustomerRow {
  id: string;
  display_name: string;
  person_status: string;
  entitlement_keys: string;
  offer_instance_status: string | null;
  acquisition_source: string;
}
interface SubscriptionRow {
  id: string;
  status: SubscriptionCount['status'];
  count: number;
}
interface CostRow {
  id: string;
  kind: CostLine['kind'];
  note: string;
}
interface RenewalRow {
  id: string;
  offer_key: string;
  term_started_at: Date;
  renewed: boolean;
}
interface AuditRow {
  id: string;
  at: Date;
  actor: string;
  action: string;
  detail: string;
}
