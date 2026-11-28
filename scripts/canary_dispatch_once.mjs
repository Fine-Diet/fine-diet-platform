// Private one-shot dispatch.
// Offline validation (--offline-validate --pin) proves the binding mechanism
// against a fixture. Execution (--send-once alone) reads only the fixed local
// pin created later by --bind-execution, after a reviewed deployment and a
// fresh row exist. Caller environment cannot replace either pin.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const PROJECT_ID = 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I';
export const GRANT_ID = 'e107f122-a0cd-4ba7-a004-d17a97815619';
export const RETIRED_ROW = 'ead00c5b-7ea8-4d41-a730-d671a0dc0b27';
export const CANONICAL_ORIGIN = 'https://myfinediet.com';
export const EXECUTION_PIN_PATH = path.join(os.homedir(), '.fine-diet-canary-dispatch', 'execution-pin.json');

const PIN_KEYS = [
  'authorization_expires_at',
  'campaign',
  'deployment_id',
  'environment',
  'grant',
  'kind',
  'origin',
  'project_id',
  'row_id',
];
const CAMPAIGN = {
  doi: 'newsletter_double_opt_in',
  welcome: 'email_consent_confirmed',
};
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PARSER = path.join(HERE, 'canary_dispatch_secret.py');
const ROW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function finish(body, code = 0) {
  process.stdout.write(`${JSON.stringify(body)}\n`);
  process.exit(code);
}

export function canonicalPinBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return '';
  const keys = Object.keys(body);
  if (keys.length !== PIN_KEYS.length || PIN_KEYS.some((key) => !Object.prototype.hasOwnProperty.call(body, key))) {
    return '';
  }
  return JSON.stringify(Object.fromEntries(PIN_KEYS.map((key) => [key, body[key]])));
}

export function pinDigest(body) {
  const canonical = canonicalPinBody(body);
  if (!canonical) return '';
  return createHash('sha256').update(canonical).digest('hex');
}

export function sealPin(body) {
  return { body, body_sha256: pinDigest(body) };
}

function originAllowed(origin, mode) {
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return false;
  if (mode === 'offline') return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port !== '';
  return origin === CANONICAL_ORIGIN;
}

export function evaluatePin(record, mode, now = Date.now(), caller = {}) {
  if (!record || typeof record.body !== 'object') return { ok: false, reason: 'pin_absent' };
  const digest = pinDigest(record.body);
  if (!digest || record.body_sha256 !== digest) return { ok: false, reason: 'pin_integrity' };
  const body = record.body;
  if (body.grant !== GRANT_ID || body.project_id !== PROJECT_ID || body.environment !== 'production') {
    return { ok: false, reason: 'pin_unapproved' };
  }
  if (!Object.prototype.hasOwnProperty.call(CAMPAIGN, body.kind) || body.campaign !== CAMPAIGN[body.kind]) {
    return { ok: false, reason: 'kind' };
  }
  if (!/^dpl_[A-Za-z0-9]+$/.test(body.deployment_id)) return { ok: false, reason: 'deployment' };
  if (!ROW_ID.test(body.row_id)) return { ok: false, reason: 'row' };
  if (body.row_id === RETIRED_ROW) return { ok: false, reason: 'retired_row' };
  const expires = Date.parse(body.authorization_expires_at);
  if (!Number.isFinite(expires) || now >= expires) return { ok: false, reason: 'grant_expired' };
  if (!originAllowed(body.origin, mode)) return { ok: false, reason: 'host' };
  const compared = [
    ['FD_CANARY_PROJECT_ID', body.project_id],
    ['FD_CANARY_DEPLOYMENT_ID', body.deployment_id],
    ['FD_CANARY_DOI_ROW', body.row_id],
    ['FD_CANARY_DISPATCH_ORIGIN', body.origin],
    ['FD_CANARY_KIND', body.kind],
  ];
  for (const [name, expected] of compared) {
    if (caller[name] && caller[name] !== expected) return { ok: false, reason: 'target_override' };
  }
  return {
    ok: true,
    origin: body.origin,
    row: body.row_id,
    kind: body.kind,
    deployment: body.deployment_id,
  };
}

