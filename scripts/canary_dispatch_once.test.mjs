import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { GRANT_ID, PROJECT_ID, sealPin } from './canary_dispatch_once.mjs';

const launcher = 'scripts/canary_dispatch_once.mjs';
const secret = 'ab'.repeat(32);
const row = '11111111-1111-4111-8111-111111111111';
const otherRow = '22222222-2222-4222-8222-222222222222';
const deployment = 'dpl_offlineReviewed0001';
const otherDeployment = 'dpl_wellFormedOther0001';

function pin(overrides = {}) {
  const body = {
    authorization_expires_at: '2099-01-01T00:00:00.000Z',
    campaign: 'newsletter_double_opt_in',
    deployment_id: deployment,
    environment: 'production',
    grant: GRANT_ID,
    kind: 'doi',
    origin: 'http://127.0.0.1:9',
    project_id: PROJECT_ID,
    row_id: row,
    ...overrides,
  };
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'fd-pin-')), 'pin.json');
  writeFileSync(file, JSON.stringify(sealPin(body)));
  return file;
}

function run(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [launcher, ...args], {
      env: { PATH: process.env.PATH || '', ...env },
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

test('execution binding ignores caller targets when no execution pin exists', async () => {
  let hits = 0;
  const server = http.createServer((_request, response) => {
    hits += 1;
    response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  try {
    const result = await run(['--send-once'], {
      FD_CANARY_PROJECT_ID: PROJECT_ID,
      FD_CANARY_DEPLOYMENT_ID: deployment,
      FD_CANARY_DOI_ROW: row,
      FD_CANARY_DISPATCH_ORIGIN: `http://127.0.0.1:${address.port}`,
      FD_CANARY_KIND: 'doi',
      FD_CANARY_DISPATCH_STUB: '1',
      FD_CANARY_HIDDEN_STDOUT: `button returned:Send once, text returned:${secret}\n`,
    });
    assert.equal(result.status, 2);
    assert.equal(JSON.parse(result.stdout).reason, 'pin_absent');
    assert.equal(hits, 0);
    assert.equal(result.stdout.includes(secret), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('offline pin binding accepts only the exact fixture target', async () => {
  let hits = 0;
  const server = http.createServer((request, response) => {
    hits += 1;
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/api/communications/process-email-outbox');
      assert.equal(request.headers.authorization, `Bearer ${secret}`);
      assert.equal(Buffer.concat(chunks).toString('utf8'), JSON.stringify({ kind: 'doi', id: row }));
      response.writeHead(302, { location: '/followed' });
      response.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const hidden = {
    FD_CANARY_DISPATCH_STUB: '1',
    FD_CANARY_HIDDEN_STDOUT: `button returned:Send once, text returned:${secret}\n`,
  };
  try {
    const exact = await run(['--offline-validate', '--send-once', '--pin', pin({ origin })], hidden);
    const summary = JSON.parse(exact.stdout);
    assert.equal(exact.status, 0);
    assert.equal(summary.http, 302);
    assert.equal(summary.redirected, false);
    assert.equal(summary.deployment, deployment);
    assert.equal(hits, 1);
    assert.equal(exact.stdout.includes(secret), false);

    const cases = [
      [pin({ origin }), { FD_CANARY_DEPLOYMENT_ID: otherDeployment }, 'target_override'],
      [pin({ origin }), { FD_CANARY_DOI_ROW: otherRow }, 'target_override'],
      [pin({ origin }), { FD_CANARY_DISPATCH_ORIGIN: 'http://127.0.0.1:1' }, 'target_override'],
      [pin({ origin, kind: 'welcome', campaign: 'newsletter_double_opt_in' }), {}, 'kind'],
      [pin({ origin: 'https://example.invalid' }), {}, 'host'],
      [pin({ authorization_expires_at: '2000-01-01T00:00:00.000Z', origin }), {}, 'grant_expired'],
      [pin({ row_id: 'ead00c5b-7ea8-4d41-a730-d671a0dc0b27', origin }), {}, 'retired_row'],
      [pin({ origin }), { FD_CANARY_HIDDEN_STATUS: '1', FD_CANARY_HIDDEN_STDOUT: '' }, 'entry_cancelled'],
      [pin({ origin }), { FD_CANARY_HIDDEN_STDOUT: `button returned:Send once, text returned: ${secret}\n` }, 'entry_rejected'],
    ];
    for (const [file, extra, reason] of cases) {
      const before = hits;
      const result = await run(['--offline-validate', '--send-once', '--pin', file], {
        FD_CANARY_DISPATCH_STUB: '1',
        FD_CANARY_HIDDEN_STDOUT: hidden.FD_CANARY_HIDDEN_STDOUT,
        ...extra,
      });
      assert.equal(JSON.parse(result.stdout).reason, reason);
      assert.equal(result.status, 2);
      assert.equal(hits, before);
      assert.equal(result.stdout.includes(secret), false);
    }

    const missing = await run(['--offline-validate', '--send-once']);
    assert.equal(JSON.parse(missing.stdout).reason, 'pin_mode');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('binding execution refuses an offline fixture and does not replace the pin', async () => {
  const result = await run(['--bind-execution', '--approval', pin()]);
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).reason, 'host');
});
