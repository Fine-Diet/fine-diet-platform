/**
 * Real-HTTP proof of the consent and event routes against a running local
 * server that is configured for staging. Prints status, outcome header and
 * cookie names/attributes only; never cookie values or credentials.
 *
 * Run: MARKETING_PROOF_BASE=http://localhost:3417 npx tsx scripts/commercial/marketingHttpProof.ts
 */

import { randomUUID } from 'crypto';

const BASE = process.env.MARKETING_PROOF_BASE ?? 'http://localhost:3417';
if (!/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(BASE)) throw new Error('Proof runs only against a local server');

const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

interface Case {
  name: string;
  route: 'events' | 'consent';
  body?: unknown;
  raw?: string;
  headers?: Record<string, string>;
  expect: number;
}

function cookieShape(setCookie: string[]): string[] {
  return setCookie.map((cookie) => {
    const [pair, ...attrs] = cookie.split(';').map((part) => part.trim());
    const name = pair.split('=')[0];
    const empty = pair.endsWith('=');
    return `${name}${empty ? '=<cleared>' : '=<set>'}; ${attrs.join('; ')}`;
  });
}

function pageView(path = '/start/launch', extra: Record<string, unknown> = {}) {
  return { eventId: randomUUID(), type: 'page_view', path, referrerHost: 'www.google.com', ...extra };
}

const cases: Case[] = [
  { name: 'consent grant', route: 'consent', body: { choice: 'granted' }, expect: 200 },
  { name: 'consent decline clears identifiers', route: 'consent', body: { choice: 'denied' }, expect: 200 },
  { name: 'consent with GPC becomes decline', route: 'consent', body: { choice: 'granted' }, headers: { 'sec-gpc': '1' }, expect: 200 },
  { name: 'consent cross-origin', route: 'consent', body: { choice: 'granted' }, headers: { origin: 'https://evil.example' }, expect: 403 },
  { name: 'event without consent', route: 'events', body: pageView(), headers: { cookie: '' }, expect: 204 },
  { name: 'event after decline', route: 'events', body: pageView(), headers: { cookie: 'fd_analytics_consent=denied' }, expect: 204 },
  { name: 'event with GPC', route: 'events', body: pageView(), headers: { 'sec-gpc': '1' }, expect: 204 },
  { name: 'event from a crawler', route: 'events', body: pageView(), headers: { 'user-agent': 'Googlebot/2.1' }, expect: 204 },
  { name: 'event in preview mode', route: 'events', body: pageView(), headers: { cookie: 'fd_analytics_consent=granted; __prerender_bypass=x' }, expect: 204 },
  { name: 'event on an excluded route', route: 'events', body: pageView('/admin/commercial'), expect: 204 },
  { name: 'event cross-origin', route: 'events', body: pageView(), headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, expect: 403 },
  { name: 'event as text/plain', route: 'events', body: pageView(), headers: { 'content-type': 'text/plain' }, expect: 415 },
  { name: 'event with an unknown field', route: 'events', body: pageView('/start/launch', { email: 'a@b.co' }), expect: 400 },
  { name: 'event claiming payment', route: 'events', body: pageView('/start/launch', { type: 'checkout_completed' }), expect: 400 },
  { name: 'event over 4 KB', route: 'events', raw: JSON.stringify(pageView('/start/launch', { referrerHost: 'a'.repeat(5000) })), expect: 413 },
  { name: 'consented event while 012 is not installed', route: 'events', body: pageView(), expect: 503 },
];

async function run(): Promise<void> {
  const results: Array<{
    case: string;
    status: number;
    pass: boolean;
    outcome: string | null;
    cacheControl: string | null;
    cookies: string[];
    body: string | undefined;
    leaksInfra: boolean;
  }> = [];
  for (const item of cases) {
    const response = await fetch(`${BASE}/api/analytics/${item.route}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: BASE,
        'sec-fetch-site': 'same-origin',
        'user-agent': BROWSER,
        cookie: 'fd_analytics_consent=granted',
        ...item.headers,
      },
      body: item.raw ?? JSON.stringify(item.body),
    });
    const setCookie = (response.headers as Headers & { getSetCookie(): string[] }).getSetCookie();
    const text = await response.text();
    results.push({
      case: item.name,
      status: response.status,
      pass: response.status === item.expect,
      outcome: response.headers.get('x-fd-measurement'),
      cacheControl: response.headers.get('cache-control'),
      cookies: cookieShape(setCookie),
      body: item.route === 'consent' ? text : undefined,
      leaksInfra: /kifelefcrypszqmelokc|supabase|postgres|stack/i.test(text),
    });
  }
  console.log(JSON.stringify(results, null, 2));
  if (results.some((row) => !row.pass || row.leaksInfra)) process.exit(1);
}

run().catch((error) => {
  console.error(`proof failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exit(1);
});
