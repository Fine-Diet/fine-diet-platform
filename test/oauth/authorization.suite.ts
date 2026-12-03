/**
 * Synthetic authorization-code exercise for the Member API authorization server.
 * Run with tsx so the ESM-only oidc-provider loads outside Jest's compiler.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { exportJWK, generateKeyPair } from 'jose';

import * as adapterMod from '../../lib/memberApi/oauth/adapter.ts';
import * as constantsMod from '../../lib/memberApi/oauth/constants.ts';
import * as containmentMod from '../../lib/memberApi/oauth/containment.ts';
import * as mountMod from '../../lib/memberApi/oauth/mount.ts';
import * as oauthProviderMod from '../../lib/memberApi/oauth/provider.ts';
import * as resourceServerMod from '../../lib/memberApi/oauth/resourceServer.ts';

function unwrap<T extends object>(mod: T): T {
  const record = mod as T & { default?: T };
  if (record.default && typeof record.default === 'object') {
    const keys = Object.keys(record.default);
    if (keys.some((key) => key !== 'default' && key !== 'module.exports')) return record.default;
  }
  if (record.default && typeof record.default === 'object' && Object.keys(mod).every((key) => key === 'default')) {
    return record.default;
  }
  return mod;
}

const adapter = unwrap(adapterMod);
const constants = unwrap(constantsMod);
const containment = unwrap(containmentMod);
const mount = unwrap(mountMod);
const oauthProvider = unwrap(oauthProviderMod);
const resourceServer = unwrap(resourceServerMod);

const RESOURCE = 'https://member.example.test/api/mcp';
const REDIRECT = 'http://127.0.0.1:8765/callback';
const ACCOUNT = 'auth-user-synthetic-1';
process.env.MEMBER_CANARY_AUTH_USER_ID = ACCOUNT;
const PERSON = 'person-synthetic-1';
const CLIENT = 'synthetic-public';

async function signingKey() {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  return { ...jwk, use: 'sig', alg: 'RS256', kid: 'member-oauth-test' };
}

function verifierPair() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

class Jar {
  private readonly values = new Map<string, string>();

  store(lines: string[]) {
    for (const line of lines) {
      const [pair] = line.split(';');
      const index = pair.indexOf('=');
      if (index > 0) this.values.set(pair.slice(0, index).trim(), pair.slice(index + 1));
    }
  }

  header(): string {
    return [...this.values.entries()].map(([key, value]) => `${key}=${value}`).join('; ');
  }
}

async function call(origin: string, jar: Jar, url: string, opts: { method?: string; body?: string; headers?: Record<string, string> } = {}) {
  const headers = new Headers(opts.headers);
  const cookie = jar.header();
  if (cookie) headers.set('cookie', cookie);
  const response = await fetch(new URL(url, origin), {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body,
    redirect: 'manual',
  });
  jar.store(response.headers.getSetCookie());
  return {
    status: response.status,
    location: response.headers.get('location'),
    text: await response.text(),
  };
}

async function boot(options?: {
  accessToken?: number;
  approved?: string[];
  accountId?: string;
  store?: ReturnType<typeof adapter.createMemoryOauthStore>;
}) {
  const store = options?.store ?? adapter.createMemoryOauthStore();
  const port = await new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const chosen = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(chosen));
    });
  });
  const origin = `http://127.0.0.1:${port}`;
  const provider = await oauthProvider.createMemberOauthProvider({
    issuer: `${origin}${constants.OAUTH_MOUNT_PATH}`,
    resource: RESOURCE,
    clients: [{
      client_id: CLIENT,
      redirect_uris: [REDIRECT],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      application_type: 'native',
    }],
    cookieKeys: ['test-only-cookie-key'],
    jwks: { keys: [await signingKey()] },
    store,
    ttl: options?.accessToken ? { accessToken: options.accessToken } : undefined,
  });
  const server = createServer((req, res) => {
    const url = req.url ?? '';
    if (url.startsWith('/member/oauth/consent/finish')) {
      oauthProvider.applyMemberConsent(provider, req, res, {
        accountId: options?.accountId ?? ACCOUNT,
        approvedScopes: options?.approved ?? ['food.read'],
        resource: RESOURCE,
      }).catch((error: unknown) => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end(error instanceof Error ? error.message : 'consent failed');
        }
      });
      return;
    }
    mount.dispatchMountedOauth(provider, req, res);
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const jar = new Jar();
  return {
    origin,
    store,
    provider,
    jar,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
    request(url: string, opts?: { method?: string; body?: string; headers?: Record<string, string> }) {
      return call(origin, jar, url, opts);
    },
  };
}

async function authorize(app: Awaited<ReturnType<typeof boot>>, scope = 'food.read journal.read') {
  const { verifier, challenge } = verifierPair();
  const params = new URLSearchParams({
    client_id: CLIENT,
    redirect_uri: REDIRECT,
    response_type: 'code',
    scope,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: RESOURCE,
    state: 'xyz',
    person_id: PERSON,
  });
  let response = await app.request(`${constants.OAUTH_MOUNT_PATH}/auth?${params}`);
  let hops = 0;
  while (response.location && response.location.includes('/member/oauth/consent') && hops < 4) {
    hops += 1;
    const finish = new URL(response.location, app.origin);
    finish.pathname = '/member/oauth/consent/finish';
    response = await app.request(finish.href, { method: 'POST' });
    assert.equal(response.status, 303, response.text);
    response = await app.request(response.location ?? '');
  }
  assert.ok(response.location, response.text);
  const redirected = new URL(response.location, app.origin);
  return { verifier, redirected, hops };
}

function resourceCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === code;
}

function form(body: Record<string, string>) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  };
}

async function exchange(app: Awaited<ReturnType<typeof boot>>, code: string, verifier: string) {
  const response = await app.request(`${constants.OAUTH_MOUNT_PATH}/token`, form({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT,
    client_id: CLIENT,
    code_verifier: verifier,
    resource: RESOURCE,
  }));
  assert.equal(response.status, 200, response.text);
  return JSON.parse(response.text) as { access_token: string; refresh_token: string; scope: string; expires_in: number; token_type: string };
}

test('consent issues a resource-bound opaque token for the approved scope only', async () => {
  const app = await boot();
  try {
    const discovery = await app.request(`${constants.OAUTH_MOUNT_PATH}/.well-known/oauth-authorization-server`);
    assert.equal(discovery.status, 200);
    const metadata = JSON.parse(discovery.text) as { registration_endpoint?: string; code_challenge_methods_supported: string[] };
    assert.equal(metadata.registration_endpoint, undefined);
    assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
    const registration = await app.request(`${constants.OAUTH_MOUNT_PATH}/reg`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    assert.equal(registration.status, 404);

    const { verifier, redirected } = await authorize(app);
    assert.equal(redirected.searchParams.get('error'), null);
    assert.equal(redirected.searchParams.get('state'), 'xyz');
    const code = redirected.searchParams.get('code');
    assert.ok(code);
    const token = await exchange(app, code, verifier);
    assert.equal(token.token_type, 'Bearer');
    assert.equal(token.scope, 'food.read');
    assert.equal(token.expires_in, 600);
    assert.equal(containment.looksLikeSupabaseCredential(token.access_token), false);
    assert.equal(token.access_token.includes('.'), false);
    const dumped = await app.store.dump();
    assert.equal(dumped.includes(token.access_token), false);
    assert.equal(dumped.includes(token.refresh_token), false);
    assert.equal(dumped.includes(code), false);
    assert.equal(dumped.includes(PERSON), false);
    assert.equal(dumped.includes(adapter.hashCredential(token.access_token)), true);
    assert.equal(dumped.includes(ACCOUNT), true);

    const seen: string[] = [];
    const context = await resourceServer.authenticateOpaqueAccessToken(
      app.provider,
      token.access_token,
      RESOURCE,
      async (authUserId) => {
        seen.push(authUserId);
        return { personId: PERSON };
      },
      async () => ({ allowed: true, grantSource: 'entitlement' }),
    );
    assert.deepEqual(seen, [ACCOUNT]);
    assert.equal(context.personId, PERSON);
    assert.equal(context.authUserId, ACCOUNT);
    assert.deepEqual(context.scopes, ['food.read']);
    assert.equal(context.connectionId.startsWith('oauth:'), true);
    assert.notEqual(context.connectionId, 'web');

    await assert.rejects(
      resourceServer.authenticateOpaqueAccessToken(app.provider, token.access_token, RESOURCE, async () => ({ personId: null, error: true }), async () => ({ allowed: true })),
      (error: unknown) => resourceCode(error, 'not_authorized'),
    );
    await assert.rejects(
      resourceServer.authenticateOpaqueAccessToken(app.provider, token.access_token, RESOURCE, async () => { throw new Error('lookup failed'); }, async () => ({ allowed: true })),
      (error: unknown) => resourceCode(error, 'not_authorized'),
    );
    await assert.rejects(
      resourceServer.authenticateOpaqueAccessToken(app.provider, token.access_token, RESOURCE, async () => ({ personId: PERSON }), async () => ({ allowed: false, failed: true })),
      (error: unknown) => resourceCode(error, 'not_authorized'),
    );
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.signature';
    await assert.rejects(
      resourceServer.authenticateOpaqueAccessToken(app.provider, jwt, RESOURCE, async () => ({ personId: PERSON }), async () => ({ allowed: true })),
      (error: unknown) => resourceCode(error, 'invalid_token'),
    );

    const omitted = await app.request(`${constants.OAUTH_MOUNT_PATH}/token`, form({
      grant_type: 'refresh_token',
      refresh_token: token.refresh_token,
      client_id: CLIENT,
    }));
    assert.equal(omitted.status, 400);
    assert.match(omitted.text, /invalid_target/);
    const refreshed = await app.request(`${constants.OAUTH_MOUNT_PATH}/token`, form({
      grant_type: 'refresh_token',
      refresh_token: token.refresh_token,
      client_id: CLIENT,
      resource: RESOURCE,
    }));
    assert.equal(refreshed.status, 200, refreshed.text);
    const next = JSON.parse(refreshed.text) as { access_token: string; refresh_token: string; scope: string };
    assert.equal(next.scope, 'food.read');
    assert.notEqual(next.refresh_token, token.refresh_token);
    assert.equal((await app.store.dump()).includes(next.refresh_token), false);
    const reused = await app.request(`${constants.OAUTH_MOUNT_PATH}/token`, form({
      grant_type: 'refresh_token',
      refresh_token: token.refresh_token,
      client_id: CLIENT,
      resource: RESOURCE,
    }));
    assert.equal(reused.status, 400);
    assert.match(reused.text, /invalid_grant/);
    const afterReuse = await app.request(`${constants.OAUTH_MOUNT_PATH}/token`, form({
      grant_type: 'refresh_token',
      refresh_token: next.refresh_token,
      client_id: CLIENT,
      resource: RESOURCE,
    }));
    assert.equal(afterReuse.status, 400);
    assert.match(afterReuse.text, /invalid_grant/);
  } finally {
    await app.close();
  }
});

test('another account cannot consent, refresh, or execute a tool', async () => {
  const app = await boot({ accountId: 'auth-user-other' });
  try {
    const { challenge } = verifierPair();
    const params = new URLSearchParams({
      client_id: CLIENT,
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope: 'food.read journal.read',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: RESOURCE,
      state: 'xyz',
    });
    const started = await app.request(`${constants.OAUTH_MOUNT_PATH}/auth?${params}`);
    assert.ok(started.location?.includes('/member/oauth/consent'));
    const finish = new URL(started.location ?? '', app.origin);
    finish.pathname = '/member/oauth/consent/finish';
    const denied = await app.request(finish.href, { method: 'POST' });
    assert.equal(denied.status, 303, denied.text);
    let location = new URL(denied.location ?? '', app.origin);
    let hops = 0;
    while (location.origin === new URL(app.origin).origin && hops < 4) {
      const followed = await app.request(location.href);
      if (!followed.location) {
        assert.equal(followed.status >= 400, true, followed.text);
        location = new URL('http://127.0.0.1/closed');
        break;
      }
      location = new URL(followed.location, app.origin);
      hops += 1;
    }
    if (location.hostname !== '127.0.0.1' || location.pathname !== '/closed') {
      assert.equal(location.searchParams.get('code'), null);
      assert.equal(location.searchParams.get('error'), 'access_denied');
    }
    assert.equal((await app.store.dump()).includes('auth-user-other'), false);
  } finally {
    await app.close();
  }

  const allowed = await boot();
  try {
    const issued = await authorize(allowed);
    const token = await exchange(allowed, issued.redirected.searchParams.get('code') ?? '', issued.verifier);
    const previous = process.env.MEMBER_CANARY_AUTH_USER_ID;
    process.env.MEMBER_CANARY_AUTH_USER_ID = 'auth-user-other';
    try {
      const refreshed = await allowed.request(`${constants.OAUTH_MOUNT_PATH}/token`, form({
        grant_type: 'refresh_token',
        refresh_token: token.refresh_token,
        client_id: CLIENT,
        resource: RESOURCE,
      }));
      assert.equal(refreshed.status, 400);
      assert.match(refreshed.text, /invalid_grant/);
      await assert.rejects(
        resourceServer.authenticateOpaqueAccessToken(
          allowed.provider,
          token.access_token,
          RESOURCE,
          async () => ({ personId: PERSON }),
          async () => ({ allowed: true, grantSource: 'entitlement' }),
        ),
        (error: unknown) => resourceCode(error, 'invalid_token'),
      );
    } finally {
      process.env.MEMBER_CANARY_AUTH_USER_ID = previous;
    }
  } finally {
    await allowed.close();
  }
});

test('wrong resource, missing PKCE, and a mismatched redirect are refused', async () => {
  const app = await boot();
  try {
    const { challenge } = verifierPair();
    const wrong = new URLSearchParams({
      client_id: CLIENT,
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope: 'food.read',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: 'https://member.example.test/api/other',
      state: 'xyz',
    });
    const wrongResponse = await app.request(`${constants.OAUTH_MOUNT_PATH}/auth?${wrong}`);
    const wrongLocation = wrongResponse.location ? new URL(wrongResponse.location, app.origin) : undefined;
    assert.equal(wrongLocation?.searchParams.get('error'), 'invalid_target');

    const missingPkce = new URLSearchParams({
      client_id: CLIENT,
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope: 'food.read',
      resource: RESOURCE,
      state: 'xyz',
    });
    const pkceResponse = await app.request(`${constants.OAUTH_MOUNT_PATH}/auth?${missingPkce}`);
    const pkceLocation = pkceResponse.location ? new URL(pkceResponse.location, app.origin) : undefined;
    assert.equal(pkceLocation?.searchParams.get('error'), 'invalid_request');

    const plain = new URLSearchParams({
      client_id: CLIENT,
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope: 'food.read',
      code_challenge: challenge,
      code_challenge_method: 'plain',
      resource: RESOURCE,
      state: 'xyz',
    });
    const plainResponse = await app.request(`${constants.OAUTH_MOUNT_PATH}/auth?${plain}`);
    const plainLocation = plainResponse.location ? new URL(plainResponse.location, app.origin) : undefined;
    assert.equal(plainLocation?.searchParams.get('error'), 'invalid_request');

    const mismatch = new URLSearchParams({
      client_id: CLIENT,
      redirect_uri: 'http://127.0.0.1:8765/callback/extra',
      response_type: 'code',
      scope: 'food.read',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: RESOURCE,
      state: 'xyz',
    });
    const mismatchResponse = await app.request(`${constants.OAUTH_MOUNT_PATH}/auth?${mismatch}`);
    assert.equal(mismatchResponse.status, 400);
    assert.equal(mismatchResponse.location, null);
  } finally {
    await app.close();
  }
});

test('access tokens expire and a revoked client grant cannot be refreshed', async () => {
  const app = await boot({ accessToken: 1, approved: ['journal.read'] });
  try {
    const { verifier, redirected } = await authorize(app, 'journal.read');
    const code = redirected.searchParams.get('code');
    assert.ok(code);
    const token = await exchange(app, code, verifier);
    assert.equal(token.scope, 'journal.read');
    assert.equal(token.expires_in, 1);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await assert.rejects(
      resourceServer.authenticateOpaqueAccessToken(app.provider, token.access_token, RESOURCE, async () => ({ personId: PERSON }), async () => ({ allowed: true })),
      (error: unknown) => resourceCode(error, 'invalid_token'),
    );

    const fresh = await boot();
    try {
      const issued = await authorize(fresh, 'food.read journal.write');
      const second = await exchange(fresh, issued.redirected.searchParams.get('code') ?? '', issued.verifier);
      assert.equal(second.scope, 'food.read');
      const revoked = await adapter.revokeClientGrants(fresh.store, ACCOUNT, CLIENT);
      assert.equal(revoked > 0, true);
      const refresh = await fresh.request(`${constants.OAUTH_MOUNT_PATH}/token`, form({
        grant_type: 'refresh_token',
        refresh_token: second.refresh_token,
        client_id: CLIENT,
        resource: RESOURCE,
      }));
      assert.equal(refresh.status, 400);
    await assert.rejects(
      resourceServer.authenticateOpaqueAccessToken(fresh.provider, second.access_token, RESOURCE, async () => ({ personId: PERSON }), async () => ({ allowed: true })),
      (error: unknown) => resourceCode(error, 'invalid_token'),
    );
  } finally {
    await fresh.close();
  }
  } finally {
    await app.close();
  }
});

function raceGate(inner: ReturnType<typeof adapter.createMemoryOauthStore>, kinds: string[]) {
  let armed = false;
  const lanes = new Map(kinds.map((kind) => [kind, {
    findCount: 0,
    consumeCount: 0,
    findWaiters: [] as Array<() => void>,
    consumeWaiters: [] as Array<() => void>,
  }]));
  const barrier = (kind: string, bucket: 'find' | 'consume') => new Promise<void>((resolve, reject) => {
    const lane = lanes.get(kind);
    if (!lane) {
      resolve();
      return;
    }
    const waiters = bucket === 'find' ? lane.findWaiters : lane.consumeWaiters;
    const timer = setTimeout(() => reject(new Error(`${kind} ${bucket} barrier timed out`)), 5000);
    waiters.push(() => {
      clearTimeout(timer);
      resolve();
    });
    if (waiters.length >= 2) {
      const release = waiters.splice(0, waiters.length);
      release.forEach((finish) => finish());
    }
  });
  const store: ReturnType<typeof adapter.createMemoryOauthStore> = {
    ...inner,
    async find(recordKind, hashedId) {
      const lane = lanes.get(recordKind);
      if (armed && lane && lane.findCount < 2) {
        lane.findCount += 1;
        await barrier(recordKind, 'find');
      }
      return inner.find(recordKind, hashedId);
    },
    async consume(recordKind, hashedId) {
      const lane = lanes.get(recordKind);
      if (armed && lane && lane.consumeCount < 2) {
        lane.consumeCount += 1;
        await barrier(recordKind, 'consume');
      }
      return inner.consume(recordKind, hashedId);
    },
  };
  return {
    store,
    arm() {
      armed = true;
    },
  };
}

async function postToken(origin: string, body: Record<string, string>) {
  const response = await fetch(new URL(`${constants.OAUTH_MOUNT_PATH}/token`, origin), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  return { status: response.status, text: await response.text() };
}

test('simultaneous code and refresh exchanges issue once', async () => {
  const gate = raceGate(adapter.createMemoryOauthStore(), ['AuthorizationCode', 'RefreshToken']);
  const app = await boot({ store: gate.store });
  try {
    const { verifier, redirected } = await authorize(app);
    const code = redirected.searchParams.get('code');
    assert.ok(code);
    gate.arm();
    const codeBody = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      client_id: CLIENT,
      code_verifier: verifier,
      resource: RESOURCE,
    };
    const [firstCode, secondCode] = await Promise.all([
      postToken(app.origin, codeBody),
      postToken(app.origin, codeBody),
    ]);
    const codeWins = [firstCode, secondCode].filter((result) => result.status === 200);
    const codeLoss = [firstCode, secondCode].filter((result) => result.status !== 200);
    assert.equal(codeWins.length, 1);
    assert.equal(codeLoss.length, 1);
    assert.equal(codeLoss[0].status, 400);
    assert.match(codeLoss[0].text, /invalid_grant/);
    const issued = JSON.parse(codeWins[0].text) as { access_token: string; refresh_token: string };
    assert.equal(codeLoss[0].text.includes(issued.access_token), false);
    const context = await resourceServer.authenticateOpaqueAccessToken(
      app.provider,
      issued.access_token,
      RESOURCE,
      async () => ({ personId: PERSON }),
      async () => ({ allowed: true, grantSource: 'entitlement' }),
    );
    assert.equal(context.personId, PERSON);

    const refreshBody = {
      grant_type: 'refresh_token',
      refresh_token: issued.refresh_token,
      client_id: CLIENT,
      resource: RESOURCE,
    };
    const [firstRefresh, secondRefresh] = await Promise.all([
      postToken(app.origin, refreshBody),
      postToken(app.origin, refreshBody),
    ]);
    const refreshWins = [firstRefresh, secondRefresh].filter((result) => result.status === 200);
    const refreshLoss = [firstRefresh, secondRefresh].filter((result) => result.status !== 200);
    assert.equal(refreshWins.length, 1, `${firstRefresh.status} ${firstRefresh.text} / ${secondRefresh.status} ${secondRefresh.text}`);
    assert.equal(refreshLoss.length, 1);
    assert.equal(refreshLoss[0].status, 400);
    assert.match(refreshLoss[0].text, /invalid_grant/);
    const rotated = JSON.parse(refreshWins[0].text) as { access_token: string; refresh_token: string };
    assert.notEqual(rotated.refresh_token, issued.refresh_token);
    const again = await postToken(app.origin, {
      grant_type: 'refresh_token',
      refresh_token: rotated.refresh_token,
      client_id: CLIENT,
      resource: RESOURCE,
    });
    assert.equal(again.status, 200, again.text);
  } finally {
    await app.close();
  }
});

test('allowing the three external scopes completes when openid is also requested', async () => {
  const app = await boot({ approved: ['food.read', 'journal.read', 'journal.write'] });
  try {
    const { verifier, challenge } = verifierPair();
    const params = new URLSearchParams({
      client_id: CLIENT,
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope: 'openid food.read journal.read journal.write',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: RESOURCE,
      state: 'xyz',
    });
    const started = await app.request(`${constants.OAUTH_MOUNT_PATH}/auth?${params}`);
    assert.equal(started.status, 303, started.text);
    const consent = new URL(started.location ?? '', app.origin);
    const firstUid = consent.searchParams.get('uid');
    assert.equal(consent.pathname, '/member/oauth/consent');
    assert.ok(firstUid);
    consent.pathname = '/member/oauth/consent/finish';
    const allowed = await app.request(consent.href, { method: 'POST' });
    assert.equal(allowed.status, 303, allowed.text);
    const resumed = await app.request(allowed.location ?? '');
    assert.equal(resumed.status, 303, resumed.text);
    const redirected = new URL(resumed.location ?? '', app.origin);
    assert.equal(redirected.origin + redirected.pathname, REDIRECT);
    assert.equal(redirected.searchParams.get('uid'), null);
    assert.equal(redirected.searchParams.get('error'), null);
    assert.equal(redirected.searchParams.get('state'), 'xyz');
    const code = redirected.searchParams.get('code');
    assert.ok(code);
    const response = await app.request(`${constants.OAUTH_MOUNT_PATH}/token`, form({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      client_id: CLIENT,
      code_verifier: verifier,
      resource: RESOURCE,
    }));
    assert.equal(response.status, 200, response.text);
    const token = JSON.parse(response.text) as { access_token: string; refresh_token: string; scope: string; id_token?: string };
    assert.equal(token.scope, 'food.read journal.read journal.write');
    assert.equal(token.id_token, undefined);
    assert.equal(token.access_token.includes('.'), false);
    assert.ok(token.refresh_token);
  } finally {
    await app.close();
  }
});

test('interaction cookie path covers the consent page and the Allow submission', async () => {
  const app = await boot();
  try {
    const { challenge } = verifierPair();
    const params = new URLSearchParams({
      client_id: CLIENT,
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope: 'food.read journal.read',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: RESOURCE,
      state: 'xyz',
    });
    const response = await fetch(`${app.origin}${constants.OAUTH_MOUNT_PATH}/auth?${params}`, { redirect: 'manual' });
    const interaction = response.headers.getSetCookie().find((line) => line.startsWith('_interaction='));
    assert.ok(interaction);
    assert.match(interaction, /;\s*path=\/(?:;|$)/i);
    assert.doesNotMatch(interaction, /path=\/member\/oauth\/consent/i);
    assert.match(interaction, /httponly/i);
    assert.match(interaction, /samesite=lax/i);
    const expires = interaction.match(/expires=([^;]+)/i)?.[1];
    assert.ok(expires);
    const remainingMs = new Date(expires).getTime() - Date.now();
    assert.ok(remainingMs > 8 * 60 * 1000 && remainingMs < 12 * 60 * 1000, String(remainingMs));
    function matches(cookiePath: string, requestPath: string): boolean {
      if (cookiePath === '/') return true;
      return requestPath === cookiePath || requestPath.startsWith(`${cookiePath}/`);
    }
    assert.equal(matches('/', '/_next/data/build/member/oauth/consent.json'), true);
    assert.equal(matches('/', '/api/member/oauth/consent'), true);
    assert.equal(matches('/member/oauth/consent', '/_next/data/build/member/oauth/consent.json'), false);
    assert.equal(matches('/member/oauth/consent', '/api/member/oauth/consent'), false);
  } finally {
    await app.close();
  }
});
