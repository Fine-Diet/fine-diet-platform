// Run only against a disposable loopback app with FD_C2_GA4=on.
// Every external HTTP request is intercepted and either mocked or aborted.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const origin = new URL(process.env.C2_BROWSER_ORIGIN ?? 'http://localhost:3182').origin;
assert.match(origin, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
const grant = { name: 'fd_external_measurement_v1', value: 'analytics-allowed', url: origin, httpOnly: true };
const testKey = 'c2-cookie-fixture';
const eventName = 'fd_company_view';
const gtm = 'https://www.googletagmanager.com/gtm.js?id=GTM-KL8CSZFS';
const ga = 'https://www.google-analytics.com/g/collect';

async function main() {
  const browser = await chromium.launch(process.env.C2_CHROME_PATH ? { executablePath: process.env.C2_CHROME_PATH } : {});
  try {
    let mockDelay = 0;
    const provider = [];
    const context = await browser.newContext({ serviceWorkers: 'block' });
    async function intercept(ctx) {
      await ctx.route('**/*', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.origin === origin) return route.continue();
        if (/googletagmanager|google-analytics|doubleclick|facebook|fbcdn|connect\.facebook/.test(url.hostname)) {
          provider.push({ url: req.url(), headers: await req.allHeaders() });
        }
        if (req.url() === gtm) {
          const script = `(() => {
            const event = dataLayer.find((entry) => entry.event === '${eventName}');
            if (!event) return;
            let cookie = 'accessible', parentAccess = 'accessible';
            try { void document.cookie; } catch { cookie = 'blocked'; }
            try { void parent.document; } catch { parentAccess = 'blocked'; }
            if (document.referrer !== '${origin}/company') throw new Error('Unexpected frame referrer');
            const payload = { ...event, cookie, parentAccess };
            setTimeout(() => {
              fetch('${ga}?' + new URLSearchParams(payload), { mode: 'no-cors', credentials: 'omit' });
            }, ${mockDelay});
          })();`;
          return route.fulfill({ status: 200, contentType: 'text/javascript', body: script });
        }
        if (req.url().startsWith(ga + '?')) return route.fulfill({ status: 204 });
        return route.abort();
      });
    }
    await intercept(context);
    const page = await context.newPage();
    await context.addCookies([{ name: 'fd_analytics_consent', value: 'granted', url: origin }]);
    const go = (path) => page.goto(origin + path, { waitUntil: 'domcontentloaded', timeout: 90000 });
    const noProviderAfter = async (action) => {
      const before = provider.length;
      await action();
      await page.waitForTimeout(225);
      assert.equal(provider.length, before, `Provider request escaped after ${page.url()}`);
    };

    await noProviderAfter(() => go('/company'));
    await go('/privacy');
    await page.getByRole('button', { name: 'Decline Google Analytics' }).click();
    await page.getByText('Preference saved.').waitFor({ timeout: 10000 });
    await noProviderAfter(() => go('/company'));
    await go('/privacy');
    await page.getByRole('button', { name: 'Allow Google Analytics' }).click({ timeout: 15000 });
    await page.getByText('Preference saved.').waitFor({ timeout: 10000 });
    await page.getByRole('button', { name: 'Decline advertising measurement' }).click();
    await page.getByText('Preference saved.').waitFor({ timeout: 10000 });
    assert.equal((await context.cookies()).find(({ name }) => name === grant.name)?.value, grant.value);
    await Promise.all([
      page.waitForResponse((response) => response.url().startsWith(ga + '?')),
      page.getByRole('link', { name: 'Company information' }).click(),
    ]);

    assert.equal(provider.length, 2);
    assert.equal(provider[0].url, gtm);
    assert.equal(provider[0].headers.referer, undefined);
    assert.equal(provider[1].headers.referer, undefined);
    assert.equal(provider[1].headers.cookie, undefined);
    assert.deepEqual(Object.fromEntries(new URL(provider[1].url).searchParams), {
      event: eventName, page_location: 'https://myfinediet.com/company', page_title: 'Company information',
      page_referrer: '', cookie: 'blocked', parentAccess: 'blocked',
    });

    await noProviderAfter(async () => {
      await page.getByRole('link', { name: 'Measurement settings' }).click();
      await page.waitForURL(origin + '/privacy#external-measurement');
      await page.evaluate(() => window.next.router.push('/login'));
      await page.waitForURL(origin + '/login');
      assert.equal(await page.locator('iframe[title="Optional Google Analytics"]').count(), 0);
      await Promise.all([
        page.waitForResponse((response) => response.url() === origin + '/company/analytics' && response.status() === 404),
        page.evaluate(() => {
          const frame = document.createElement('iframe');
          frame.referrerPolicy = 'no-referrer';
          frame.src = '/company/analytics';
          document.body.append(frame);
        }),
      ]);
    });
    await noProviderAfter(() => go('/company?email=fixture%40example.test&gclid=local'));
    await noProviderAfter(() => go('/company#fixture'));
    await noProviderAfter(() => page.goto(origin + '/company', { referer: origin + '/assessments/fixture' }));
    await noProviderAfter(async () => {
      assert.equal((await go('/company/analytics')).status(), 404);
    });

    await context.addCookies([{ name: 'sb-fixture-auth-token.0', value: testKey, url: origin }]);
    await noProviderAfter(() => go('/company'));
    await context.clearCookies({ name: 'sb-fixture-auth-token.0' });

    mockDelay = 1500;
    const picker = await context.newPage();
    await picker.goto(origin + '/privacy');
    const beforeTransition = provider.length;
    await Promise.all([page.waitForRequest(gtm), go('/company')]);
    await page.getByRole('link', { name: 'Measurement settings' }).click();
    await page.waitForTimeout(1650);
    assert.equal(provider.length, beforeTransition + 1, 'Navigation did not cancel the mock SDK callback');

    const beforeWithdrawal = provider.length;
    await Promise.all([page.waitForRequest(gtm), go('/company')]);
    await picker.getByRole('button', { name: 'Decline Google Analytics' }).click();
    await picker.getByText('Preference saved.').waitFor({ timeout: 10000 });
    await page.waitForTimeout(1650);
    assert.equal(provider.length, beforeWithdrawal + 1, 'Withdrawal did not cancel the mock SDK callback');
    assert.equal(await page.locator('iframe[title="Optional Google Analytics"]').count(), 0);
    await noProviderAfter(() => go('/company'));

    const gpcCases = [{ extraHTTPHeaders: { 'Sec-GPC': '1' } }, {}];
    for (const [index, options] of gpcCases.entries()) {
      const blocked = await browser.newContext({ ...options, serviceWorkers: 'block' });
      await intercept(blocked);
      if (index === 1) await blocked.addInitScript(() => Object.defineProperty(navigator, 'globalPrivacyControl', { get: () => true }));
      await blocked.addCookies([grant]);
      const gpcPage = await blocked.newPage();
      await noProviderAfter(() => gpcPage.goto(origin + '/company'));
      assert.equal(await gpcPage.locator('iframe[title="Optional Google Analytics"]').count(), 0);
      await blocked.close();
    }

    const signedOut = await context.request.post(origin + '/api/admin/commercial/ad-spend', {
      headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
      data: {},
    });
    assert.equal(signedOut.status(), 401);
    console.log('C2 browser proof passed: independent choices, one isolated mocked payload, blocked vectors, SPA boundaries, navigation and cross-tab withdrawal, GPC and signed-out import refusal.');
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
