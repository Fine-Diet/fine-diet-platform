import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import test from 'node:test';
import { parse as parseCookie } from 'cookie';
import { exportJWK, generateKeyPair } from 'jose';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import * as constantsMod from '../../lib/memberApi/oauth/constants.ts';
import * as mountMod from '../../lib/memberApi/oauth/mount.ts';
import * as runtimeMod from '../../lib/memberApi/oauth/runtime.ts';
import * as pageMod from '../../pages/member/oauth/consent.tsx';
import * as consentRoute from '../../pages/api/member/oauth/consent.ts';

const require = createRequire(import.meta.url);
const { apiResolver } = require('next/dist/server/api-utils/node/api-resolver') as {
  apiResolver: (...args: unknown[]) => Promise<void>;
};
const React = require('react');

const RESOURCE = 'https://member.example.test/api/mcp';
const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CLIENT = 'chatgpt-production';
const CANARY = 'auth-user-synthetic-1';
const OTHER = 'other-account';
const SUPABASE_ORIGIN = 'http://127.0.0.1:3999';
const SESSION_COOKIE = 'sb-127-auth-token';

function unwrap<T extends object>(mod: T): T {
  const record = mod as T & { default?: T };
  if (record.default && typeof record.default === 'object') {
    const keys = Object.keys(record.default);
    if (keys.some((key) => key !== 'default' && key !== 'module.exports')) return record.default;
  }
  return mod;
}

const constants = unwrap(constantsMod);
const mount = unwrap(mountMod);
const runtimeApi = unwrap(runtimeMod) as typeof runtimeMod;
const page = unwrap(pageMod) as typeof pageMod;
const routeNamespace = unwrap(consentRoute) as { default?: unknown };
const consentHandler = typeof routeNamespace.default === 'function'
  ? routeNamespace.default
  : (routeNamespace.default as { default?: unknown } | undefined)?.default;
if (typeof consentHandler !== 'function') {
  throw new Error('Consent route did not load.');
}

interface Account {
  id: string;
  email: string;
}

interface SessionSeed {
  accessToken: string;
  refreshToken: string;
  account: Account;
  expiresAt: number;
}

class Jar {
  private readonly values = new Map<string, string>();

  store(lines: string[]) {
    for (const line of lines) {
      const [pair, ...attrs] = line.split(';');
      const index = pair.indexOf('=');
      if (index <= 0) continue;
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1);
      const expired = attrs.some((attr) => /max-age=0/i.test(attr.trim()));
      if (expired || value.length === 0) this.values.delete(name);
      else this.values.set(name, value);
    }
  }

  header(): string {
    return [...this.values.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
  }
}

function sessionCookie(seed: SessionSeed): string {
  const payload = Buffer.from(JSON.stringify({
    access_token: seed.accessToken,
    refresh_token: seed.refreshToken,
    expires_at: seed.expiresAt,
    expires_in: 3600,
    token_type: 'bearer',
    user: { id: seed.account.id, email: seed.account.email, role: 'user' },
  })).toString('base64url');
  return `${SESSION_COOKIE}=base64-${payload}`;
}

function verifierPair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function inputAttr(tag: string, name: string): string {
  return tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? '';
}

function formFields(html: string): { scopes: string[]; uid: string } {
  const inputs = [...html.matchAll(/<input\b[^>]*>/g)].map((match) => match[0]);
  const uid = inputs.find((tag) => inputAttr(tag, 'name') === 'uid');
  return {
    scopes: inputs.filter((tag) => inputAttr(tag, 'name') === 'scopes').map((tag) => inputAttr(tag, 'value')),
    uid: uid ? inputAttr(uid, 'value') : '',
  };
}

async function listen(): Promise<{ port: number; close: () => Promise<void> }> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port,
    close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

