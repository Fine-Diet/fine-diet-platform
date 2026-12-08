/**
 * Analytics consent and the short-lived measurement identifiers.
 *
 * fd_analytics_consent records the visitor's choice and is readable by the
 * page so the banner can render. fd_aj (journey, at most 30 days from first
 * consented touch) and fd_as (session, 30 minutes sliding) are random,
 * HttpOnly and set only by the server after consent. They are independent of
 * fd_sid, auth and checkout.
 */

export const CONSENT_COOKIE = 'fd_analytics_consent';
export const JOURNEY_COOKIE = 'fd_aj';
export const SESSION_COOKIE = 'fd_as';

export const CONSENT_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;
export const JOURNEY_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_MAX_AGE_SECONDS = 30 * 60;

export const CONSENT_CHANGED_EVENT = 'fd:analytics-consent-changed';
export const OPEN_SETTINGS_EVENT = 'fd:analytics-settings-open';

export type ConsentChoice = 'granted' | 'denied';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function isMeasurementId(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_V4.test(value);
}

export function parseConsent(value: string | null | undefined): ConsentChoice | null {
  return value === 'granted' || value === 'denied' ? value : null;
}

export function readCookie(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      const raw = part.slice(index + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function hasGlobalPrivacyControl(headers: Headers): boolean {
  return headers.get('sec-gpc')?.trim() === '1';
}

interface CookieOptions {
  maxAge: number;
  httpOnly: boolean;
  secure: boolean;
}

export function serializeCookie(name: string, value: string, options: CookieOptions): string {
  const parts = [`${name}=${encodeURIComponent(value)}`, 'Path=/', `Max-Age=${Math.max(0, Math.floor(options.maxAge))}`, 'SameSite=Lax'];
  if (options.httpOnly) parts.push('HttpOnly');
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookie(name: string, secure: boolean, httpOnly = true): string {
  return serializeCookie(name, '', { maxAge: 0, httpOnly, secure });
}

/** Secure on HTTPS requests and always outside local development. */
export function shouldUseSecureCookies(requestUrl: string): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  try {
    return new URL(requestUrl).protocol === 'https:';
  } catch {
    return true;
  }
}
