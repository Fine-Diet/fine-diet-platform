import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import http from 'node:http';
import { mock } from 'node:test';

const require = createRequire(import.meta.url);
const secret = 'ab'.repeat(32);
const cron = 'cron-secret-value-16';
const rowId = '11111111-1111-4111-8111-111111111111';
const fixtureId = '262bc690-1764-4f76-8efd-32faf4cee0ab';
const recipient = 'person@example.invalid';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://tssvlflebugqhtogqdfs.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only-service-role';
process.env.VERCEL_ENV = 'production';
process.env.VERCEL_PROJECT_ID = 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I';
process.env.EMAIL_MANAGEMENT_SECRET = 'test-only-management-secret-32b';
process.env.EMAIL_CANARY_DISPATCH_SECRET = secret;
process.env.CRON_SECRET = cron;
process.env.EMAIL_CANARY_RECIPIENT = recipient;
process.env.RESEND_API_KEY = 'test-only-resend';

const queues = new Map();
const calls = [];

function take(table) {
  const queue = queues.get(table) || [];
  queues.set(table, queue);
  return queue.shift() ?? { data: null, error: null };
}

function builder(table) {
  const chain = new Proxy({}, {
    get(_target, property) {
      if (property === 'then') {
        const result = take(table);
        return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      }
      if (property === 'maybeSingle' || property === 'single') {
        return async () => take(table);
      }
      return () => chain;
    },
  });
  return chain;
}

const supabaseAdmin = {
  from(table) {
    calls.push(table);
    return builder(table);
  },
};

mock.module(new URL('../lib/supabaseServerClient.ts', import.meta.url).href, {
  namedExports: { supabaseAdmin },
});

const providerCalls = [];
const originalFetch = global.fetch;
global.fetch = async (url, init) => {
  const target = String(url);
  if (target === 'https://api.resend.com/emails') {
    providerCalls.push({ url: target, init });
    return new Response(JSON.stringify({ id: 'provider-test' }), { status: 200 });
  }
  return originalFetch(url, init);
};

const { NextRequest } = await import('next/server');
const route = await import('../app/api/communications/process-email-outbox/route.ts');
const consent = await import('../lib/emailConsent.ts');
const service = await import('../lib/communications/communicationService.ts');
const owned = await import('../lib/serverOwnedEmail.ts');

function enqueue(table, result) {
  const queue = queues.get(table) || [];
  queue.push(result);
  queues.set(table, queue);
}

function reset() {
  queues.clear();
  calls.length = 0;
  providerCalls.length = 0;
}