function readPin(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function parseHiddenSecret(raw) {
  let body = String(raw);
  if (body.endsWith('\r\n')) body = body.slice(0, -2);
  else if (body.endsWith('\n') || body.endsWith('\r')) body = body.slice(0, -1);
  if (body.trim() !== body || !/^[0-9a-f]{64}$/.test(body)) return '';
  return body;
}

export function readHiddenDispatchSecret(status, stdout) {
  if (status !== 0) return { ok: false, reason: 'entry_cancelled' };
  const matched = String(stdout || '').match(/text returned:(.*)$/s);
  if (!matched) return { ok: false, reason: 'entry_rejected' };
  const secret = parseHiddenSecret(matched[1]);
  const checked = spawnSync('python3', [PARSER, '--stdin'], {
    input: matched[1],
    encoding: 'utf8',
    timeout: 3000,
  });
  const visible = `${checked.stdout || ''}${checked.stderr || ''}`;
  if (!secret || checked.status !== 0 || visible.includes(secret)) {
    return { ok: false, reason: 'entry_rejected' };
  }
  return { ok: true, secret };
}

function hiddenAnswer(offline) {
  if (offline && process.env.FD_CANARY_DISPATCH_STUB === '1') {
    return {
      status: Number(process.env.FD_CANARY_HIDDEN_STATUS ?? '0'),
      stdout: process.env.FD_CANARY_HIDDEN_STDOUT ?? '',
    };
  }
  return spawnSync('osascript', ['-e', [
    'display dialog "Enter the existing Production EMAIL_CANARY_DISPATCH_SECRET. It stays hidden."',
    'default answer ""',
    'with hidden answer',
    'buttons {"Cancel","Send once"}',
    'default button "Send once"',
    'with title "Fine Diet DOI"',
  ].join(' ')], { encoding: 'utf8' });
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] || '' : '';
}

function callerEnv() {
  return {
    FD_CANARY_PROJECT_ID: process.env.FD_CANARY_PROJECT_ID || '',
    FD_CANARY_DEPLOYMENT_ID: process.env.FD_CANARY_DEPLOYMENT_ID || '',
    FD_CANARY_DOI_ROW: process.env.FD_CANARY_DOI_ROW || '',
    FD_CANARY_DISPATCH_ORIGIN: process.env.FD_CANARY_DISPATCH_ORIGIN || '',
    FD_CANARY_KIND: process.env.FD_CANARY_KIND || '',
  };
}

async function dispatch(target) {
  const dialog = hiddenAnswer(target.mode === 'offline');
  const accepted = readHiddenDispatchSecret(dialog.status ?? 1, dialog.stdout || '');
  if (!accepted.ok) finish({ ok: false, reason: accepted.reason }, 2);
  let secret = accepted.secret;
  try {
    const response = await fetch(`${target.origin}/api/communications/process-email-outbox`, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
      headers: {
        authorization: `Bearer ${secret}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ kind: target.kind, id: target.row }),
    });
    secret = '';
    const text = await response.text();
    let body = null;
    try { body = JSON.parse(text); } catch { body = null; }
    finish({
      ok: true,
      http: response.status,
      redirected: response.redirected,
      deployment: target.deployment,
      kind: target.kind,
      processed: body && 'processed' in body ? body.processed : null,
      sent: body && 'sent' in body ? body.sent : null,
      failed: body && 'failed' in body ? body.failed : null,
      error: body && typeof body.error === 'string' ? body.error.slice(0, 80) : null,
    });
  } finally {
    secret = '';
  }
}

async function main() {
  const offline = process.argv.includes('--offline-validate');
  const send = process.argv.includes('--send-once');
  const bind = process.argv.includes('--bind-execution');
  const pinArg = option('--pin');
  const approval = option('--approval');
  if (bind) {
    if (send || offline || pinArg) finish({ ok: false, reason: 'pin_mode' }, 2);
    const record = readPin(approval);
    const target = evaluatePin(record, 'execution', Date.now(), callerEnv());
    if (!target.ok) finish({ ok: false, reason: target.reason }, 2);
    mkdirSync(path.dirname(EXECUTION_PIN_PATH), { recursive: true });
    writeFileSync(EXECUTION_PIN_PATH, `${JSON.stringify(record)}\n`);
    finish({ ok: true, bound: true });
  }
  if (!send) finish({ ok: false, reason: 'not_armed_for_send' }, 2);
  if (offline !== Boolean(pinArg)) finish({ ok: false, reason: 'pin_mode' }, 2);
  const mode = offline ? 'offline' : 'execution';
  const record = readPin(offline ? pinArg : EXECUTION_PIN_PATH);
  const target = evaluatePin(record, mode, Date.now(), callerEnv());
  if (!target.ok) finish({ ok: false, reason: target.reason }, 2);
  await dispatch({ ...target, mode });
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch(() => finish({ ok: false, reason: 'dispatch_failed' }, 2));
}
