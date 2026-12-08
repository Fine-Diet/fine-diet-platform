/** Consent and event routes with the database writer and auth lookup mocked. */
import { NextRequest } from 'next/server';

const mockRecord = jest.fn();
const mockGetUser = jest.fn();
jest.mock('@/lib/marketing/writer', () => ({ recordMarketingEvent: (...args: unknown[]) => mockRecord(...args) }));
jest.mock('@/lib/authServer', () => ({ getCurrentUserWithRoleFromMiddleware: (...args: unknown[]) => mockGetUser(...args) }));

import { POST as postEvent } from '@/app/api/analytics/events/route';
import { POST as postConsent } from '@/app/api/analytics/consent/route';
import { resetMarketingLimitsForTests } from '@/lib/marketing/rateLimit';

const ORIGIN = 'http://localhost:3000';
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15';
const JOURNEY = '3b0c6a8e-7d1f-4c2a-9e5b-1f2d3c4b5a69';
const SESSION = '8c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let counter = 0;
function eventId(): string {
  counter += 1;
  return `6f1e2d3c-4b5a-4968-8776-${counter.toString(16).padStart(12, '0')}`;
}

function eventRequest(body: unknown, headers: Record<string, string> = {}, raw?: string): NextRequest {
  return new NextRequest(`${ORIGIN}/api/analytics/events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      'user-agent': BROWSER_UA,
      cookie: 'fd_analytics_consent=granted',
      ...headers,
    },
    body: raw ?? JSON.stringify(body),
  });
}

function pageView(extra: Record<string, unknown> = {}) {
  return { eventId: eventId(), type: 'page_view', path: '/start/gut-reset', ...extra };
}

function setCookies(response: Response): string[] {
  const all = (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.();
  return all ?? (response.headers.get('set-cookie') ?? '').split(/,(?=\s*fd_)/);
}

const priorFlag = process.env.NEXT_PUBLIC_MARKETING_MEASUREMENT;

beforeEach(() => {
  jest.resetAllMocks();
  resetMarketingLimitsForTests();
  process.env.NEXT_PUBLIC_MARKETING_MEASUREMENT = 'on';
  mockRecord.mockResolvedValue({ status: 'stored', journeyStartedAt: new Date().toISOString() });
  mockGetUser.mockResolvedValue({ id: 'u', role: 'user' });
});

afterAll(() => {
  if (priorFlag === undefined) delete process.env.NEXT_PUBLIC_MARKETING_MEASUREMENT;
  else process.env.NEXT_PUBLIC_MARKETING_MEASUREMENT = priorFlag;
});

describe('POST /api/analytics/events', () => {
  it('stores a consented page view with server-minted, HttpOnly identifiers and only categories', async () => {
    const response = await postEvent(eventRequest(pageView({
      referrerHost: 'www.google.com',
      utm: { source: 'jane@example.com', medium: 'organic', campaign: 'jane-spring-promo' },
    })));
    expect(response.status).toBe(202);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const row = mockRecord.mock.calls[0][0];
    expect(row).toMatchObject({
      eventType: 'page_view', routeKey: 'start', landingKey: 'gut-reset', ctaKey: null,
      source: 'organic', channel: 'web', campaignKey: 'unregistered', referrerCategory: 'search', trafficClass: 'visitor',
    });
    expect(row.journeyId).toMatch(UUID_V4);
    expect(row.sessionId).toMatch(UUID_V4);
    expect(JSON.stringify(row)).not.toMatch(/jane|example\.com|google|spring|promo|Mozilla/);
    const cookies = setCookies(response);
    const journeyCookie = cookies.find((c) => c.startsWith('fd_aj='))!;
    const sessionCookie = cookies.find((c) => c.startsWith('fd_as='))!;
    expect(journeyCookie).toMatch(/HttpOnly/);
    expect(journeyCookie).toMatch(/SameSite=Lax/);
    expect(journeyCookie).toMatch(/Max-Age=259\d{4}/);
    expect(sessionCookie).toMatch(/Max-Age=1800/);
    expect(cookies.join(' ')).not.toMatch(/fd_sid/);
  });

  it('reuses a valid journey and session, and caps the journey cookie at 30 days from first touch', async () => {
    const tenDaysAgo = new Date(Date.now() - 10 * 86400_000).toISOString();
    mockRecord.mockResolvedValue({ status: 'stored', journeyStartedAt: tenDaysAgo });
    const response = await postEvent(eventRequest(pageView(), { cookie: `fd_analytics_consent=granted; fd_aj=${JOURNEY}; fd_as=${SESSION}` }));
    expect(response.status).toBe(202);
    expect(mockRecord.mock.calls[0][0]).toMatchObject({ journeyId: JOURNEY, sessionId: SESSION });
    const journeyCookie = setCookies(response).find((c) => c.startsWith('fd_aj='))!;
    const maxAge = Number(/Max-Age=(\d+)/.exec(journeyCookie)![1]);
    expect(maxAge).toBeGreaterThan(19 * 86400);
    expect(maxAge).toBeLessThanOrEqual(20 * 86400);
  });

  it('starts a new journey and session when the stored journey has expired', async () => {
    mockRecord
      .mockResolvedValueOnce({ status: 'journey_expired', journeyStartedAt: null })
      .mockResolvedValueOnce({ status: 'stored', journeyStartedAt: new Date().toISOString() });
    const response = await postEvent(eventRequest(pageView(), { cookie: `fd_analytics_consent=granted; fd_aj=${JOURNEY}; fd_as=${SESSION}` }));
    expect(response.status).toBe(202);
    const retry = mockRecord.mock.calls[1][0];
    expect(retry.journeyId).not.toBe(JOURNEY);
    expect(retry.sessionId).not.toBe(SESSION);
  });

  it.each([
    ['no consent cookie', { cookie: '' }, 'skipped:no_consent'],
    ['declined consent', { cookie: 'fd_analytics_consent=denied' }, 'skipped:no_consent'],
    ['Global Privacy Control', { 'sec-gpc': '1' }, 'skipped:no_consent'],
    ['an automated agent', { 'user-agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' }, 'skipped:automated'],
    ['a preview cookie', { cookie: 'fd_analytics_consent=granted; __prerender_bypass=1' }, 'skipped:preview'],
  ])('writes nothing for %s', async (_label, headers, outcome) => {
    const response = await postEvent(eventRequest(pageView(), headers as Record<string, string>));
    expect(response.status).toBe(204);
    expect(response.headers.get('x-fd-measurement')).toBe(outcome);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it.each([
    ['declined consent', { cookie: `fd_analytics_consent=denied; fd_aj=${JOURNEY}; fd_as=${SESSION}` }],
    ['Global Privacy Control', { cookie: `fd_analytics_consent=granted; fd_aj=${JOURNEY}`, 'sec-gpc': '1' }],
  ])('clears lingering identifiers on %s', async (_label, headers) => {
    const response = await postEvent(eventRequest(pageView(), headers as Record<string, string>));
    expect(response.status).toBe(204);
    const cookies = setCookies(response);
    expect(cookies.find((c) => c.startsWith('fd_aj='))).toMatch(/Max-Age=0/);
    expect(cookies.find((c) => c.startsWith('fd_as='))).toMatch(/Max-Age=0/);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it('creates a journey only for a server-minted id and replaces a forged cookie under the caps', async () => {
    await postEvent(eventRequest(pageView()));
    expect(mockRecord.mock.calls[0][0].createJourney).toBe(true);

    mockRecord.mockReset();
    mockRecord
      .mockResolvedValueOnce({ status: 'unknown_journey', journeyStartedAt: null })
      .mockResolvedValue({ status: 'stored', journeyStartedAt: new Date().toISOString() });
    const response = await postEvent(eventRequest(pageView(), { cookie: `fd_analytics_consent=granted; fd_aj=${JOURNEY}; fd_as=${SESSION}` }));
    expect(response.status).toBe(202);
    expect(mockRecord.mock.calls[0][0]).toMatchObject({ journeyId: JOURNEY, createJourney: false });
    expect(mockRecord.mock.calls[1][0].journeyId).not.toBe(JOURNEY);
    expect(mockRecord.mock.calls[1][0].createJourney).toBe(true);
    expect(setCookies(response).find((c) => c.startsWith('fd_aj='))).not.toContain(JOURNEY);
  });

  it('forged journey cookies cannot mint past the per-address cap', async () => {
    mockRecord.mockImplementation(async (row: { createJourney: boolean }) =>
      row.createJourney ? { status: 'stored', journeyStartedAt: new Date().toISOString() } : { status: 'unknown_journey', journeyStartedAt: null });
    let created = 0;
    for (let i = 0; i < 40; i += 1) {
      const forged = `3b0c6a8e-7d1f-4c2a-9e5b-${i.toString(16).padStart(12, '0')}`;
      const request = eventRequest(pageView(), { cookie: `fd_analytics_consent=granted; fd_aj=${forged}` }) as NextRequest & { ip?: string };
      Object.defineProperty(request, 'ip', { value: '203.0.113.9' });
      if ((await postEvent(request)).status === 202) created += 1;
    }
    expect(created).toBe(30);
  });

  it('does not adopt a journey the database discarded for a replayed event id', async () => {
    mockRecord
      .mockResolvedValueOnce({ status: 'unknown_journey', journeyStartedAt: null, journeyDiscarded: false })
      .mockResolvedValueOnce({ status: 'duplicate', journeyStartedAt: null, journeyDiscarded: true });
    const response = await postEvent(eventRequest(pageView(), { cookie: `fd_analytics_consent=granted; fd_aj=${JOURNEY}` }));
    expect(response.status).toBe(202);
    expect(response.headers.get('x-fd-measurement')).toBe('duplicate');
    expect(mockRecord.mock.calls[1][0].createJourney).toBe(true);
    const cookies = setCookies(response);
    expect(cookies.find((cookie) => cookie.startsWith('fd_aj='))).toMatch(/Max-Age=0/);
    expect(cookies.find((cookie) => cookie.startsWith('fd_as='))).toMatch(/Max-Age=0/);
    expect(cookies.join(' ')).not.toContain(JOURNEY);
  });

  it('caps new journeys from one client address', async () => {
    let limited = 0;
    for (let i = 0; i < 32; i += 1) {
      const request = eventRequest(pageView()) as NextRequest & { ip?: string };
      Object.defineProperty(request, 'ip', { value: '203.0.113.7' });
      const response = await postEvent(request);
      if (response.status === 429) limited += 1;
    }
    expect(limited).toBe(2);
    expect(mockRecord).toHaveBeenCalledTimes(30);
  });

  it('writes nothing for admin, editor and staff sessions', async () => {
    for (const role of ['admin', 'editor', 'staff', 'coach']) {
      mockGetUser.mockResolvedValue({ id: 'u', role });
      const response = await postEvent(eventRequest(pageView(), { cookie: 'fd_analytics_consent=granted; sb-kifelefcrypszqmelokc-auth-token=x' }));
      expect(response.headers.get('x-fd-measurement')).toBe('skipped:internal');
    }
    expect(mockRecord).not.toHaveBeenCalled();
    mockGetUser.mockResolvedValue({ id: 'u', role: 'user' });
    const member = await postEvent(eventRequest(pageView(), { cookie: 'fd_analytics_consent=granted; sb-kifelefcrypszqmelokc-auth-token=x' }));
    expect(member.status).toBe(202);
    expect(JSON.stringify(mockRecord.mock.calls[0][0])).not.toMatch(/"u"/);
  });

  it('writes nothing for excluded routes', async () => {
    for (const path of ['/admin/commercial', '/app/log', '/results/abc', '/checkout/success']) {
      const response = await postEvent(eventRequest(pageView({ path })));
      expect(response.headers.get('x-fd-measurement')).toBe('skipped:excluded_route');
    }
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it.each([
    ['cross-origin', { origin: 'https://evil.example' }, 403],
    ['cross-site fetch metadata', { 'sec-fetch-site': 'cross-site' }, 403],
    ['missing origin', { origin: '' }, 403],
    ['form content type', { 'content-type': 'text/plain' }, 415],
  ])('refuses a %s request', async (_label, headers, status) => {
    const response = await postEvent(eventRequest(pageView(), headers as Record<string, string>));
    expect(response.status).toBe(status);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it.each([
    ['unknown field', pageView({ email: 'a@b.co' })],
    ['unknown event type', pageView({ type: 'purchase' })],
    ['client-asserted payment', pageView({ type: 'checkout_completed' })],
    ['non-allowlisted CTA', { eventId: eventId(), type: 'cta_click', path: '/', cta: 'Buy now!' }],
    ['CTA on a page view', pageView({ cta: 'start_trial' })],
    ['assessment link outside assessments', { eventId: eventId(), type: 'assessment_link', path: '/start', assessmentSessionId: 'abcdef123456' }],
    ['assessment link with a free-text id', { eventId: eventId(), type: 'assessment_link', path: '/assessments/gut-check', assessmentSessionId: 'a b c d e f g h' }],
    ['non-UUID event id', pageView({ eventId: '1' })],
    ['oversized path', pageView({ path: `/${'a'.repeat(600)}` })],
  ])('refuses %s', async (_label, body) => {
    const response = await postEvent(eventRequest(body));
    expect(response.status).toBe(400);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it('refuses malformed JSON and bodies over 4 KB', async () => {
    expect((await postEvent(eventRequest(null, {}, '{not json'))).status).toBe(400);
    const big = JSON.stringify(pageView({ referrerHost: 'a'.repeat(5000) }));
    expect((await postEvent(eventRequest(null, {}, big))).status).toBe(413);
    expect(mockRecord).not.toHaveBeenCalled();
  });

  it('rate limits one journey and reports database volume limits', async () => {
    const cookie = `fd_analytics_consent=granted; fd_aj=${JOURNEY}; fd_as=${SESSION}`;
    let limited = 0;
    for (let i = 0; i < 65; i += 1) {
      const response = await postEvent(eventRequest(pageView(), { cookie }));
      if (response.status === 429) limited += 1;
    }
    expect(limited).toBe(5);
    resetMarketingLimitsForTests();
    mockRecord.mockResolvedValue({ status: 'volume_limited', journeyStartedAt: null });
    expect((await postEvent(eventRequest(pageView(), { cookie }))).status).toBe(429);
  });

  it('a duplicate event id is accepted without a second write', async () => {
    mockRecord.mockResolvedValue({ status: 'duplicate', journeyStartedAt: new Date().toISOString() });
    const response = await postEvent(eventRequest(pageView()));
    expect(response.status).toBe(202);
    expect(response.headers.get('x-fd-measurement')).toBe('duplicate');
  });

  it('a write failure returns 503 without detail', async () => {
    mockRecord.mockRejectedValue(new Error('connection to db.kifelefcrypszqmelokc failed'));
    const response = await postEvent(eventRequest(pageView()));
    expect(response.status).toBe(503);
    expect(await response.text()).not.toMatch(/kifelefcrypszqmelokc|connection/);
  });

  it('does nothing when measurement is disabled', async () => {
    process.env.NEXT_PUBLIC_MARKETING_MEASUREMENT = 'off';
    const response = await postEvent(eventRequest(pageView()));
    expect(response.status).toBe(204);
    expect(mockRecord).not.toHaveBeenCalled();
  });
});

describe('POST /api/analytics/consent', () => {
  function consentRequest(choice: string, headers: Record<string, string> = {}): NextRequest {
    return new NextRequest(`${ORIGIN}/api/analytics/consent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN, 'sec-fetch-site': 'same-origin', ...headers },
      body: JSON.stringify({ choice }),
    });
  }

  it('records a grant without minting measurement identifiers', async () => {
    const response = await postConsent(consentRequest('granted'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ choice: 'granted', gpc: false });
    const cookies = setCookies(response);
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^fd_analytics_consent=granted; Path=\/; Max-Age=15552000; SameSite=Lax$/);
  });

  it('declining or withdrawing clears the journey and session identifiers', async () => {
    const response = await postConsent(consentRequest('denied', { cookie: `fd_aj=${JOURNEY}; fd_as=${SESSION}` }));
    const cookies = setCookies(response);
    expect(cookies.find((c) => c.startsWith('fd_analytics_consent='))).toMatch(/=denied/);
    expect(cookies.find((c) => c.startsWith('fd_aj='))).toMatch(/^fd_aj=; Path=\/; Max-Age=0; SameSite=Lax; HttpOnly/);
    expect(cookies.find((c) => c.startsWith('fd_as='))).toMatch(/^fd_as=; Path=\/; Max-Age=0; SameSite=Lax; HttpOnly/);
  });

  it('a grant after a decline drops identifiers restored by a request in flight', async () => {
    const regrant = await postConsent(consentRequest('granted', { cookie: `fd_analytics_consent=denied; fd_aj=${JOURNEY}; fd_as=${SESSION}` }));
    expect(setCookies(regrant).find((c) => c.startsWith('fd_aj='))).toMatch(/Max-Age=0/);
    const keep = await postConsent(consentRequest('granted', { cookie: `fd_analytics_consent=granted; fd_aj=${JOURNEY}` }));
    expect(setCookies(keep)).toHaveLength(1);
  });

  it('treats Global Privacy Control as a decline', async () => {
    const response = await postConsent(consentRequest('granted', { 'sec-gpc': '1' }));
    expect(await response.json()).toEqual({ choice: 'denied', gpc: true });
    expect(setCookies(response).some((c) => c.startsWith('fd_aj=; Path=/; Max-Age=0'))).toBe(true);
  });

  it('refuses cross-origin and invalid requests', async () => {
    expect((await postConsent(consentRequest('granted', { origin: 'https://evil.example' }))).status).toBe(403);
    expect((await postConsent(consentRequest('maybe'))).status).toBe(400);
  });

  describe('production ingress', () => {
    const edgeSecret = 'edge-test-secret-0123456789abcdef';
    const mutableEnv = process.env as unknown as Record<string, string | undefined>;
    const priorEnv = process.env.NODE_ENV;
    const priorSecret = process.env.ACQUISITION_EDGE_SECRET;

    afterEach(() => {
      if (priorEnv === undefined) delete mutableEnv.NODE_ENV;
      else mutableEnv.NODE_ENV = priorEnv;
      if (priorSecret === undefined) delete process.env.ACQUISITION_EDGE_SECRET;
      else process.env.ACQUISITION_EDGE_SECRET = priorSecret;
    });

    function productionConsent(choice: string, headers: Record<string, string> = {}, secret?: string) {
      mutableEnv.NODE_ENV = 'production';
      if (secret === undefined) delete process.env.ACQUISITION_EDGE_SECRET;
      else process.env.ACQUISITION_EDGE_SECRET = secret;
      return postConsent(consentRequest(choice, headers));
    }

    it('fails closed before setting a cookie when the edge secret is missing or wrong', async () => {
      const missing = await productionConsent('granted', { cookie: `fd_aj=${JOURNEY}` });
      expect(missing.status).toBe(503);
      expect(missing.headers.get('x-fd-measurement')).toBe('refused:ingress');
      expect(setCookies(missing)).toEqual([]);

      const wrong = await productionConsent('granted', { 'x-fd-edge-auth': 'wrong', cookie: `fd_aj=${JOURNEY}` }, edgeSecret);
      expect(wrong.status).toBe(403);
      expect(wrong.headers.get('x-fd-measurement')).toBe('refused:ingress');
      expect(setCookies(wrong)).toEqual([]);
    });

    it('keeps same-origin grant, withdrawal, and Global Privacy Control once the edge matches', async () => {
      const granted = await productionConsent('granted', { 'x-fd-edge-auth': edgeSecret }, edgeSecret);
      expect(granted.status).toBe(200);
      expect(await granted.json()).toEqual({ choice: 'granted', gpc: false });
      expect(setCookies(granted)[0]).toMatch(/^fd_analytics_consent=granted; Path=\/; Max-Age=15552000; SameSite=Lax; Secure$/);

      const withdrawn = await productionConsent('denied', {
        'x-fd-edge-auth': edgeSecret,
        cookie: `fd_analytics_consent=granted; fd_aj=${JOURNEY}; fd_as=${SESSION}`,
      }, edgeSecret);
      const cookies = setCookies(withdrawn);
      expect(cookies.find((cookie) => cookie.startsWith('fd_analytics_consent='))).toMatch(/=denied/);
      expect(cookies.find((cookie) => cookie.startsWith('fd_aj='))).toMatch(/^fd_aj=; Path=\/; Max-Age=0; SameSite=Lax; HttpOnly; Secure$/);
      expect(cookies.find((cookie) => cookie.startsWith('fd_as='))).toMatch(/^fd_as=; Path=\/; Max-Age=0; SameSite=Lax; HttpOnly; Secure$/);

      const gpc = await productionConsent('granted', { 'x-fd-edge-auth': edgeSecret, 'sec-gpc': '1' }, edgeSecret);
      expect(await gpc.json()).toEqual({ choice: 'denied', gpc: true });
      expect(setCookies(gpc).some((cookie) => cookie.startsWith('fd_aj=; Path=/; Max-Age=0'))).toBe(true);

      const crossOrigin = await productionConsent('granted', {
        'x-fd-edge-auth': edgeSecret,
        origin: 'https://evil.example',
      }, edgeSecret);
      expect(crossOrigin.status).toBe(403);
      expect(setCookies(crossOrigin)).toEqual([]);
    });
  });
});
