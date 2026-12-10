import { createHmac, timingSafeEqual } from 'node:crypto';
import { checkServerIdentity, TLSSocket } from 'node:tls';
import { Client } from 'pg';
import {
  isLiveChargeCredential,
  PRODUCTION_STRIPE_ACCOUNT,
  productionChargeSqlConfig,
  verifiedChargeLedgerEnabled,
} from '@/lib/stripe/verifiedChargeLedger';

const WEBHOOK_ENDPOINT_ID = 'we_1Ub5iKAYq7P6MYjH1mtv9Jct';
const WEBHOOK_URLS = [
  'https://myfinediet.com/api/webhooks/stripe',
  'https://www.myfinediet.com/api/webhooks/stripe',
];
const REQUIRED_WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'invoice.payment_succeeded',
  'invoice.payment_failed',
  'charge.refunded',
  'charge.dispute.created',
  'radar.early_fraud_warning.created',
];

interface SigningProof {
  deploymentId: string;
  issuedAt: number;
  nonce: string;
  proof: string;
}

export function readSigningProof(body: unknown, deploymentId: string, now = Math.floor(Date.now() / 1000)): SigningProof | null {
  if (!body || typeof body !== 'object') return null;
  const { issuedAt, nonce, proof, deploymentId: submittedId } = body as Partial<SigningProof>;
  if (
    submittedId !== deploymentId ||
    typeof issuedAt !== 'number' || !Number.isSafeInteger(issuedAt) ||
    issuedAt < now - 300 || issuedAt > now + 30 ||
    typeof nonce !== 'string' || !/^[a-f0-9]{32}$/.test(nonce) ||
    typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof)
  ) return null;
  return { deploymentId, issuedAt, nonce, proof };
}

function signingSecretMatches({ deploymentId, issuedAt, nonce, proof }: SigningProof): boolean {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret?.startsWith('whsec_')) return false;
  // This format is independent of Stripe event signatures.
  const message = ['fine-diet:b3:stripe-webhook-provenance:v1', deploymentId, WEBHOOK_ENDPOINT_ID, issuedAt, nonce].join('\n');
  const expected = createHmac('sha256', secret).update(message).digest();
  return timingSafeEqual(expected, Buffer.from(proof, 'hex'));
}

async function attestStripe() {
  const stripeChecks = {
    liveCredential: isLiveChargeCredential(process.env.STRIPE_SECRET_KEY),
    approvedLiveAccount: false,
    existingLiveWebhook: false,
  };
  if (!stripeChecks.liveCredential) return stripeChecks;
  try {
    const { stripe } = await import('@/lib/stripe/stripeServer');
    const options = { timeout: 2500, maxNetworkRetries: 0 };
    const account = await stripe.accounts.retrieve(options);
    stripeChecks.approvedLiveAccount = account.id === PRODUCTION_STRIPE_ACCOUNT
      && process.env.STRIPE_ACCOUNT_ID === PRODUCTION_STRIPE_ACCOUNT;
    if (!stripeChecks.approvedLiveAccount) return stripeChecks;

    const webhook = await stripe.webhookEndpoints.retrieve(WEBHOOK_ENDPOINT_ID, options);
    stripeChecks.existingLiveWebhook = webhook.id === WEBHOOK_ENDPOINT_ID
      && webhook.livemode && webhook.status === 'enabled'
      && WEBHOOK_URLS.includes(webhook.url)
      && REQUIRED_WEBHOOK_EVENTS.every(event => webhook.enabled_events.includes(event));
  } catch {
    // Do not disclose provider objects, request options, or errors.
  }
  return stripeChecks;
}

type SqlCatalogChecks = {
  database: boolean;
  restricted_role: boolean;
  ledger_privileges: boolean;
  reporting_migration: boolean;
  atomic_catalog: boolean;
};