async function boot() {
  const probe = await listen();
  await probe.close();
  const origin = `http://127.0.0.1:${probe.port}`;
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk = await exportJWK(privateKey);
  process.env.MEMBER_OAUTH_ISSUER = `${origin}${constants.OAUTH_MOUNT_PATH}`;
  process.env.MEMBER_MCP_RESOURCE = RESOURCE;
  process.env.MEMBER_OAUTH_COOKIE_KEYS = 'test-only-cookie-key';
  process.env.MEMBER_OAUTH_JWKS = JSON.stringify({ keys: [{ ...jwk, use: 'sig', alg: 'RS256', kid: 't' }] });
  process.env.MEMBER_OAUTH_CLIENTS = JSON.stringify([{
    client_id: CLIENT,
    redirect_uris: [REDIRECT],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    application_type: 'native',
  }]);

  const records = new Map<string, Record<string, unknown>>();
  const accessUsers = new Map<string, Account>();
  const refreshUsers = new Map<string, Account>();
  const retiredRefresh = new Set<string>();
  let issued = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const target = new URL(raw);
    if (target.origin !== SUPABASE_ORIGIN) return originalFetch(input, init);
    const method = init?.method ?? 'GET';
    if (target.pathname === '/auth/v1/token' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { refresh_token?: string };
      const refresh = body.refresh_token ?? '';
      const account = refreshUsers.get(refresh);
      if (!account || retiredRefresh.has(refresh)) {
        return Response.json({ error: 'invalid_grant' }, { status: 400 });
      }
      retiredRefresh.add(refresh);
      issued += 1;
      const accessToken = `refreshed-access-${issued}`;
      const refreshToken = `refreshed-refresh-${issued}`;
      accessUsers.set(accessToken, account);
      refreshUsers.set(refreshToken, account);
      return Response.json({
        access_token: accessToken,
        refresh_token: refreshToken,
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        token_type: 'bearer',
        user: {
          id: account.id,
          aud: 'authenticated',
          role: 'authenticated',
          email: account.email,
          user_metadata: { blob: 'x'.repeat(5000) },
        },
      });
    }
    if (target.pathname === '/auth/v1/user') {
      const header = new Headers(init?.headers).get('authorization') ?? '';
      const accessToken = header.replace(/^Bearer\s+/i, '');
      const account = accessUsers.get(accessToken);
      if (!account) return Response.json({ message: 'invalid' }, { status: 401 });
      return Response.json({ id: account.id, aud: 'authenticated', role: 'authenticated', email: account.email });
    }
    if (target.pathname.startsWith('/rest/v1/profiles')) return Response.json({ role: 'user' });
    if (target.pathname === '/rest/v1/rpc/member_oauth_upsert' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      records.set(`${body.p_kind}:${body.p_hashed_id}`, {
        kind: body.p_kind,
        hashed_id: body.p_hashed_id,
        payload: body.p_payload ?? {},
        grant_id: body.p_grant_id,
        uid: body.p_uid,
        user_code: body.p_user_code,
        sealed_id: body.p_sealed_id,
        expires_at: body.p_expires_at,
      });
      return Response.json(true);
    }
    if (target.pathname === '/rest/v1/rpc/member_oauth_find' && method === 'POST') {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      const row = records.get(`${body.p_kind}:${body.p_hashed_id}`);
      return Response.json(row ? [row] : []);
    }
    if (target.pathname === '/rest/v1/rpc/member_oauth_consume' && method === 'POST') return Response.json(true);
    if (target.pathname === '/rest/v1/member_oauth_records' && method === 'GET') {
      const kind = target.searchParams.get('kind')?.replace(/^eq\./, '');
      const uid = target.searchParams.get('uid')?.replace(/^eq\./, '');
      const hashed = target.searchParams.get('hashed_id')?.replace(/^eq\./, '');
      const rows = [...records.values()].filter((row) => {
        if (kind && row.kind !== kind) return false;
        if (uid && row.uid !== uid) return false;
        if (hashed && row.hashed_id !== hashed) return false;
        return true;
      });
      return Response.json(rows);
    }
    if (target.pathname === '/rest/v1/member_oauth_records' && method === 'DELETE') {
      return new Response(null, { status: 204 });
    }
    return Response.json({ message: 'unsupported' }, { status: 404 });
  };

  const runtime = await runtimeApi.getMemberOauthRuntime();
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    const path = url.split('?')[0] ?? url;
    if (req.method === 'GET' && path === '/member/oauth/consent') {
      (req as IncomingMessage & { cookies?: Record<string, string> }).cookies = parseCookie(req.headers.cookie ?? '');
      const query = Object.fromEntries(new URL(url, origin).searchParams);
      void page.getServerSideProps({ req, res, query, resolvedUrl: url } as never).then(async (result) => {
        if (!('props' in result)) {
          res.statusCode = 'notFound' in result ? 404 : 307;
          if ('redirect' in result) res.setHeader('Location', result.redirect.destination);
          res.end();
          return;
        }
        const props = await result.props;
        (globalThis as typeof globalThis & { React?: unknown }).React = React;
        const html = renderToStaticMarkup(createElement(page.default, props));
        res.statusCode = 200;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(html);
      }).catch(() => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end();
        }
      });
      return;
    }
    if (req.method === 'POST' && path === '/api/member/oauth/consent') {
      void apiResolver(
        req,
        res,
        {},
        { default: consentHandler },
        {
          previewModeId: 'test-preview-id',
          previewModeEncryptionKey: 'test-preview-encryption-key',
          previewModeSigningKey: 'test-preview-signing-key',
          allowedRevalidateHeaderKeys: [],
          trustHostHeader: false,
          hostname: '127.0.0.1',
          basePath: '',
          page: '/api/member/oauth/consent',
          revalidate: async () => undefined,
        },
        true,
        false,
        '/api/member/oauth/consent',
      ).catch(() => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end();
        }
      });
      return;
    }
    mount.dispatchMountedOauth(runtime.provider, req, res);
  });
  server.listen(probe.port, '127.0.0.1');
  await once(server, 'listening');

  function plant(seed: SessionSeed) {
    accessUsers.set(seed.accessToken, seed.account);
    refreshUsers.set(seed.refreshToken, seed.account);
  }

  return {
    origin,
    plant,
    async close() {
      globalThis.fetch = originalFetch;
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}

async function readJson(response: Response): Promise<{ error?: string }> {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as { error?: string };
  } catch {
    return {};
  }
}

