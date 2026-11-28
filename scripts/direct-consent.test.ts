import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GRANT_ID, PROJECT_ID, sealPin } from './canary_dispatch_once.mjs';
import { bearerMatches, isExactDispatchSecret } from '../lib/canaryDispatchSecret';
import {
  buildEmailConsentUrl,
  CANONICAL_EMAIL_ORIGIN,
  createEmailConsentToken,
  deriveDirectConsentDelivery,
  hashEmailConsentToken,
  renderEmailConsentMessage,
} from '../lib/emailConsent';

process.env.EMAIL_MANAGEMENT_SECRET = 'test-only-management-secret-32b';

const prefs = { productUpdates: true, nutritionInsights: false, programOffers: false, earlyAccess: false };
const token = createEmailConsentToken({
  personId: '6546a966-c7e5-4f23-b115-22ec4eca1814',
  email: 'person@example.invalid',
  source: 'footer_newsletter',
  eventType: 'newsletter_signup',
  preferences: prefs,
});
const hash = hashEmailConsentToken(token);
const stored = renderEmailConsentMessage('https://myfinediet.com', token).text;

test('direct fragment link is accepted and stored text is unchanged', () => {
  const result = deriveDirectConsentDelivery(stored, hash);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const rendered = renderEmailConsentMessage(CANONICAL_EMAIL_ORIGIN, token);
  assert.equal(result.text, stored);
  assert.equal(result.text, rendered.text);
  assert.equal(result.html, rendered.html);
  assert.equal(stored.includes(buildEmailConsentUrl(CANONICAL_EMAIL_ORIGIN, token)), true);
  assert.equal(result.html.includes('?'), false);
  assert.equal(stored.includes('?t='), false);
});

test('noncanonical ports, paths, query markers, and extra URLs fail closed', () => {
  const link = buildEmailConsentUrl(CANONICAL_EMAIL_ORIGIN, token);
  const cases = [
    stored.replace(link, link.replace('https://myfinediet.com', 'https://myfinediet.com:443')),
    stored.replace(link, link.replace('/email/confirm', '/email/../email/confirm')),
    stored.replace(link, link.replace('/email/confirm#', '/email/confirm?#')),
    `${stored}\nhttp://example.invalid/extra`,
    stored.replace('Please confirm', 'Please  confirm'),
  ];
  for (const candidate of cases) {
    assert.equal(deriveDirectConsentDelivery(candidate, hash).ok, false);
  }
});

test('query, host, expiry, and hash mismatches fail closed', () => {
  assert.equal(deriveDirectConsentDelivery(stored.replace('#t=', '?t='), hash).ok, false);
  assert.equal(deriveDirectConsentDelivery(stored.replace('https://myfinediet.com', 'https://www.myfinediet.com'), hash).ok, false);
  assert.equal(deriveDirectConsentDelivery(`${stored}\nhttps://myfinediet.com/email/confirm#t=${token}`, hash).ok, false);
  assert.equal(deriveDirectConsentDelivery(stored, '0'.repeat(64)).ok, false);
  const expired = createEmailConsentToken({
    personId: '6546a966-c7e5-4f23-b115-22ec4eca1814',
    email: 'person@example.invalid',
    source: 'footer_newsletter',
    eventType: 'newsletter_signup',
    preferences: prefs,
    now: Date.now() - (49 * 60 * 60 * 1000),
  });
  const expiredText = renderEmailConsentMessage('https://myfinediet.com', expired).text;
  assert.equal(deriveDirectConsentDelivery(expiredText, hashEmailConsentToken(expired)).ok, false);
});

test('dispatch secret accepts only 64 lowercase hex and compares the exact bearer', () => {
  const secret = 'ab'.repeat(32);
  assert.equal(isExactDispatchSecret(secret), true);
  assert.equal(isExactDispatchSecret(`${secret}\n`), false);
  assert.equal(isExactDispatchSecret(` ${secret}`), false);
  assert.equal(isExactDispatchSecret(secret.toUpperCase()), false);
  assert.equal(isExactDispatchSecret('x'.repeat(32)), false);
  assert.equal(bearerMatches(`Bearer ${secret}`, secret), true);
  assert.equal(bearerMatches(`Bearer ${secret} `, secret), false);
  assert.equal(bearerMatches(null, secret), false);
});