// Check migration 014's installed shape and reviewed function bodies through the
// runtime role. The separate, manually applied SQL has no migration registry row.
const CATALOG_CHECK = `
  WITH targets AS (
    SELECT to_regclass('public.commercial_amount_facts') AS ledger,
           to_regprocedure('public.commercial_observed_cash_summary(date,date,timestamptz)') AS cash,
           to_regprocedure('public.fd_commit_stripe_fulfillment(jsonb)') AS atomic
  )
  SELECT current_database() = 'postgres' AS database,
         EXISTS (
           SELECT 1 FROM pg_roles
           WHERE rolname = current_user AND rolname = 'commercial_runtime'
             AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
         ) AS restricted_role,
         COALESCE((
           SELECT c.relrowsecurity
             AND NOT pg_has_role(current_user, c.relowner, 'MEMBER')
             AND has_table_privilege(current_user, c.oid, 'SELECT')
             AND has_table_privilege(current_user, c.oid, 'INSERT')
             AND has_table_privilege(current_user, c.oid, 'UPDATE')
             AND NOT has_table_privilege('service_role', c.oid, 'INSERT')
           FROM pg_class c WHERE c.oid = targets.ledger
         ), false) AS ledger_privileges,
         COALESCE(
           EXISTS (
             SELECT 1 FROM pg_attribute
             WHERE attrelid = targets.ledger AND attname = 'payment_role'
               AND atttypid = 'text'::regtype AND NOT attnotnull AND NOT attisdropped
           ) AND EXISTS (
             SELECT 1 FROM pg_constraint
             WHERE conrelid = targets.ledger AND conname = 'commercial_amount_facts_payment_role_check'
               AND contype = 'c' AND convalidated
           )
           AND (SELECT md5(prosrc) FROM pg_proc WHERE oid = targets.cash) = '10533b8165a79ec622fbff62b4c68cda'
           AND (SELECT md5(prosrc) FROM pg_proc WHERE oid =
             to_regprocedure('public.marketing_journey_outcomes(timestamptz,timestamptz,integer,timestamptz,text)')) = 'd6b5ffa5e6760996e1fd757420292383'
           AND (SELECT md5(prosrc) FROM pg_proc WHERE oid =
             to_regprocedure('public.marketing_measured_report(date,date,text,text,text,text,text,integer,timestamptz)')) = '08f75d00432d5a18fc869d095c27bb68'
           AND has_function_privilege(current_user, targets.cash, 'EXECUTE')
           AND NOT has_function_privilege('service_role', targets.cash, 'EXECUTE')
           AND NOT has_function_privilege('anon', targets.cash, 'EXECUTE')
           AND NOT has_function_privilege('authenticated', targets.cash, 'EXECUTE'),
           false
         ) AS reporting_migration,
         COALESCE(has_function_privilege('service_role', targets.atomic, 'EXECUTE'), false) AS atomic_catalog
  FROM targets`;

async function attestSql() {
  const checks = {
    productionSqlTarget: false,
    ipv4Pooler: false,
    verifiedTls: false,
    database: false,
    restrictedRole: false,
    ledgerPrivileges: false,
    installedReportingMigration: false,
    atomicFulfillmentRpc: false,
  };
  let client: Client | undefined;
  try {
    const config = productionChargeSqlConfig();
    if (!config) return checks;
    checks.productionSqlTarget = true;
    client = new Client({ ...config, connectionTimeoutMillis: 2500, query_timeout: 2500 });
    client.on('error', () => { /* Provider errors must stay out of the report and logs. */ });
    await client.connect();

    const socket = client.connection.stream;
    if (!(socket instanceof TLSSocket)) return checks;
    checks.ipv4Pooler = socket.remoteFamily === 'IPv4';
    checks.verifiedTls = socket.authorized && !checkServerIdentity(config.host, socket.getPeerCertificate());
    if (!checks.ipv4Pooler || !checks.verifiedTls) return checks;

    await client.query('BEGIN READ ONLY');
    const { rows: [catalog] } = await client.query<SqlCatalogChecks>(CATALOG_CHECK);
    await client.query('ROLLBACK');
    checks.database = catalog?.database === true;
    checks.restrictedRole = catalog?.restricted_role === true;
    checks.ledgerPrivileges = catalog?.ledger_privileges === true;
    checks.installedReportingMigration = catalog?.reporting_migration === true;
    checks.atomicFulfillmentRpc = catalog?.atomic_catalog === true;
  } catch {
    // Return only checks that succeeded. Closing also releases an interrupted transaction.
  } finally {
    await client?.end().catch(() => {});
  }
  return checks;
}

export async function attestProductionChargeRuntime(proof: SigningProof) {
  const [stripe, sql] = await Promise.all([attestStripe(), attestSql()]);
  const checks = {
    ...stripe,
    signingSecretProvenance: stripe.existingLiveWebhook && signingSecretMatches(proof),
    ...sql,
    atomicFulfillmentConfigured: process.env.STRIPE_ATOMIC_FULFILLMENT === '1',
    writerConfigurationEligible: verifiedChargeLedgerEnabled(true),
  };
  return {
    deploymentId: proof.deploymentId,
    checks,
    writerEligible: Object.values(checks).every(value => value),
  };
}
