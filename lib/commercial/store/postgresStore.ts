import { existsSync, readFileSync } from 'fs';
import path from 'path';

import { Pool, type PoolClient } from 'pg';

import { createEmptyOperationalState, createFixtureState } from '@/lib/commercial/fixtures';
import { calendarDayFromDriver } from '@/lib/commercial/reportingPeriod';
import {
  assertOperationalFineDietTarget,
  FINE_DIET_SUPAVISOR_HOST,
  isOperationalCommercialEnvironment,
} from '@/lib/commercial/store/operationalTarget';
import { planScopedCommercialWrite, type ScopedChange, type ScopedTable } from '@/lib/commercial/store/scopedWrite';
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
 * The same public root verifies the direct host and the verified Supavisor host.
 * `servername` is the exact hostname we dialed, so a certificate for another
 * name does not match.
 */
function operationalSsl(host: string): { rejectUnauthorized: true; ca: string; servername: string } {
  const direct = /^db\.[a-z0-9]+\.supabase\.co$/.test(host);
  const pooler = host === FINE_DIET_SUPAVISOR_HOST;
  if (!direct && !pooler) {
    throw new Error('Commercial persistence refuses an untrusted SQL endpoint. Nothing was written.');
  }
  const configured = process.env.SUPABASE_DB_SSL_CERT?.trim();
  const bundled = path.resolve(process.cwd(), 'certs/supabase-root-2021.crt');
  const caPath = configured && existsSync(configured) ? configured : existsSync(bundled) ? bundled : '';
  if (!caPath) {
    throw new Error('Commercial persistence has no Supabase root to verify. Nothing was written.');
  }
  return { rejectUnauthorized: true, ca: readFileSync(caPath, 'utf8'), servername: host };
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

/** Read-only query on the operational Fine Diet connection. It does not open a socket until the target checks pass. */
export async function queryOperational<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  assertOperationalFineDietTarget();
  const client = await getPool().connect();
  try {
    const result = await client.query(sql, params);
    return result.rows as T[];
  } finally {
    client.release();
  }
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
      const previous = structuredClone(draft);
      const result = change(draft);
      if (result.ok) {
        draft.persistence = storedPersistence();
        draft.productionWrite = false;
        draft.liveActivationAuthorized = false;
        assertSafeCommercialState(draft);
        await applyScopedState(client, previous, draft);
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
  const mutable = COMMERCIAL_TABLES.filter((table) => table !== 'commercial_audit');
  await client.query(
    `LOCK TABLE ${mutable.map((table) => `public.${table}`).join(', ')} IN SHARE ROW EXCLUSIVE MODE`,
  );
  // Append-only audit grants INSERT, not UPDATE, DELETE, or TRUNCATE.
  // SHARE ROW EXCLUSIVE asks for one of those. ROW EXCLUSIVE is the insert lock
  // and still conflicts with truncate and schema changes.
  await client.query('LOCK TABLE public.commercial_audit IN ROW EXCLUSIVE MODE');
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
    `SELECT id, offer_id, version, name, interval, billing_shape, package_keys, term_months, amount_cents, trial_days, classification,
            effective_from, effective_to, created_at
     FROM public.commercial_price_versions`,
  );
  const targets = await client.query<TargetRow>(
    `SELECT id, offer_id, version, label, comparator, low, high, unit, actual, actual_source FROM public.commercial_kpi_targets`,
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
    `SELECT id, display_name, kind, partnership, onboarding, assigned_offer_key, auth_user_id FROM public.commercial_partners`,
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
  const costs = await client.query<CostRow>(
    `SELECT id, kind, amount_cents, source, note, entered_by, effective_on
     FROM public.commercial_cost_lines
     ORDER BY effective_on NULLS LAST, id`,
  );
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

async function applyScopedState(
  client: PoolClient,
  previous: CommercialState,
  next: CommercialState,
): Promise<void> {
  const plan = planScopedCommercialWrite(previous, next);
  for (const change of plan) {
    if (change.table === 'commercial_audit') {
      if (change.action !== 'insert') {
        throw new Error('Commercial audit history cannot be rewritten. Nothing was overwritten.');
      }
      const row = requireRow(next.audit, change.id, 'audit');
      await queryOne(
        client,
        `INSERT INTO public.commercial_audit (id, at, actor, action, detail) VALUES ($1,$2,$3,$4,$5)`,
        [row.id, row.at, row.actor, row.action, row.detail],
        `Audit ${change.id} was not inserted.`,
      );
      continue;
    }
    if (change.action === 'delete') {
      await deleteScoped(client, change.table, change.id);
      continue;
    }
    await writeScoped(client, change, next);
  }
}

async function deleteScoped(client: PoolClient, table: Exclude<ScopedTable, 'commercial_audit'>, id: string): Promise<void> {
  const sql: Record<Exclude<ScopedTable, 'commercial_audit'>, string> = {
    commercial_offers: 'DELETE FROM public.commercial_offers WHERE id = $1',
    commercial_partners: 'DELETE FROM public.commercial_partners WHERE id = $1',
    commercial_agreements: 'DELETE FROM public.commercial_agreements WHERE id = $1',
    commercial_price_versions: 'DELETE FROM public.commercial_price_versions WHERE id = $1',
    commercial_kpi_targets: 'DELETE FROM public.commercial_kpi_targets WHERE id = $1',
    commercial_signoffs: 'DELETE FROM public.commercial_signoffs WHERE id = $1',
    commercial_resources: 'DELETE FROM public.commercial_resources WHERE id = $1',
    commercial_automation_specs: 'DELETE FROM public.commercial_automation_specs WHERE id = $1',
    commercial_checkout_facts: 'DELETE FROM public.commercial_checkout_facts WHERE id = $1',
    commercial_amount_facts: 'DELETE FROM public.commercial_amount_facts WHERE id = $1',
    commercial_page_views: 'DELETE FROM public.commercial_page_views WHERE id = $1',
    commercial_landings: 'DELETE FROM public.commercial_landings WHERE id = $1',
    commercial_assessment_observations: 'DELETE FROM public.commercial_assessment_observations WHERE id = $1',
    commercial_customers: 'DELETE FROM public.commercial_customers WHERE id = $1',
    commercial_subscription_counts: 'DELETE FROM public.commercial_subscription_counts WHERE id = $1',
    commercial_cost_lines: 'DELETE FROM public.commercial_cost_lines WHERE id = $1',
    commercial_renewal_facts: 'DELETE FROM public.commercial_renewal_facts WHERE id = $1',
  };
  await queryOne(client, sql[table], [id], `${table} ${id} was not removed.`);
}

async function writeScoped(client: PoolClient, change: ScopedChange, state: CommercialState): Promise<void> {
  const mode = change.action === 'insert' ? 'insert' : 'update';
  switch (change.table) {
    case 'commercial_offers':
      return writeOffer(client, requireRow(state.offers, change.id, 'offer'), mode);
    case 'commercial_price_versions':
      return writePrice(client, requirePrice(state, change.id), mode);
    case 'commercial_kpi_targets':
      return writeTarget(client, requireTarget(state, change.id), mode);
    case 'commercial_partners':
      return writePartner(client, requireRow(state.partners, change.id, 'partner'), mode);
    case 'commercial_agreements':
      return writeAgreement(client, requireRow(state.agreements, change.id, 'agreement'), mode);
    case 'commercial_signoffs':
      return writeSignoff(client, requireRow(state.signoffs, change.id, 'signoff'), mode);
    case 'commercial_resources':
      return writeResource(client, requireRow(state.resources, change.id, 'resource'), mode);
    case 'commercial_automation_specs':
      return writeAutomation(client, requireRow(state.automations, change.id, 'automation'), mode);
    case 'commercial_checkout_facts':
      return writeCheckout(client, requireRow(state.checkouts, change.id, 'checkout'), mode);
    case 'commercial_amount_facts':
      return writeAmount(client, requireRow(state.amounts, change.id, 'amount'), mode);
    case 'commercial_page_views':
      return writePageView(client, requireRow(state.pageViews, change.id, 'page view'), mode);
    case 'commercial_landings':
      return writeLanding(client, requireRow(state.landings, change.id, 'landing'), mode);
    case 'commercial_assessment_observations':
      return writeAssessment(client, requireRow(state.assessments, change.id, 'assessment'), mode);
    case 'commercial_customers':
      return writeCustomer(client, requireRow(state.customers, change.id, 'customer'), mode);
    case 'commercial_subscription_counts':
      return writeSubscription(client, requireRow(state.subscriptions, change.id, 'subscription'), mode);
    case 'commercial_cost_lines':
      return writeCost(client, requireRow(state.costs, change.id, 'cost'), mode);
    case 'commercial_renewal_facts':
      return writeRenewal(client, requireRow(state.renewals, change.id, 'renewal'), mode);
    case 'commercial_audit':
      throw new Error('Commercial audit history cannot be rewritten. Nothing was overwritten.');
    default: {
      const unexpected: never = change.table;
      throw new Error(`Commercial table ${unexpected} is not writable. Nothing was overwritten.`);
    }
  }
}

async function writeOffer(client: PoolClient, offer: CommercialOffer, mode: 'insert' | 'update'): Promise<void> {
  const values = [
    offer.id,
    offer.offerKey,
    offer.name,
    offer.category,
    offer.acceptance,
    offer.deployment,
    offer.channelAvailable,
    offer.waitlistOnly,
    offer.createdAt,
  ];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_offers (
           id, offer_key, name, category, acceptance, deployment, channel_available, waitlist_only, live_activation_authorized, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,FALSE,$9)`
      : `UPDATE public.commercial_offers
         SET offer_key = $2, name = $3, category = $4, acceptance = $5, deployment = $6,
             channel_available = $7, waitlist_only = $8, live_activation_authorized = FALSE, created_at = $9
         WHERE id = $1`,
    values,
    `Offer ${offer.id} was not ${mode}ed.`,
  );
}

async function writePrice(client: PoolClient, price: PriceVersion, mode: 'insert' | 'update'): Promise<void> {
  const values = [
    price.id,
    price.offerId,
    price.version,
    price.name,
    price.interval,
    price.billingShape,
    price.packageKeys,
    price.termMonths,
    price.amountCents,
    price.trialDays,
    price.classification,
    price.effectiveFrom,
    price.effectiveTo,
    price.createdAt,
  ];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_price_versions (
           id, offer_id, version, name, interval, billing_shape, package_keys, term_months, amount_cents, trial_days, currency, classification,
           includes_baseline, baseline_during_trial, stripe_price_id, activation_authorized, effective_from, effective_to, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'usd',$11,TRUE,FALSE,NULL,FALSE,$12,$13,$14)`
      : `UPDATE public.commercial_price_versions
         SET offer_id = $2, version = $3, name = $4, interval = $5, billing_shape = $6, package_keys = $7,
             term_months = $8, amount_cents = $9, trial_days = $10, currency = 'usd', classification = $11,
             includes_baseline = TRUE, baseline_during_trial = FALSE, stripe_price_id = NULL, activation_authorized = FALSE,
             effective_from = $12, effective_to = $13, created_at = $14
         WHERE id = $1`,
    values,
    `Price ${price.id} was not ${mode}ed.`,
  );
}

async function writeTarget(
  client: PoolClient,
  owned: { id: string; offerId: string; target: KpiTarget },
  mode: 'insert' | 'update',
): Promise<void> {
  const values = [
    owned.target.id,
    owned.offerId,
    owned.target.version,
    owned.target.label,
    owned.target.comparator,
    owned.target.low,
    owned.target.high,
    owned.target.unit,
    owned.target.actualSource,
  ];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_kpi_targets (id, offer_id, version, label, comparator, low, high, unit, actual, actual_source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,$9)`
      : `UPDATE public.commercial_kpi_targets
         SET offer_id = $2, version = $3, label = $4, comparator = $5, low = $6, high = $7, unit = $8, actual = NULL, actual_source = $9
         WHERE id = $1`,
    values,
    `Target ${owned.id} was not ${mode}ed.`,
  );
}

async function writePartner(client: PoolClient, partner: PartnerRecord, mode: 'insert' | 'update'): Promise<void> {
  const values = [partner.id, partner.displayName, partner.kind, partner.partnership, partner.onboarding, partner.assignedOfferKey, partner.authUserId];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_partners (id, display_name, kind, partnership, onboarding, assigned_offer_key, auth_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`
      : `UPDATE public.commercial_partners
         SET display_name = $2, kind = $3, partnership = $4, onboarding = $5, assigned_offer_key = $6, auth_user_id = $7
         WHERE id = $1`,
    values,
    `Partner ${partner.id} was not ${mode}ed.`,
  );
}

