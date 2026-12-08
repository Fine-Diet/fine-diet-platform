import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import {
  clearCookie,
  CONSENT_COOKIE,
  CONSENT_MAX_AGE_SECONDS,
  hasGlobalPrivacyControl,
  JOURNEY_COOKIE,
  parseConsent,
  readCookie,
  serializeCookie,
  SESSION_COOKIE,
  shouldUseSecureCookies,
} from '@/lib/marketing/consent';
import { isJsonRequest, isSameOriginRequest } from '@/lib/marketing/requestPolicy';
import { isTrustedAcquisitionIngress, readBoundedJson } from '@/lib/security/publicAcquisition';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const consentSchema = z.object({ choice: z.enum(['granted', 'denied']) }).strict();

/**
 * POST /api/analytics/consent
 *
 * Records the analytics choice. Production requires the same trusted edge as
 * the event route before any cookie is written. Declining or withdrawing
 * clears the journey and session identifiers. A Global Privacy Control signal
 * is treated as a decline regardless of the requested choice. Checkout and
 * sign-in do not read this cookie.
 */
export async function POST(request: NextRequest) {
  const noStore = { 'Cache-Control': 'no-store' };
  const ingress = isTrustedAcquisitionIngress(request.headers);
  if (!ingress.ok) {
    const status = ingress.reason === 'not_configured' ? 503 : 403;
    const response = NextResponse.json({ outcome: 'refused:ingress' }, { status, headers: noStore });
    response.headers.set('X-FD-Measurement', 'refused:ingress');
    return response;
  }
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: noStore });
  if (!isJsonRequest(request.headers)) return NextResponse.json({ error: 'Unsupported media type' }, { status: 415, headers: noStore });
  const body = await readBoundedJson(request, 512);
  if (!body.ok) return NextResponse.json({ error: 'Invalid request' }, { status: body.reason === 'too_large' ? 413 : 400, headers: noStore });
  const parsed = consentSchema.safeParse(body.value);
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400, headers: noStore });

  const gpc = hasGlobalPrivacyControl(request.headers);
  const choice = gpc ? 'denied' : parsed.data.choice;
  const secure = shouldUseSecureCookies(request.url);
  const response = NextResponse.json({ choice, gpc }, { status: 200, headers: noStore });
  response.headers.append('Set-Cookie', serializeCookie(CONSENT_COOKIE, choice, { maxAge: CONSENT_MAX_AGE_SECONDS, httpOnly: false, secure }));
  // A grant that follows anything other than an existing grant starts a fresh
  // journey, so identifiers restored by a request in flight during a decline
  // are never resumed.
  const cookies = request.headers.get('cookie');
  const previous = parseConsent(readCookie(cookies, CONSENT_COOKIE));
  const lingering = readCookie(cookies, JOURNEY_COOKIE) !== null || readCookie(cookies, SESSION_COOKIE) !== null;
  if (choice === 'denied' || (previous !== 'granted' && lingering)) {
    response.headers.append('Set-Cookie', clearCookie(JOURNEY_COOKIE, secure));
    response.headers.append('Set-Cookie', clearCookie(SESSION_COOKIE, secure));
  }
  return response;
}
