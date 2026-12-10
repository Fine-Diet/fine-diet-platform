/** @jest-environment node */
import { createHmac } from 'node:crypto';
import { TLSSocket, checkServerIdentity } from 'node:tls';
import type { NextApiRequest, NextApiResponse } from 'next';
import handler from '@/pages/api/admin/support/production-charge-attestation';
import type { AuthenticatedUser } from '@/lib/authServer';

const mockRequireRole = jest.fn();
const mockRetrieveAccount = jest.fn();
const mockRetrieveWebhook = jest.fn();
const mockClient = jest.fn();
const mockConnect = jest.fn();
const mockQuery = jest.fn();
const mockEnd = jest.fn();

jest.mock('@/lib/authServer', () => ({
  requireRoleFromApi: (...args: unknown[]) => mockRequireRole(...args),
}));
jest.mock('@/lib/stripe/stripeServer', () => ({
  stripe: {
    accounts: { retrieve: (...args: unknown[]) => mockRetrieveAccount(...args) },
    webhookEndpoints: { retrieve: (...args: unknown[]) => mockRetrieveWebhook(...args) },
  },
}));
jest.mock('pg', () => ({
  Client: function (options: unknown) { return mockClient(options); },
}));
jest.mock('node:tls', () => ({ TLSSocket: class {}, checkServerIdentity: jest.fn() }));

const deploy = 'dpl_attestationFixture';
const host = 'fine-diet-platform-attestation-fine-diet.vercel.app';
const account = 'acct_1T1s7CAYq7P6MYjH';
const endpoint = 'we_1Ub5iKAYq7P6MYjH1mtv9Jct';
const signer = 'whsec_attestation_fixture';
const runtime = {
  VERCEL_ENV: 'production',
  VERCEL_PROJECT_ID: 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I',
  VERCEL_TARGET_ENV: 'production',
  VERCEL_URL: host,
  VERCEL_DEPLOYMENT_ID: deploy,
  STRIPE_SECRET_KEY: 'rk_live_attestation_fixture',
  STRIPE_ACCOUNT_ID: account,
  STRIPE_WEBHOOK_SECRET: signer,
  STRIPE_ATOMIC_FULFILLMENT: '1',
  FD_VERIFIED_CHARGE_LEDGER: 'on',
  NEXT_PUBLIC_SUPABASE_URL: 'https://tssvlflebugqhtogqdfs.supabase.co',
  SUPABASE_DB_URL: 'postgres://commercial_runtime.tssvlflebugqhtogqdfs:fixture@aws-1-us-east-2.pooler.supabase.com:6543/postgres?sslmode=verify-full',
};
const webhook = {
  id: endpoint,
  livemode: true,
  status: 'enabled',
  url: 'https://myfinediet.com/api/webhooks/stripe',
  enabled_events: [
    'checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed',
    'customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
    'invoice.paid', 'invoice.payment_succeeded', 'invoice.payment_failed',
    'charge.refunded', 'charge.dispute.created', 'radar.early_fraud_warning.created',
  ],
};
const catalog = {
  database: true,
  restricted_role: true,
  ledger_privileges: true,
  reporting_migration: true,
  atomic_catalog: true,
};
const realEnv = process.env;

function credentialProof({
  id = deploy,
  issuedAt = Math.floor(Date.now() / 1000),
  secret = signer,
} = {}) {
  const nonce = '0123456789abcdef0123456789abcdef';
  const message = `fine-diet:b3:stripe-webhook-provenance:v1\n${id}\n${endpoint}\n${issuedAt}\n${nonce}`;
  return { deploymentId: id, issuedAt, nonce, proof: createHmac('sha256', secret).update(message).digest('hex') };
}

async function request(overrides: Partial<NextApiRequest> = {}) {
  const req = {
    method: 'POST', headers: { host, origin: `https://${host}` }, body: credentialProof(), ...overrides,
  } as NextApiRequest;
  const response = { status: jest.fn().mockReturnThis(), end: jest.fn(), json: jest.fn(), setHeader: jest.fn() };
  await handler(req, response as unknown as NextApiResponse);
  return response;
}

function sqlSocket(remoteFamily = 'IPv4', authorized = true) {
  return Object.assign(Object.create(TLSSocket.prototype), {
    remoteFamily, authorized, getPeerCertificate: jest.fn(() => ({})),
  });
}