function fixturePin(overrides: Record<string, string>) {
  const body = {
    authorization_expires_at: '2099-01-01T00:00:00.000Z',
    campaign: 'newsletter_double_opt_in',
    deployment_id: 'dpl_offlineReviewed0001',
    environment: 'production',
    grant: GRANT_ID,
    kind: 'doi',
    origin: 'http://127.0.0.1:9',
    project_id: PROJECT_ID,
    row_id: '11111111-1111-4111-8111-111111111111',
    ...overrides,
  };
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'fd-pin-')), 'pin.json');
  writeFileSync(file, JSON.stringify(sealPin(body)));
  return file;
}

function launch(pinFile: string, env: Record<string, string>) {
  return spawnSync(process.execPath, ['scripts/canary_dispatch_once.mjs', '--offline-validate', '--send-once', '--pin', pinFile], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH || '',
      NODE_ENV: 'test',
      FD_CANARY_DISPATCH_STUB: '1',
      ...env,
    },
  });
}

function launchAsync(pinFile: string, env: Record<string, string>) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, ['scripts/canary_dispatch_once.mjs', '--offline-validate', '--send-once', '--pin', pinFile], {
      env: {
        PATH: process.env.PATH || '',
        NODE_ENV: 'test',
        FD_CANARY_DISPATCH_STUB: '1',
        ...env,
      },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('private launcher validates the hidden answer and does not follow redirects', async () => {
  const secret = 'ab'.repeat(32);
  const retired = launch(fixturePin({ row_id: 'ead00c5b-7ea8-4d41-a730-d671a0dc0b27' }), {
    FD_CANARY_HIDDEN_STDOUT: `button returned:Send once, text returned:${secret}\n`,
  });
  assert.equal(retired.status, 2);
  assert.equal(JSON.parse(retired.stdout).reason, 'retired_row');

  const cancelled = launch(fixturePin({}), {
    FD_CANARY_HIDDEN_STATUS: '1',
  });
  assert.equal(JSON.parse(cancelled.stdout).reason, 'entry_cancelled');

  let hits = 0;
  const server = http.createServer((request, response) => {
    hits += 1;
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/api/communications/process-email-outbox');
      assert.equal(request.headers.authorization, `Bearer ${secret}`);
      assert.equal(body, JSON.stringify({ kind: 'doi', id: '11111111-1111-4111-8111-111111111111' }));
      response.writeHead(302, { location: '/followed' });
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as { port: number }).port;
  try {
    const malformed = await launchAsync(fixturePin({ origin: `http://127.0.0.1:${port}` }), {
      FD_CANARY_HIDDEN_STDOUT: `button returned:Send once, text returned: ${secret}\n`,
    });
    assert.equal(JSON.parse(malformed.stdout).reason, 'entry_rejected');
    assert.equal(hits, 0);

    const sent = await launchAsync(fixturePin({ origin: `http://127.0.0.1:${port}` }), {
      FD_CANARY_HIDDEN_STDOUT: `button returned:Send once, text returned:${secret}\n`,
    });
    const summary = JSON.parse(sent.stdout);
    assert.equal(sent.status, 0);
    assert.equal(summary.http, 302);
    assert.equal(summary.redirected, false);
    assert.equal(hits, 1);
    assert.equal(sent.stdout.includes(secret), false);
    assert.equal((sent.stderr || '').includes(secret), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('prompt parser rejects trim, whitespace, and keeps one AppleScript terminator', () => {
  const secret = 'cd'.repeat(32);
  const script = 'scripts/canary_dispatch_secret.py';
  const run = (raw: string) => spawnSync('python3', [script, '--stdin'], { input: raw, encoding: 'utf8' });
  assert.equal(run(secret).status, 0);
  assert.equal(run(`${secret}\n`).status, 0);
  assert.equal(run(`${secret}\r`).status, 0);
  assert.equal(run(`${secret}\r\n`).status, 0);
  assert.equal(run(`${secret}\n\n`).status, 2);
  assert.equal(run(` ${secret}`).status, 2);
  assert.equal(run(secret.toUpperCase()).status, 2);
  assert.equal(run('').status, 2);
  assert.equal(run(secret).stdout.includes(secret), false);
});
