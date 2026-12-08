import { createHash, timingSafeEqual } from 'crypto';
import { isIP } from 'net';

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TOKEN_MAX_LENGTH = 2048;
const SITEVERIFY_TIMEOUT_MS = 3500;
const IP_WINDOW_MS = 60_000;
const EMAIL_WINDOW_MS = 15 * 60_000;
const IP_LIMIT = 12;
const EMAIL_LIMIT = 4;
const MAX_RATE_BUCKETS = 10_000;

type RateBucket = { count: number; resetAt: number };
const rateBuckets = new Map<string, RateBucket>();
let rateLimitChecks = 0;

export type TurnstileResult =
  | { ok: true }
  | { ok: false; reason: 'missing' | 'not_configured' | 'invalid' | 'unavailable' };

export function isTrustedAcquisitionIngress(
  headers: Headers,
): { ok: true } | { ok: false; reason: 'not_configured' | 'untrusted' } {
  if (process.env.NODE_ENV !== 'production') return { ok: true };
  const expected = process.env.ACQUISITION_EDGE_SECRET;
  const received = headers.get('x-fd-edge-auth') || '';
  if (!expected || expected.length < 32) return { ok: false, reason: 'not_configured' };
  if (!received || received.length > 512) return { ok: false, reason: 'untrusted' };
  const expectedBytes = Buffer.from(expected);
  const receivedBytes = Buffer.from(received);
  if (expectedBytes.length !== receivedBytes.length || !timingSafeEqual(expectedBytes, receivedBytes)) {
    return { ok: false, reason: 'untrusted' };
  }
  return { ok: true };
}

export function getTrustedClientIp(
  request: Pick<Request, 'headers'> & { ip?: string | null },
  ingressVerified = false,
): string | null {
  const platformIp = request.ip?.trim();
  if (platformIp && isIP(platformIp)) return platformIp;
  // Forwarded headers are trusted only after a private edge secret has proven
  // the request crossed the configured edge. The edge must strip caller copies
  // and overwrite cf-connecting-ip before adding x-fd-edge-auth.
  if (!ingressVerified) return null;
  const edgeIp = request.headers.get('cf-connecting-ip')?.trim();
  return edgeIp && isIP(edgeIp) ? edgeIp : null;
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function consumeBucket(key: string, limit: number, windowMs: number, now: number): number {
  const current = rateBuckets.get(key);
  if (!current || current.resetAt <= now) {
    if (!current && rateBuckets.size >= MAX_RATE_BUCKETS) {
      return Math.max(1, Math.ceil(windowMs / 1000));
    }
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return 0;
  }
  if (current.count >= limit) return Math.max(1, Math.ceil((current.resetAt - now) / 1000));
  current.count += 1;
  return 0;
}

/**
 * Process-local defense in depth. Turnstile remains the primary public abuse
 * control; this short-window limiter is intentionally not described as a
 * distributed/global quota for serverless deployments.
 */
export function checkPublicAcquisitionRateLimit(
  request: Pick<Request, 'headers'> & { ip?: string | null },
  email: string,
  now = Date.now(),
  ingressVerified = false,
): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  rateLimitChecks += 1;
  if (rateLimitChecks % 256 === 0 || rateBuckets.size >= MAX_RATE_BUCKETS) {
    rateBuckets.forEach((value, key) => {
      if (value.resetAt <= now) rateBuckets.delete(key);
    });
  }

  const ip = getTrustedClientIp(request, ingressVerified);
  let retryAfterSeconds = 0;
  if (ip) retryAfterSeconds = consumeBucket(`ip:${hash(ip)}`, IP_LIMIT, IP_WINDOW_MS, now);
  retryAfterSeconds = Math.max(
    retryAfterSeconds,
    consumeBucket(`email:${hash(email.trim().toLowerCase())}`, EMAIL_LIMIT, EMAIL_WINDOW_MS, now),
  );
  return retryAfterSeconds > 0
    ? { allowed: false, retryAfterSeconds }
    : { allowed: true };
}

/**
 * Process-local limiter for a hashed identifier under a named scope, with the
 * same bucket store and bounds as the acquisition limiter.
 */
export function checkScopedRateLimit(
  scope: string,
  identifier: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  rateLimitChecks += 1;
  if (rateLimitChecks % 256 === 0 || rateBuckets.size >= MAX_RATE_BUCKETS) {
    rateBuckets.forEach((value, key) => {
      if (value.resetAt <= now) rateBuckets.delete(key);
    });
  }
  const retryAfterSeconds = consumeBucket(`${scope}:${hash(identifier)}`, limit, windowMs, now);
  return retryAfterSeconds > 0 ? { allowed: false, retryAfterSeconds } : { allowed: true };
}

export async function readBoundedText(
  request: Pick<Request, 'headers' | 'body'>,
  maxBytes = 32 * 1024,
): Promise<{ ok: true; value: string } | { ok: false; reason: 'too_large' | 'invalid_json' }> {
  const rawLength = request.headers.get('content-length');
  if (rawLength && /^\d+$/.test(rawLength) && Number(rawLength) > maxBytes) {
    await request.body?.cancel().catch(() => undefined);
    return { ok: false, reason: 'too_large' };
  }
  if (!request.body) return { ok: false, reason: 'invalid_json' };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return { ok: true, value: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
}

export async function readBoundedJson(
  request: Pick<Request, 'headers' | 'body'>,
  maxBytes = 32 * 1024,
): Promise<{ ok: true; value: unknown } | { ok: false; reason: 'too_large' | 'invalid_json' }> {
  const raw = await readBoundedText(request, maxBytes);
  if (!raw.ok) return raw;
  try { return { ok: true, value: JSON.parse(raw.value) }; }
  catch { return { ok: false, reason: 'invalid_json' }; }
}

function allowedHostnames(): Set<string> {
  const configured = process.env.TURNSTILE_ALLOWED_HOSTNAMES
    ?.split(',')
    .map((hostname) => hostname.trim().toLowerCase())
    .filter(Boolean);
  if (configured?.length) return new Set(configured);

  const hostnames = new Set<string>();
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  if (siteUrl) {
    try {
      hostnames.add(new URL(siteUrl).hostname.toLowerCase());
    } catch {
      return new Set();
    }
  }
  if (process.env.NODE_ENV !== 'production') hostnames.add('localhost');
  return hostnames;
}

export async function verifyTurnstileToken(
  token: string | undefined,
  expectedAction: string,
): Promise<TurnstileResult> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) {
    return process.env.NODE_ENV === 'production'
      ? { ok: false, reason: 'not_configured' }
      : { ok: true };
  }
  if (!token || token.length > TOKEN_MAX_LENGTH) return { ok: false, reason: 'missing' };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SITEVERIFY_TIMEOUT_MS);
  try {
    const response = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token }),
      signal: controller.signal,
    });
    if (!response.ok) return { ok: false, reason: 'unavailable' };
    const result = await response.json() as { success?: boolean; action?: string; hostname?: string };
    const hosts = allowedHostnames();
    if (!result.success || result.action !== expectedAction || !result.hostname || !hosts.has(result.hostname.toLowerCase())) {
      return { ok: false, reason: 'invalid' };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'unavailable' };
  } finally {
    clearTimeout(timeout);
  }
}

export function resetPublicAcquisitionRateLimitForTests(): void {
  rateBuckets.clear();
  rateLimitChecks = 0;
}
