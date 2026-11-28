import { getEmailConsentRetry, getProviderRetrySafeBefore, isEmailConsentExpired, RESEND_IDEMPOTENCY_SAFE_WINDOW_MS } from '../emailConsentRetry';

describe('double-opt-in email delivery retries', () => {
  it('schedules bounded retries and stops after the third attempt', () => {
    expect(getEmailConsentRetry(1, 0)).toEqual({ retryAt: new Date(60_000).toISOString(), exhausted: false });
    expect(getEmailConsentRetry(2, 0)).toEqual({ retryAt: new Date(5 * 60_000).toISOString(), exhausted: false });
    expect(getEmailConsentRetry(3, 0)).toEqual({ retryAt: null, exhausted: true });
  });

  it('skips expired or malformed pending confirmation timestamps', () => {
    const now = Date.parse('2026-11-08T12:00:00.000Z');
    expect(isEmailConsentExpired('2026-11-05T12:00:00.000Z', now)).toBe(true);
    expect(isEmailConsentExpired('2026-11-08T11:00:00.000Z', now)).toBe(false);
    expect(isEmailConsentExpired('bad timestamp', now)).toBe(true);
    expect(isEmailConsentExpired(null, now)).toBe(true);
  });

  it('keeps the provider retry cutoff inside the documented idempotency retention window', () => {
    const now = Date.parse('2026-11-09T12:00:00.000Z');
    expect(RESEND_IDEMPOTENCY_SAFE_WINDOW_MS).toBe(23 * 60 * 60 * 1000);
    expect(getProviderRetrySafeBefore(now)).toBe('2026-11-08T13:00:00.000Z');
  });
});
