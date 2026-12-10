import { afterEach, expect, test } from '@jest/globals';

import { GET, POST } from '@/app/api/analytics/external-consent/route';
import { googleFrameDocument } from '@/lib/marketing/companyMeasurementDocument';
import {
  ADVERTISING_CONSENT_COOKIE,
  canRenderGoogle,
  COMPANY_PATH,
  effectiveExternalConsent,
  EXTERNAL_CONSENT_COOKIE,
  GA_FRAME_PATH,
} from '@/lib/marketing/externalConsent';

const origin = 'https://myfinediet.com';
const granted = `${EXTERNAL_CONSENT_COOKIE}=analytics-allowed`;
const env: NodeJS.ProcessEnv = { FD_C2_GA4: 'on', NODE_ENV: 'production', VERCEL_ENV: 'production' };
const prev = { ...process.env };

function doc(path: string, headers: HeadersInit = {}) {
  return new Request(origin + path, { headers: { cookie: granted, 'sec-fetch-dest': 'document', ...headers } });
}

function choice(purpose: string, value: string, headers: HeadersInit = {}) {
  return new Request(origin + '/api/analytics/external-consent', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...headers },
    body: JSON.stringify({ purpose, choice: value }),
  });
}

afterEach(() => { process.env = { ...prev }; });

test('allows only an opted-in company document and a same-origin iframe', () => {
  expect(canRenderGoogle(doc('/company'), COMPANY_PATH, env)).toBe(true);
  expect(canRenderGoogle(doc('/company/analytics'), GA_FRAME_PATH, env)).toBe(false);
  const frame = { 'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-origin' };
  expect(canRenderGoogle(doc('/company/analytics', frame), GA_FRAME_PATH, env)).toBe(false);
  expect(canRenderGoogle(doc('/company/analytics', { ...frame, referer: origin + '/assessments/fixture' }), GA_FRAME_PATH, env)).toBe(false);
  expect(canRenderGoogle(doc('/company/analytics', { ...frame, referer: origin + '/company' }), GA_FRAME_PATH, env)).toBe(true);
  expect(canRenderGoogle(doc('/company'), COMPANY_PATH, { ...env, VERCEL_ENV: 'preview' })).toBe(false);
  expect(canRenderGoogle(new Request('https://www.myfinediet.com/company', { headers: doc('/company').headers }), COMPANY_PATH, env)).toBe(false);
  expect(canRenderGoogle(doc('/company'), COMPANY_PATH, { ...env, FD_C2_GA4: 'off' })).toBe(false);
});

test.each([
  doc('/company?', {}),
  doc('/company?private=1'),
  doc('/company#private'),
  doc('/assessments/gut-check'),
  doc('/company', { referer: origin + '/results/private' }),
  doc('/company', { cookie: 'fd_analytics_consent=granted' }),
  doc('/company', { cookie: granted + '; sb-local-auth-token.0=private' }),
  doc('/company', { cookie: granted + '; __prerender_bypass=preview' }),
  doc('/company', { 'sec-gpc': '1' }),
  doc('/company', { 'sec-fetch-dest': 'iframe' }),
])('blocks unsafe request shapes even with a provider flag', (request) => {
  expect(canRenderGoogle(request, COMPANY_PATH, env)).toBe(false);
});

test('legacy grant cannot grant external analytics, and advertising stays independent', async () => {
  process.env = { ...prev, ...env };
  const original = await GET(new Request(origin + '/api/analytics/external-consent', { headers: { cookie: 'fd_analytics_consent=granted' } }));
  expect(await original.json()).toMatchObject({ analytics: 'denied', advertising: 'denied' });
  const grant = await POST(choice('analytics', 'granted'));
  expect(grant.headers.get('set-cookie')).toContain(`${granted}; Path=/`);
  expect(grant.headers.get('set-cookie')).toContain('HttpOnly; Secure');
  const deniedAds = await POST(choice('advertising', 'denied', { cookie: granted }));
  expect(deniedAds.headers.get('set-cookie')).toContain(`${ADVERTISING_CONSENT_COOKIE}=declined`);
  expect(deniedAds.headers.get('set-cookie')).not.toContain(EXTERNAL_CONSENT_COOKIE);
  expect(await deniedAds.json()).toMatchObject({ analytics: 'granted', advertising: 'denied' });
  expect((await POST(choice('advertising', 'granted'))).status).toBe(409);
  expect((await POST(choice('analytics', 'granted', { origin: 'https://example.test' }))).status).toBe(403);
});

test('withdrawal and GPC deny the analytics grant', async () => {
  process.env = { ...prev, ...env };
  expect((await POST(choice('analytics', 'denied', { cookie: granted }))).headers.get('set-cookie'))
    .toContain(`${EXTERNAL_CONSENT_COOKIE}=analytics-declined`);
  expect(await (await POST(choice('analytics', 'granted', { 'sec-gpc': '1' }))).json())
    .toMatchObject({ analytics: 'denied', advertising: 'denied', gpc: true });
  expect(effectiveExternalConsent(doc('/company', { 'sec-gpc': '1' })).analytics).toBe('denied');
});

test('uses one sandboxed frame and one analytics container with ad and URL passthrough disabled', async () => {
  const frame = googleFrameDocument(true);
  const csp = frame.headers.get('content-security-policy');
  expect(csp).toContain('sandbox allow-scripts;');
  expect(csp).not.toContain('allow-same-origin');
  expect(frame.headers.get('referrer-policy')).toBe('no-referrer');
  const body = await frame.text();
  expect(body).toContain('GTM-KL8CSZFS');
  expect(body).not.toContain('GTM-W3PPVL67');
  expect(body).toContain("ad_user_data: 'denied', ad_personalization: 'denied'");
  expect(body).toContain("'url_passthrough', false");
  expect(body).toContain("event: 'fd_company_view', page_location: 'https://myfinediet.com/company'");
});