async function writeAgreement(client: PoolClient, agreement: AgreementVersion, mode: 'insert' | 'update'): Promise<void> {
  const values = [
    agreement.id,
    agreement.partnerId,
    agreement.title,
    agreement.version,
    agreement.status,
    agreement.effectiveFrom,
    agreement.effectiveTo,
    agreement.body,
    agreement.createdAt,
  ];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_agreements (
           id, partner_id, title, version, status, effective_from, effective_to, body, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`
      : `UPDATE public.commercial_agreements
         SET partner_id = $2, title = $3, version = $4, status = $5, effective_from = $6,
             effective_to = $7, body = $8, created_at = $9
         WHERE id = $1`,
    values,
    `Agreement ${agreement.id} was not ${mode}ed.`,
  );
}

async function writeSignoff(client: PoolClient, signoff: SignoffRecord, mode: 'insert' | 'update'): Promise<void> {
  const values = [signoff.id, signoff.agreementVersionId, signoff.actorId, signoff.signedAt, signoff.documentSha256, signoff.note];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_signoffs (id, agreement_version_id, actor_id, signed_at, document_sha256, method, note)
         VALUES ($1,$2,$3,$4,$5,'recorded_acknowledgement',$6)`
      : `UPDATE public.commercial_signoffs
         SET agreement_version_id = $2, actor_id = $3, signed_at = $4, document_sha256 = $5,
             method = 'recorded_acknowledgement', note = $6
         WHERE id = $1`,
    values,
    `Signoff ${signoff.id} was not ${mode}ed.`,
  );
}