async function startAuthorization(app: Awaited<ReturnType<typeof boot>>, jar: Jar, scope: string) {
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
  });
  const started = await fetch(`${app.origin}${constants.OAUTH_MOUNT_PATH}/auth?${params}`, { redirect: 'manual' });
  jar.store(started.headers.getSetCookie());
  const consent = new URL(started.headers.get('location') ?? '', app.origin);
  return { verifier, consent };
}

async function followToCallback(origin: string, jar: Jar, location: string | null) {
  let next = location;
  for (let hop = 0; hop < 4 && next; hop += 1) {
    const url = new URL(next, origin);
    if (url.origin === 'https://chatgpt.com') return url;
    const response = await fetch(url, { headers: { cookie: jar.header() }, redirect: 'manual' });
    jar.store(response.headers.getSetCookie());
    next = response.headers.get('location');
  }
  return null;
}

let app: Awaited<ReturnType<typeof boot>>;

test.before(async () => {
  app = await boot();
});

test.after(async () => {
  if (app) await app.close();
});

test('the consent page and Allow form complete through the consent route after a session refresh', async () => {
  const account = { id: CANARY, email: 'synthetic@example.com' };
  const seed: SessionSeed = {
    accessToken: 'canary-access',
    refreshToken: 'canary-refresh',
    account,
    expiresAt: Math.floor(Date.now() / 1000) - 120,
  };
  app.plant(seed);
  const jar = new Jar();
  jar.store([sessionCookie(seed)]);
  const { verifier, consent } = await startAuthorization(app, jar, 'openid food.read journal.read journal.write');
  assert.equal(consent.pathname, '/member/oauth/consent');

  const pageResponse = await fetch(consent, { headers: { cookie: jar.header() }, redirect: 'manual' });
  const pageCookies = pageResponse.headers.getSetCookie();
  jar.store(pageCookies);
  const html = await pageResponse.text();
  const fields = formFields(html);
  assert.equal(pageResponse.status, 200);
  assert.deepEqual(fields.scopes, ['food.read', 'journal.read', 'journal.write']);
  assert.equal(fields.uid, consent.searchParams.get('uid'));

  const body = new URLSearchParams();
  for (const scope of fields.scopes) body.append('scopes', scope);
  body.set('uid', fields.uid);
  const posted = await fetch(`${app.origin}/api/member/oauth/consent`, {
    method: 'POST',
    headers: { cookie: jar.header(), 'content-type': 'application/x-www-form-urlencoded' },
    body,
    redirect: 'manual',
  });
  const postedJson = await readJson(posted);
  assert.equal(posted.status, 303, postedJson.error ?? '');
  jar.store(posted.headers.getSetCookie());
  const callback = await followToCallback(app.origin, jar, posted.headers.get('location'));
  assert.ok(callback);
  assert.equal(`${callback.origin}${callback.pathname}`, REDIRECT);
  assert.equal(callback.searchParams.get('error'), null);
  assert.equal(callback.searchParams.get('state'), 'xyz');
  const code = callback.searchParams.get('code');
  assert.equal(typeof code, 'string');

  const exchanged = await fetch(`${app.origin}${constants.OAUTH_MOUNT_PATH}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: code ?? '',
      redirect_uri: REDIRECT,
      client_id: CLIENT,
      code_verifier: verifier,
      resource: RESOURCE,
    }),
  });
  const token = await exchanged.json() as {
    scope?: string;
    access_token?: string;
    refresh_token?: string;
    id_token?: string;
    error?: string;
  };
  assert.equal(exchanged.status, 200, token.error ?? '');
  assert.equal(token.scope, 'food.read journal.read journal.write');
  assert.equal(token.access_token?.includes('.') ?? true, false);
  assert.equal(typeof token.refresh_token, 'string');
  assert.equal('id_token' in token, false);
  assert.ok(pageCookies.some((line) => line.startsWith(`${SESSION_COOKIE}.0=`)));
});

const chromeExecutable = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

test('Chrome submits the consent form through the route after a session refresh', { skip: !existsSync(chromeExecutable) }, async () => {
  const account = { id: CANARY, email: 'synthetic@example.com' };
  const seed: SessionSeed = {
    accessToken: 'browser-access',
    refreshToken: 'browser-refresh',
    account,
    expiresAt: Math.floor(Date.now() / 1000) - 120,
  };
  app.plant(seed);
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
  const browser = await chromium.launch({
    executablePath: chromeExecutable,
    headless: true,
  });
  try {
    const context = await browser.newContext();
    const session = sessionCookie(seed);
    const splitAt = session.indexOf('=');
    await context.addCookies([{
      name: session.slice(0, splitAt),
      value: session.slice(splitAt + 1),
      url: app.origin,
    }]);
    const page = await context.newPage();
    const posted = page.waitForResponse((response) => (
      response.url().startsWith(`${app.origin}/api/member/oauth/consent`)
      && response.request().method() === 'POST'
    ));
    const loaded = await page.goto(`${app.origin}${constants.OAUTH_MOUNT_PATH}/auth?${params}`, { waitUntil: 'domcontentloaded' });
    assert.equal(loaded?.status(), 200);
    assert.equal(page.url().startsWith(`${app.origin}/member/oauth/consent?uid=`), true);
    assert.equal(await page.locator('input[name="scopes"]').count(), 3);
    await page.getByRole('button', { name: 'Allow' }).click();
    const response = await posted;
    const location = response.headers().location ?? '';
    let error: string | null = null;
    if (response.status() !== 303) {
      const body = await response.json().catch(() => ({})) as { error?: string };
      error = body.error ?? null;
    }
    const locationUrl = location ? new URL(location, app.origin) : null;
    assert.equal(response.status(), 303, error ?? '');
    assert.equal(locationUrl?.pathname.startsWith('/api/member/oauth/auth/') ?? false, true);
    await page.waitForURL((url) => url.origin === 'https://chatgpt.com', { timeout: 5000 }).catch(() => undefined);
    const callback = new URL(page.url());
    assert.equal(`${callback.origin}${callback.pathname}`, REDIRECT);
    assert.equal(callback.searchParams.get('error'), null);
    assert.equal(callback.searchParams.get('state'), 'xyz');
    assert.equal(callback.searchParams.has('code'), true);
    const exchanged = await fetch(`${app.origin}${constants.OAUTH_MOUNT_PATH}/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: callback.searchParams.get('code') ?? '',
        redirect_uri: REDIRECT,
        client_id: CLIENT,
        code_verifier: verifier,
        resource: RESOURCE,
      }),
    });
    const token = await exchanged.json() as { scope?: string; access_token?: string; refresh_token?: string; error?: string };
    assert.equal(exchanged.status, 200, token.error ?? '');
    assert.equal(token.scope, 'food.read journal.read journal.write');
    assert.equal(token.access_token?.includes('.') ?? true, false);
    assert.equal(typeof token.refresh_token, 'string');
    assert.equal('id_token' in token, false);
  } finally {
    await browser.close();
  }
});

