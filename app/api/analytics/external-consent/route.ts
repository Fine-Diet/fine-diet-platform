import { NextResponse } from 'next/server';
import { z } from 'zod';

import {
  CONSENT_MAX_AGE_SECONDS,
  hasGlobalPrivacyControl,
  serializeCookie,
  shouldUseSecureCookies,
} from '@/lib/marketing/consent';
import { isJsonRequest, isSameOriginRequest } from '@/lib/marketing/requestPolicy';
import {
  ADVERTISING_CONSENT_COOKIE,
  effectiveExternalConsent,
  EXTERNAL_CONSENT_COOKIE,
  externalHostAllowed,
  googleAnalyticsAvailable,
} from '@/lib/marketing/externalConsent';
import { readBoundedJson } from '@/lib/security/publicAcquisition';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Sec-GPC' };
const input = z.object({
  purpose: z.enum(['analytics', 'advertising']),
  choice: z.enum(['granted', 'denied']),
}).strict();

function readiness(request: Request) {
  const gpc = hasGlobalPrivacyControl(request.headers);
  return { analyticsAvailable: googleAnalyticsAvailable(request), gpc };
}

export function GET(request: Request) {
  const state = readiness(request);
  const consent = effectiveExternalConsent(request);
  if (!state.analyticsAvailable) consent.analytics = 'denied';
  return NextResponse.json({ ...state, ...consent }, { headers });
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  // Require the literal request origin in addition to the common request guard.
  if (!externalHostAllowed(url) || request.headers.get('origin') !== url.origin || !isSameOriginRequest(request)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers });
  }
  if (!isJsonRequest(request.headers)) return NextResponse.json({ error: 'Unsupported media type' }, { status: 415, headers });
  const body = await readBoundedJson(request, 256);
  if (!body.ok) return NextResponse.json({ error: 'Invalid request' }, { status: body.reason === 'too_large' ? 413 : 400, headers });
  const parsed = input.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400, headers });

  const state = readiness(request);
  const consent = effectiveExternalConsent(request);
  if (parsed.data.purpose === 'advertising') {
    // A dormant integration cannot collect a standing grant. Advertising
    // is denied by policy, independently of the analytics preference.
    if (parsed.data.choice === 'granted') {
      return NextResponse.json({ error: 'Advertising measurement is unavailable.' }, { status: 409, headers });
    }
    if (!state.analyticsAvailable) consent.analytics = 'denied';
    const response = NextResponse.json({ ...state, ...consent }, { headers });
    response.headers.set('Set-Cookie', serializeCookie(ADVERTISING_CONSENT_COOKIE, 'declined', {
      maxAge: CONSENT_MAX_AGE_SECONDS,
      httpOnly: true,
      secure: shouldUseSecureCookies(request.url),
    }));
    return response;
  }
  consent.analytics = state.analyticsAvailable && !state.gpc ? parsed.data.choice : 'denied';
  const response = NextResponse.json({ ...state, ...consent }, { headers });
  response.headers.set('Set-Cookie', serializeCookie(
    EXTERNAL_CONSENT_COOKIE,
    consent.analytics === 'granted' ? 'analytics-allowed' : 'analytics-declined',
    { maxAge: CONSENT_MAX_AGE_SECONDS, httpOnly: true, secure: shouldUseSecureCookies(request.url) },
  ));
  return response;
}
