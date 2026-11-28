import { EMAIL_CONSENT_TTL_MS } from '../emailConsent';

export const RESEND_IDEMPOTENCY_SAFE_WINDOW_MS = 23 * 60 * 60 * 1000;

export function getProviderRetrySafeBefore(now = Date.now()): string {
  return new Date(now - RESEND_IDEMPOTENCY_SAFE_WINDOW_MS).toISOString();
}

export function getEmailConsentRetry(attempt: number, now = Date.now()): { retryAt: string | null; exhausted: boolean } {
  if (attempt >= 3) return { retryAt: null, exhausted: true };
  const delayMs = attempt === 1 ? 60_000 : 5 * 60_000;
  return { retryAt: new Date(now + delayMs).toISOString(), exhausted: false };
}

export function isEmailConsentExpired(createdAt: unknown, now = Date.now()): boolean {
  if (typeof createdAt !== 'string') return true;
  const createdAtMs = Date.parse(createdAt);
  return !Number.isFinite(createdAtMs) || createdAtMs + EMAIL_CONSENT_TTL_MS <= now;
}