async function writeResource(client: PoolClient, resource: PartnerResource, mode: 'insert' | 'update'): Promise<void> {
  const values = [resource.id, resource.partnerId, resource.title, resource.kind];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_resources (id, partner_id, title, kind) VALUES ($1,$2,$3,$4)`
      : `UPDATE public.commercial_resources SET partner_id = $2, title = $3, kind = $4 WHERE id = $1`,
    values,
    `Resource ${resource.id} was not ${mode}ed.`,
  );
}

async function writeAutomation(client: PoolClient, automation: AutomationSpec, mode: 'insert' | 'update'): Promise<void> {
  const values = [automation.id, automation.key, automation.label, automation.idempotencyKey];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_automation_specs (id, key, label, status, delivery, idempotency_key)
         VALUES ($1,$2,$3,'not_sent','disabled_this_milestone',$4)`
      : `UPDATE public.commercial_automation_specs
         SET key = $2, label = $3, status = 'not_sent', delivery = 'disabled_this_milestone', idempotency_key = $4
         WHERE id = $1`,
    values,
    `Automation ${automation.id} was not ${mode}ed.`,
  );
}

async function writeCheckout(client: PoolClient, row: CommercialState['checkouts'][number], mode: 'insert' | 'update'): Promise<void> {
  const values = [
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
  ];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_checkout_facts (
           id, session_id, event_type, occurred_at, offer_key, price_option_key, acquisition_source, access_channel, placement, journey
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`
      : `UPDATE public.commercial_checkout_facts
         SET session_id = $2, event_type = $3, occurred_at = $4, offer_key = $5, price_option_key = $6,
             acquisition_source = $7, access_channel = $8, placement = $9, journey = $10
         WHERE id = $1`,
    values,
    `Checkout ${row.id} was not ${mode}ed.`,
  );
}

async function writeAmount(client: PoolClient, row: CommercialState['amounts'][number], mode: 'insert' | 'update'): Promise<void> {
  const values = [row.id, row.stripeObjectId, row.checkoutSessionId, row.kind, row.amountCents, row.occurredAt];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_amount_facts (
           id, stripe_object_id, checkout_session_id, kind, amount_cents, currency, occurred_at, source
         ) VALUES ($1,$2,$3,$4,$5,'usd',$6,'stripe_amount_ledger')`
      : `UPDATE public.commercial_amount_facts
         SET stripe_object_id = $2, checkout_session_id = $3, kind = $4, amount_cents = $5,
             currency = 'usd', occurred_at = $6, source = 'stripe_amount_ledger'
         WHERE id = $1`,
    values,
    `Amount ${row.id} was not ${mode}ed.`,
  );
}