function sqlClient(socket = sqlSocket()) {
  mockClient.mockReturnValue({
    connect: mockConnect,
    connection: { stream: socket },
    query: mockQuery,
    end: mockEnd,
    on: jest.fn(),
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  process.env = { ...realEnv, ...runtime };
  mockRequireRole.mockResolvedValue({ role: 'admin' } as AuthenticatedUser);
  mockRetrieveAccount.mockResolvedValue({ id: account, email: 'provider-fixture@example.com' });
  mockRetrieveWebhook.mockResolvedValue(webhook);
  mockQuery.mockResolvedValue({ rows: [catalog] });
  mockEnd.mockResolvedValue(undefined);
  sqlClient();
});

afterEach(() => { process.env = realEnv; });

test('attests the exact production deployment by reading only the approved provider objects and catalog', async () => {
  const response = await request();
  expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  expect(mockRequireRole).toHaveBeenCalledWith(expect.anything(), expect.anything(), ['admin']);
  expect(mockRetrieveAccount).toHaveBeenCalledTimes(1);
  expect(mockRetrieveWebhook).toHaveBeenCalledTimes(1);
  expect(mockRetrieveWebhook).toHaveBeenCalledWith(endpoint, expect.anything());
  expect(mockClient).toHaveBeenCalledWith(expect.objectContaining({
    host: 'aws-1-us-east-2.pooler.supabase.com',
    user: 'commercial_runtime.tssvlflebugqhtogqdfs',
    database: 'postgres',
    port: 6543,
    ssl: expect.objectContaining({ rejectUnauthorized: true, servername: 'aws-1-us-east-2.pooler.supabase.com' }),
  }));
  expect(checkServerIdentity).toHaveBeenCalledWith('aws-1-us-east-2.pooler.supabase.com', expect.anything());
  expect(mockQuery.mock.calls.map(([sql]) => sql.trim())).toEqual(['BEGIN READ ONLY', expect.stringMatching(/^WITH targets AS/), 'ROLLBACK']);
  expect(mockEnd).toHaveBeenCalledTimes(1);
  expect(response.status).toHaveBeenCalledWith(200);
  expect(response.json).toHaveBeenCalledWith({
    deploymentId: deploy,
    checks: {
      liveCredential: true, approvedLiveAccount: true, existingLiveWebhook: true, signingSecretProvenance: true,
      productionSqlTarget: true, ipv4Pooler: true, verifiedTls: true, database: true, restrictedRole: true,
      ledgerPrivileges: true, installedReportingMigration: true, atomicFulfillmentRpc: true,
      atomicFulfillmentConfigured: true, writerConfigurationEligible: true,
    },
    writerEligible: true,
  });
});

test.each(['alias', 'preview', 'foreign project', 'missing deployment ID', 'cross-origin', 'GET'])('rejects %s before auth or external checks', async scenario => {
  const overrides: Partial<NextApiRequest> = {};
  if (scenario === 'alias') overrides.headers = { host: 'myfinediet.com', origin: 'https://myfinediet.com' };
  if (scenario === 'preview') process.env.VERCEL_ENV = 'preview';
  if (scenario === 'foreign project') process.env.VERCEL_PROJECT_ID = 'prj_other';
  if (scenario === 'missing deployment ID') delete process.env.VERCEL_DEPLOYMENT_ID;
  if (scenario === 'cross-origin') overrides.headers = { host, origin: 'https://myfinediet.com' };
  if (scenario === 'GET') overrides.method = 'GET';
  const response = await request(overrides);
  const status = scenario === 'cross-origin' ? 403 : scenario === 'GET' ? 405 : 404;
  expect(response.status).toHaveBeenCalledWith(status);
  expect(mockRequireRole).not.toHaveBeenCalled();
  expect(mockRetrieveAccount).not.toHaveBeenCalled();
  expect(mockConnect).not.toHaveBeenCalled();
});

test.each([401, 403])('preserves the existing admin authorization response %s without reading credentials', async status => {
  mockRequireRole.mockImplementation((_req, res) => {
    res.status(status).json({ error: 'Access denied' });
    return null;
  });
  const response = await request();
  expect(response.status).toHaveBeenCalledWith(status);
  expect(mockRetrieveAccount).not.toHaveBeenCalled();
  expect(mockConnect).not.toHaveBeenCalled();
});

test.each([
  { id: 'dpl_other' },
  { issuedAt: 0 },
  { issuedAt: Math.floor(Date.now() / 1000) + 300 },
])('rejects a mismatched or expired proof before provider reads (%j)', async input => {
  const response = await request({ body: credentialProof(input) });
  expect(response.status).toHaveBeenCalledWith(400);
  expect(mockRetrieveAccount).not.toHaveBeenCalled();
  expect(mockConnect).not.toHaveBeenCalled();
});

test('an independently supplied signing secret must match the loaded endpoint secret', async () => {
  const response = await request({ body: credentialProof({ secret: 'whsec_other_fixture' }) });
  expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
    checks: expect.objectContaining({ existingLiveWebhook: true, signingSecretProvenance: false }),
    writerEligible: false,
  }));
});

