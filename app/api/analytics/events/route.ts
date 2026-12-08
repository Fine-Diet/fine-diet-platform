import { randomUUID } from 'crypto';

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

import { getCurrentUserWithRoleFromMiddleware } from '@/lib/authServer';
import {
  clearCookie,
  isMeasurementId,
  JOURNEY_COOKIE,
  JOURNEY_MAX_AGE_SECONDS,
  readCookie,
  serializeCookie,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  shouldUseSecureCookies,
} from '@/lib/marketing/consent';
import {
  hasEffectiveConsent,
  hasPreviewCookie,
  hasSupabaseAuthCookie,
  isJsonRequest,
  isMeasurementEnabled,
  isSameOriginRequest,
  readJourneyCookie,
} from '@/lib/marketing/requestPolicy';
import { classifyAcquisition, classifyRoute, CTA_KEYS, isAutomatedUserAgent } from '@/lib/marketing/taxonomy';
import { consumeMarketingLimit } from '@/lib/marketing/rateLimit';
import { recordMarketingEvent, type MarketingEventRow } from '@/lib/marketing/writer';
import { getTrustedClientIp, isTrustedAcquisitionIngress, readBoundedJson } from '@/lib/security/publicAcquisition';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 4 * 1024;
const INTERNAL_ROLES = new Set(['admin', 'editor', 'staff', 'coach']);
const utmValue = z.string().max(100).nullable().optional();

const eventSchema = z
  .object({
    eventId: z.string().uuid(),
    type: z.enum(['page_view', 'cta_click', 'assessment_link']),
    path: z.string().min(1).max(512),
    referrerHost: z.string().max(253).nullable().optional(),
    utm: z.object({ source: utmValue, medium: utmValue, campaign: utmValue }).strict().optional(),
    cta: z.enum(CTA_KEYS).optional(),
    assessmentSessionId: z.string().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if ((value.type === 'cta_click') !== (value.cta !== undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'cta is required for cta_click only' });
    }
    if ((value.type === 'assessment_link') !== (value.assessmentSessionId !== undefined)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'assessmentSessionId is required for assessment_link only' });
    }
  });

function respond(status: number, outcome: string, cookies: string[] = []): NextResponse {
  const response = status === 204 ? new NextResponse(null, { status }) : NextResponse.json({ outcome }, { status });
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('X-FD-Measurement', outcome);
  for (const cookie of cookies) response.headers.append('Set-Cookie', cookie);
  return response;
}

function siteHost(request: NextRequest): string | null {
  const site = process.env.NEXT_PUBLIC_SITE_URL;
  try {
    return new URL(site || request.url).hostname;
  } catch {
    return null;
  }
}

/**
 * POST /api/analytics/events
 *
 * Consented first-party page views, allowlisted CTA clicks and assessment
 * links. Every policy drop returns 204 with no write. Stored values are the
 * coarse categories from lib/marketing/taxonomy; the server sets the time,
 * journey and session ids.
 */