async function writePageView(client: PoolClient, row: CommercialState['pageViews'][number], mode: 'insert' | 'update'): Promise<void> {
  const values = [row.id, row.route, row.occurredAt, row.acquisitionSource, row.accessChannel];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_page_views (id, route, occurred_at, acquisition_source, access_channel)
         VALUES ($1,$2,$3,$4,$5)`
      : `UPDATE public.commercial_page_views
         SET route = $2, occurred_at = $3, acquisition_source = $4, access_channel = $5
         WHERE id = $1`,
    values,
    `Page view ${row.id} was not ${mode}ed.`,
  );
}

async function writeLanding(client: PoolClient, row: CommercialState['landings'][number], mode: 'insert' | 'update'): Promise<void> {
  const values = [
    row.id,
    row.route,
    row.version,
    row.classification,
    row.publication,
    row.offerKey,
    row.primaryCta,
    row.objective,
    row.waitlistOnly,
  ];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_landings (
           id, route, version, classification, publication, offer_key, primary_cta, objective, waitlist_only
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`
      : `UPDATE public.commercial_landings
         SET route = $2, version = $3, classification = $4, publication = $5, offer_key = $6,
             primary_cta = $7, objective = $8, waitlist_only = $9
         WHERE id = $1`,
    values,
    `Landing ${row.id} was not ${mode}ed.`,
  );
}