test('does not call Stripe on a test key and rejects an unexpected account on a live key', async () => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_attestation_fixture';
  const testMode = await request();
  expect(testMode.json).toHaveBeenCalledWith(expect.objectContaining({
    checks: expect.objectContaining({ liveCredential: false }), writerEligible: false,
  }));
  expect(mockRetrieveAccount).not.toHaveBeenCalled();

  process.env.STRIPE_SECRET_KEY = runtime.STRIPE_SECRET_KEY;
  mockRetrieveAccount.mockResolvedValue({ id: 'acct_other' });
  const wrongAccount = await request();
  expect(wrongAccount.json).toHaveBeenCalledWith(expect.objectContaining({
    checks: expect.objectContaining({ liveCredential: true, approvedLiveAccount: false }), writerEligible: false,
  }));
  expect(mockRetrieveWebhook).not.toHaveBeenCalled();
});

test.each([
  { livemode: false },
  { status: 'disabled' },
  { url: 'https://foreign.example/api/webhooks/stripe' },
  { enabled_events: ['checkout.session.completed'] },
])('rejects a webhook different from the approved live endpoint (%j)', async change => {
  mockRetrieveWebhook.mockResolvedValue({ ...webhook, ...change });
  const response = await request();
  expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
    checks: expect.objectContaining({ approvedLiveAccount: true, existingLiveWebhook: false, signingSecretProvenance: false }),
    writerEligible: false,
  }));
});

test('never opens a SQL connection for an unapproved target or TLS mode', async () => {
  process.env.SUPABASE_DB_URL = runtime.SUPABASE_DB_URL.replace('verify-full', 'require');
  const response = await request();
  expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
    checks: expect.objectContaining({ productionSqlTarget: false }), writerEligible: false,
  }));
  expect(mockClient).not.toHaveBeenCalled();
});

test.each([
  { family: 'IPv6', authorized: true, hostnameValid: true, failed: 'ipv4Pooler' },
  { family: 'IPv4', authorized: false, hostnameValid: true, failed: 'verifiedTls' },
  { family: 'IPv4', authorized: true, hostnameValid: false, failed: 'verifiedTls' },
])('needs IPv4 and certificate/hostname verification (%j)', async ({ family, authorized, hostnameValid, failed }) => {
  sqlClient(sqlSocket(family, authorized));
  if (!hostnameValid) jest.mocked(checkServerIdentity).mockReturnValue(new Error('certificate-name fixture'));
  const response = await request();
  expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
    checks: expect.objectContaining({ [failed]: false }), writerEligible: false,
  }));
  expect(mockQuery).not.toHaveBeenCalled();
  expect(mockEnd).toHaveBeenCalledTimes(1);
});

test.each([
  ['database', 'database'], ['restricted_role', 'restrictedRole'], ['ledger_privileges', 'ledgerPrivileges'],
  ['reporting_migration', 'installedReportingMigration'], ['atomic_catalog', 'atomicFulfillmentRpc'],
])('withholds eligibility when the catalog check %s fails', async (column, check) => {
  mockQuery.mockResolvedValue({ rows: [{ ...catalog, [column]: false }] });
  const response = await request();
  expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
    checks: expect.objectContaining({ [check]: false }), writerEligible: false,
  }));
});

test.each(['STRIPE_ATOMIC_FULFILLMENT', 'FD_VERIFIED_CHARGE_LEDGER'])('keeps reads available but withholds eligibility without %s', async key => {
  delete process.env[key];
  const response = await request();
  expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
    checks: expect.objectContaining({ installedReportingMigration: true, writerConfigurationEligible: false }),
    writerEligible: false,
  }));
});

test('reports failed reads without echoing an exception, DSN or provider payload', async () => {
  mockConnect.mockRejectedValue(new Error(runtime.SUPABASE_DB_URL));
  mockRetrieveAccount.mockRejectedValue(new Error(runtime.STRIPE_SECRET_KEY));
  const response = await request();
  expect(response.json).toHaveBeenCalledWith(expect.objectContaining({
    checks: expect.objectContaining({ approvedLiveAccount: false, verifiedTls: false }), writerEligible: false,
  }));
  const rendered = JSON.stringify(response.json.mock.calls);
  expect(rendered).not.toContain('fixture@');
  expect(rendered).not.toContain(runtime.STRIPE_SECRET_KEY);
  expect(mockEnd).toHaveBeenCalledTimes(1);
});