test('the consent route rejects an interaction id that does not match the session', async () => {
  const account = { id: CANARY, email: 'synthetic@example.com' };
  const seed: SessionSeed = {
    accessToken: 'valid-access',
    refreshToken: 'valid-refresh',
    account,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };
  app.plant(seed);
  const jar = new Jar();
  jar.store([sessionCookie(seed)]);
  const { consent } = await startAuthorization(app, jar, 'food.read journal.read journal.write');
  const posted = await fetch(`${app.origin}/api/member/oauth/consent`, {
    method: 'POST',
    headers: { cookie: jar.header(), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ scopes: 'food.read', uid: 'not-the-interaction' }),
    redirect: 'manual',
  });
  const body = await readJson(posted);
  assert.equal(posted.status, 400);
  assert.equal(body.error, 'invalid_request');
  assert.equal(posted.headers.get('location'), null);
  assert.ok(consent.searchParams.get('uid'));
});

test('the consent route does not let an unauthorized account approve', async () => {
  const account = { id: OTHER, email: 'other@example.com' };
  const seed: SessionSeed = {
    accessToken: 'other-access',
    refreshToken: 'other-refresh',
    account,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
  };
  app.plant(seed);
  const jar = new Jar();
  jar.store([sessionCookie(seed)]);
  const { consent } = await startAuthorization(app, jar, 'food.read journal.read journal.write');
  const pageResponse = await fetch(consent, { headers: { cookie: jar.header() }, redirect: 'manual' });
  assert.equal(pageResponse.status, 404);

  const posted = await fetch(`${app.origin}/api/member/oauth/consent`, {
    method: 'POST',
    headers: { cookie: jar.header(), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      scopes: 'food.read',
      uid: consent.searchParams.get('uid') ?? '',
    }),
    redirect: 'manual',
  });
  assert.equal(posted.status, 303);
  jar.store(posted.headers.getSetCookie());
  const callback = await followToCallback(app.origin, jar, posted.headers.get('location'));
  assert.ok(callback);
  assert.equal(`${callback.origin}${callback.pathname}`, REDIRECT);
  assert.equal(callback.searchParams.get('error'), 'access_denied');
  assert.equal(callback.searchParams.has('code'), false);
});