async function writeAssessment(
  client: PoolClient,
  row: CommercialState['assessments'][number],
  mode: 'insert' | 'update',
): Promise<void> {
  const values = [row.id, row.occurredAt, row.status, row.questionIndex, row.version];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_assessment_observations (id, occurred_at, status, question_index, version)
         VALUES ($1,$2,$3,$4,$5)`
      : `UPDATE public.commercial_assessment_observations
         SET occurred_at = $2, status = $3, question_index = $4, version = $5
         WHERE id = $1`,
    values,
    `Assessment ${row.id} was not ${mode}ed.`,
  );
}

async function writeCustomer(client: PoolClient, row: CommercialState['customers'][number], mode: 'insert' | 'update'): Promise<void> {
  const values = [row.id, row.displayName, row.personStatus, JSON.stringify(row.entitlementKeys), row.offerInstanceStatus, row.acquisitionSource];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_customers (
           id, display_name, person_status, entitlement_keys, offer_instance_status, acquisition_source
         ) VALUES ($1,$2,$3,$4,$5,$6)`
      : `UPDATE public.commercial_customers
         SET display_name = $2, person_status = $3, entitlement_keys = $4, offer_instance_status = $5, acquisition_source = $6
         WHERE id = $1`,
    values,
    `Customer ${row.id} was not ${mode}ed.`,
  );
}

async function writeSubscription(
  client: PoolClient,
  row: CommercialState['subscriptions'][number],
  mode: 'insert' | 'update',
): Promise<void> {
  const values = [row.id, row.status, row.count, row.source];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_subscription_counts (id, status, count, source) VALUES ($1,$2,$3,$4)`
      : `UPDATE public.commercial_subscription_counts SET status = $2, count = $3, source = $4 WHERE id = $1`,
    values,
    `Subscription ${row.id} was not ${mode}ed.`,
  );
}

async function writeCost(client: PoolClient, row: CommercialState['costs'][number], mode: 'insert' | 'update'): Promise<void> {
  const governed = row.source === 'governed_input';
  const values = [row.id, row.kind, governed ? row.amountCents : null, row.source, row.note, governed ? row.enteredBy : null, row.effectiveOn];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_cost_lines (id, kind, amount_cents, source, note, entered_by, effective_on)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`
      : `UPDATE public.commercial_cost_lines
         SET kind = $2, amount_cents = $3, source = $4, note = $5, entered_by = $6, effective_on = $7
         WHERE id = $1`,
    values,
    `Cost ${row.id} was not ${mode}ed.`,
  );
}

async function writeRenewal(client: PoolClient, row: CommercialState['renewals'][number], mode: 'insert' | 'update'): Promise<void> {
  const values = [row.id, row.offerKey, row.termStartedAt, row.renewed];
  await queryOne(
    client,
    mode === 'insert'
      ? `INSERT INTO public.commercial_renewal_facts (id, offer_key, term_started_at, renewed, source)
         VALUES ($1,$2,$3,$4,'stored_renewal_fact')`
      : `UPDATE public.commercial_renewal_facts
         SET offer_key = $2, term_started_at = $3, renewed = $4, source = 'stored_renewal_fact'
         WHERE id = $1`,
    values,
    `Renewal ${row.id} was not ${mode}ed.`,
  );
}