function post(body, authorization) {
  return new NextRequest('https://myfinediet.com/api/communications/process-email-outbox', {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function control(mode) {
  const started = new Date(Date.now() - 60_000).toISOString();
  const expires = new Date(Date.now() + 60 * 60_000).toISOString();
  enqueue('fd_email_dispatch_control', {
    data: { mode, canary_started_at: started, canary_expires_at: expires },
    error: null,
  });
  return started;
}

const prefs = { productUpdates: true, nutritionInsights: false, programOffers: false, earlyAccess: false };
const token = consent.createEmailConsentToken({
  personId: '6546a966-c7e5-4f23-b115-22ec4eca1814',
  email: recipient,
  source: 'footer_newsletter',
  eventType: 'newsletter_signup',
  preferences: prefs,
});
const hash = consent.hashEmailConsentToken(token);
const rendered = consent.renderEmailConsentMessage('https://myfinediet.com', token);

function doiMessage() {
  return {
    id: rowId,
    person_id: '6546a966-c7e5-4f23-b115-22ec4eca1814',
    campaign_key: 'newsletter_double_opt_in',
    to_address: recipient,
    subject: 'Confirm your Fine Diet email preferences',
    body: rendered.text,
    attempts: 0,
    provider_first_attempt_at: null,
    metadata: { consentTokenHash: hash },
  };
}

function person() {
  return {
    data: {
      metadata: {
        emailConsentPending: { tokenHash: hash, createdAt: new Date().toISOString() },
      },
    },
    error: null,
  };
}

reset();
{
  const denied = await route.POST(post({ kind: 'doi', id: rowId }, `Bearer ${cron}`));
  assert.equal(denied.status, 401);
  const cronGet = await route.GET(new NextRequest('https://myfinediet.com/api/communications/process-email-outbox', {
    headers: { authorization: `Bearer ${secret}` },
  }));
  assert.equal(cronGet.status, 401);
  assert.equal(providerCalls.length, 0);
}

reset();
control('canary');
const fixtureDoi = await route.POST(post({ kind: 'doi', id: fixtureId }, `Bearer ${secret}`));
assert.equal(fixtureDoi.status, 400);
assert.equal(providerCalls.length, 0);

reset();
const started = control('canary');
enqueue('webhook_outbox', {
  data: [{
    id: fixtureId,
    attempts: 0,
    dedupe_key: 'fd-email-canary/suppression/262bc690',
    webhook_url: owned.SERVER_OWNED_CONFIRMATION_WEBHOOK,
    payload: {
      person: { id: '6546a966-c7e5-4f23-b115-22ec4eca1814', email: recipient },
      subject: 'Welcome',
      text: 'Welcome',
    },
    created_at: started,
  }],
  error: null,
});
enqueue('webhook_outbox', { data: { id: fixtureId }, error: null });
enqueue('email_preferences', { data: { unsubscribe_all_at: null }, error: null });
enqueue('webhook_outbox', { error: null });
const held = await service.processPendingEmailConfirmationNotifications(1, {
  id: fixtureId,
  recipient,
  createdAtOrAfter: started,
  suppressionOnly: true,
});
assert.equal(held.sent, 0);
assert.equal(providerCalls.length, 0);
assert.equal(held.errors[0], 'Canary suppression was not observed');

reset();
enqueue('communication_outbox', { data: [doiMessage()], error: null });
enqueue('communication_outbox', { data: { id: rowId }, error: null });
enqueue('people', person());
enqueue('communication_outbox', { error: null });
enqueue('communication_events', { error: null });
const sent = await service.processPendingEmailConsentMessages(1, {
  id: rowId,
  recipient,
  createdAtOrAfter: started,
  suppressionOnly: false,
});
assert.equal(sent.sent, 1);
assert.equal(providerCalls.length, 1);
const payload = JSON.parse(providerCalls[0].init.body);
assert.equal(payload.text, rendered.text);
assert.equal(payload.html, rendered.html);
assert.equal(providerCalls[0].init.headers['Idempotency-Key'], `double-opt-in/${rowId}`);
assert.equal(payload.html.includes('https://myfinediet.com/email/confirm#t='), true);
assert.equal(payload.text.includes('?t='), false);

reset();
const broken = doiMessage();
broken.body = `${rendered.text}\nhttp://example.invalid/second`;
enqueue('communication_outbox', { data: [broken], error: null });
enqueue('communication_outbox', { data: { id: rowId }, error: null });
enqueue('people', person());
enqueue('communication_outbox', { error: null });
enqueue('communication_events', { error: null });
const rejected = await service.processPendingEmailConsentMessages(1, {
  id: rowId,
  recipient,
  createdAtOrAfter: started,
  suppressionOnly: false,
});
assert.equal(rejected.sent, 0);
assert.equal(rejected.skipped, 1);
assert.equal(providerCalls.length, 0);

const { JSDOM } = require('jsdom');
const React = require('react');
const { createRoot } = require('react-dom/client');
const { act } = require('react-dom/test-utils');
const esbuild = require('esbuild');
const fs = require('node:fs');
const pageSource = fs.readFileSync(new URL('../app/email/confirm/page.tsx', import.meta.url), 'utf8');
const compiled = esbuild.transformSync(pageSource, { loader: 'tsx', jsx: 'automatic', format: 'esm' });
const compiledUrl = new URL('../scripts/.confirm-page.compiled.mjs', import.meta.url);
fs.writeFileSync(compiledUrl, compiled.code);
const Page = (await import(compiledUrl.href)).default;
const config = require('../next.config.js');
const headers = await config.headers();
const confirmHeaders = headers.find((item) => item.source === '/email/confirm').headers;
assert.equal(confirmHeaders.find((item) => item.key === 'Cache-Control').value, 'no-store');
assert.equal(confirmHeaders.find((item) => item.key === 'Referrer-Policy').value, 'no-referrer');

async function renderAt(url) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url });
  global.window = dom.window;
  global.document = dom.window.document;
  global.HTMLElement = dom.window.HTMLElement;
  global.Node = dom.window.Node;
  Object.defineProperty(global, 'navigator', { value: dom.window.navigator, configurable: true });
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const fetches = [];
  dom.window.fetch = async (input) => {
    fetches.push(String(input));
    return new Response(JSON.stringify({ ok: false }), { status: 500 });
  };
  const root = createRoot(dom.window.document.getElementById('root'));
  await act(async () => {
    root.render(React.createElement(Page));
  });
  return { dom, fetches, root };
}

const inert = await renderAt('https://myfinediet.com/email/confirm?t=query-token');
assert.equal(inert.fetches.length, 0);
assert.equal(inert.dom.window.document.querySelector('button').disabled, true);
inert.root.unmount();

const ready = await renderAt(`https://myfinediet.com/email/confirm#t=${encodeURIComponent(token)}`);
assert.equal(ready.fetches.length, 0);
assert.equal(ready.dom.window.location.hash, '');
assert.equal(ready.dom.window.location.pathname, '/email/confirm');
assert.equal(ready.dom.window.document.querySelector('button').disabled, false);
ready.root.unmount();
fs.unlinkSync(compiledUrl);

await new Promise((resolve) => {
  const probe = http.createServer((_request, response) => {
    response.writeHead(500);
    response.end();
  });
  probe.listen(0, '127.0.0.1', () => probe.close(resolve));
});

console.log(JSON.stringify({ ok: true, providerCalls: providerCalls.length, routeCalls: calls.length }));
