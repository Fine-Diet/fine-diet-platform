import {
  CONSENT_COOKIE,
  hasGlobalPrivacyControl,
  isMeasurementId,
  JOURNEY_COOKIE,
  parseConsent,
  readCookie,
} from './consent';

export function isMeasurementEnabled(): boolean {
  return process.env.NEXT_PUBLIC_MARKETING_MEASUREMENT === 'on';
}

/** Allowed browser origins: the request's own origin and the configured site URL. */
export function isSameOriginRequest(request: { headers: Headers; url: string }): boolean {
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin') return false;
  const origin = request.headers.get('origin');
  if (!origin) return false;
  const allowed = new Set<string>();
  try {
    allowed.add(new URL(request.url).origin);
  } catch {
    return false;
  }
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  if (site) {
    try {
      allowed.add(new URL(site).origin);
    } catch {
      // An invalid site URL adds nothing.
    }
  }
  return allowed.has(origin);
}

export function isJsonRequest(headers: Headers): boolean {
  const type = headers.get('content-type') ?? '';
  return type.split(';')[0].trim().toLowerCase() === 'application/json';
}

/** Consent is effective only when granted and GPC is not asserted. */
export function hasEffectiveConsent(headers: Headers): boolean {
  if (hasGlobalPrivacyControl(headers)) return false;
  return parseConsent(readCookie(headers.get('cookie'), CONSENT_COOKIE)) === 'granted';
}

export function readJourneyCookie(headers: Headers): string | null {
  const value = readCookie(headers.get('cookie'), JOURNEY_COOKIE);
  return isMeasurementId(value) ? value : null;
}

/**
 * The consented journey to attribute a server-side milestone to, or null.
 * Accepts plain header values so pages-router handlers can use it.
 */
export function consentedJourneyFromHeaders(cookieHeader: string | undefined, gpcHeader: string | string[] | undefined): string | null {
  if (!isMeasurementEnabled()) return null;
  const gpc = Array.isArray(gpcHeader) ? gpcHeader[0] : gpcHeader;
  if (gpc?.trim() === '1') return null;
  if (parseConsent(readCookie(cookieHeader, CONSENT_COOKIE)) !== 'granted') return null;
  const journey = readCookie(cookieHeader, JOURNEY_COOKIE);
  return isMeasurementId(journey) ? journey : null;
}

export function hasPreviewCookie(headers: Headers): boolean {
  const cookies = headers.get('cookie') ?? '';
  return /(^|;\s*)(__prerender_bypass|__next_preview_data)=/.test(cookies);
}

export function hasSupabaseAuthCookie(headers: Headers): boolean {
  const cookies = headers.get('cookie') ?? '';
  return /(^|;\s*)sb-[a-z0-9-]+-auth-token(\.\d+)?=/i.test(cookies);
}