export async function POST(request: NextRequest) {
  if (!isMeasurementEnabled()) return respond(204, 'skipped:disabled');

  const ingress = isTrustedAcquisitionIngress(request.headers);
  if (!ingress.ok) return respond(ingress.reason === 'not_configured' ? 503 : 403, 'refused:ingress');
  if (!isSameOriginRequest(request)) return respond(403, 'refused:origin');
  if (!isJsonRequest(request.headers)) return respond(415, 'refused:content_type');

  const body = await readBoundedJson(request, MAX_BODY_BYTES);
  if (!body.ok) return respond(body.reason === 'too_large' ? 413 : 400, `refused:${body.reason}`);
  const parsed = eventSchema.safeParse(body.value);
  if (!parsed.success) return respond(400, 'refused:invalid_payload');
  const event = parsed.data;

  if (!hasEffectiveConsent(request.headers)) {
    const cookies = request.headers.get('cookie') ?? '';
    const lingering = /(^|;\s*)(fd_aj|fd_as)=/.test(cookies);
    const secure = shouldUseSecureCookies(request.url);
    return respond(204, 'skipped:no_consent', lingering ? [clearCookie(JOURNEY_COOKIE, secure), clearCookie(SESSION_COOKIE, secure)] : []);
  }
  if (isAutomatedUserAgent(request.headers.get('user-agent'))) return respond(204, 'skipped:automated');
  if (hasPreviewCookie(request.headers)) return respond(204, 'skipped:preview');

  const route = classifyRoute(event.path);
  if (!route) return respond(204, 'skipped:excluded_route');
  if (event.type === 'assessment_link' && route.routeKey !== 'assessment') return respond(400, 'refused:invalid_payload');

  const ip = getTrustedClientIp(request, true);
  if (ip && !consumeMarketingLimit('ip', ip, 120, 60_000)) return respond(429, 'refused:rate_limited');
  const priorJourney = readJourneyCookie(request.headers);
  if (priorJourney && !consumeMarketingLimit('journey', priorJourney, 60, 60_000)) {
    return respond(429, 'refused:rate_limited');
  }
  // Minting is what inflates cohort denominators, so every new journey passes
  // its own per-IP and per-instance caps, and only minted ids may create one.
  const mayMintJourney = () =>
    (!ip || consumeMarketingLimit('new-journey-ip', ip, 30, 60 * 60_000)) &&
    consumeMarketingLimit('new-journey-instance', 'all', 600, 60_000);
  if (!priorJourney && !mayMintJourney()) return respond(429, 'refused:rate_limited');

  if (hasSupabaseAuthCookie(request.headers)) {
    const user = await getCurrentUserWithRoleFromMiddleware(request).catch(() => undefined);
    if (user === undefined) return respond(204, 'skipped:role_unknown');
    if (user && INTERNAL_ROLES.has(user.role)) return respond(204, 'skipped:internal');
  }

  const acquisition = classifyAcquisition({
    referrerHost: event.referrerHost ?? null,
    utmSource: event.utm?.source ?? null,
    utmMedium: event.utm?.medium ?? null,
    utmCampaign: event.utm?.campaign ?? null,
    siteHost: siteHost(request),
  });

  const priorSession = readCookie(request.headers.get('cookie'), SESSION_COOKIE);
  let journeyId = priorJourney ?? randomUUID();
  let sessionId = priorJourney && isMeasurementId(priorSession) ? priorSession : randomUUID();
  let createJourney = !priorJourney;

  const row = (): MarketingEventRow => ({
    eventId: event.eventId,
    journeyId,
    sessionId,
    eventType: event.type,
    routeKey: route.routeKey,
    landingKey: route.landingSlug,
    ctaKey: event.cta ?? null,
    source: acquisition.source,
    channel: acquisition.channel,
    campaignKey: acquisition.campaignKey,
    referrerCategory: acquisition.referrerCategory,
    trafficClass: route.probe ? 'probe' : 'visitor',
    assessmentSessionId: event.assessmentSessionId ?? null,
    createJourney,
  });

  let result;
  try {
    result = await recordMarketingEvent(row());
    if (result.status === 'journey_expired' || result.status === 'unknown_journey') {
      if (!mayMintJourney()) return respond(429, 'refused:rate_limited');
      journeyId = randomUUID();
      sessionId = randomUUID();
      createJourney = true;
      result = await recordMarketingEvent(row());
    }
  } catch {
    return respond(503, 'failed:write');
  }

  if (result.status === 'invalid') return respond(400, 'refused:invalid_payload');
  if (result.status === 'volume_limited') return respond(429, 'refused:volume_limited');
  if (result.status === 'journey_expired' || result.status === 'unknown_journey') return respond(503, 'failed:write');

  const secure = shouldUseSecureCookies(request.url);
  if (result.journeyDiscarded) {
    return respond(202, 'duplicate', [clearCookie(JOURNEY_COOKIE, secure), clearCookie(SESSION_COOKIE, secure)]);
  }

  const startedMs = result.journeyStartedAt ? Date.parse(result.journeyStartedAt) : Date.now();
  const elapsedSeconds = Number.isFinite(startedMs) ? Math.max(0, (Date.now() - startedMs) / 1000) : 0;
  const journeyMaxAge = Math.max(1, JOURNEY_MAX_AGE_SECONDS - elapsedSeconds);
  return respond(202, result.status, [
    serializeCookie(JOURNEY_COOKIE, journeyId, { maxAge: journeyMaxAge, httpOnly: true, secure }),
    serializeCookie(SESSION_COOKIE, sessionId, { maxAge: Math.min(SESSION_MAX_AGE_SECONDS, journeyMaxAge), httpOnly: true, secure }),
  ]);
}