async function queryOne(client: PoolClient, sql: string, values: unknown[], failure: string): Promise<void> {
  const result = await client.query(sql, values);
  if (result.rowCount !== 1) {
    throw new Error(`${failure} Nothing was overwritten.`);
  }
}

function requireRow<T extends { id: string }>(rows: readonly T[], id: string, label: string): T {
  const row = rows.find((item) => item.id === id);
  if (!row) throw new Error(`Commercial ${label} ${id} is missing. Nothing was overwritten.`);
  return row;
}

function requirePrice(state: CommercialState, id: string): PriceVersion {
  for (const offer of state.offers) {
    const price = offer.prices.find((item) => item.id === id);
    if (price) return price;
  }
  throw new Error(`Commercial price ${id} is missing. Nothing was overwritten.`);
}

function requireTarget(state: CommercialState, id: string): { id: string; offerId: string; target: KpiTarget } {
  for (const offer of state.offers) {
    const target = offer.targets.find((item) => item.id === id);
    if (target) return { id: target.id, offerId: offer.id, target };
  }
  throw new Error(`Commercial target ${id} is missing. Nothing was overwritten.`);
}

/**
 * Disposable-local fixture initialization only. `save` already refuses an
 * operational environment and requires every commercial table to be empty.
 * Operational edits use `applyScopedState` and never call this.
 */
async function replaceState(client: PoolClient, state: CommercialState): Promise<void> {
  if (isOperationalCommercialEnvironment()) {
    throw new Error(
      'Destructive replacement is refused in an operational environment. Nothing was overwritten.',
    );
  }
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
           id, offer_id, version, name, interval, billing_shape, package_keys, term_months, amount_cents, trial_days, currency, classification,
           includes_baseline, baseline_during_trial, stripe_price_id, activation_authorized, effective_from, effective_to, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'usd',$11,TRUE,FALSE,NULL,FALSE,$12,$13,$14)`,
        [
          price.id,
          offer.id,
          price.version,
          price.name,
          price.interval,
          price.billingShape,
          price.packageKeys,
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
        `INSERT INTO public.commercial_kpi_targets (id, offer_id, version, label, comparator, low, high, unit, actual, actual_source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,$9)`,
        [target.id, offer.id, target.version, target.label, target.comparator, target.low, target.high, target.unit, target.actualSource],
      );
    }
  }
  for (const partner of state.partners) {
    await client.query(
      `INSERT INTO public.commercial_partners (id, display_name, kind, partnership, onboarding, assigned_offer_key, auth_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [partner.id, partner.displayName, partner.kind, partner.partnership, partner.onboarding, partner.assignedOfferKey, partner.authUserId],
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
      `INSERT INTO public.commercial_cost_lines (id, kind, amount_cents, source, note, entered_by, effective_on)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        row.id,
        row.kind,
        row.source === 'governed_input' ? row.amountCents : null,
        row.source,
        row.note,
        row.source === 'governed_input' ? row.enteredBy : null,
        row.effectiveOn,
      ],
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

function dayText(value: Date | string | null): string | null {
  return calendarDayFromDriver(value);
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
    billingShape: row.billing_shape,
    packageKeys: row.package_keys ?? [],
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
    version: row.version,
    label: row.label,
    comparator: row.comparator,
    low: row.low == null ? null : Number(row.low),
    high: row.high == null ? null : Number(row.high),
    unit: row.unit,
    actual: null,
    actualSource: row.actual_source,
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
    assignedOfferKey: row.assigned_offer_key,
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
  if (row.source === 'governed_input') {
    return {
      id: row.id,
      kind: row.kind,
      amountCents: row.amount_cents,
      source: 'governed_input',
      note: row.note,
      enteredBy: row.entered_by,
      effectiveOn: dayText(row.effective_on),
    };
  }
  return {
    id: row.id,
    kind: row.kind,
    amountCents: null,
    source: 'not_stored',
    note: row.note,
    enteredBy: null,
    effectiveOn: dayText(row.effective_on),
  };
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
  billing_shape: PriceVersion['billingShape'];
  package_keys: string[] | null;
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
  version: number;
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
  assigned_offer_key: string | null;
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
  amount_cents: number | null;
  source: CostLine['source'];
  note: string;
  entered_by: string | null;
  effective_on: Date | string | null;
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
