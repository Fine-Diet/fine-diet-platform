process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:9';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'local-test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'local-test';

import { createServer, type Server } from 'http';
import { existsSync } from 'fs';

import { chromium, type Browser, type Page } from 'playwright';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { APP_ROUTE_BUILDERS } from '@/lib/routes/appRoutes';
import { formatJournalWhen } from '@/lib/memberApi/v1/confirmPresentation';

const PREVIEW = '11111111-1111-4111-8111-111111111111';
const ENTRY = '22222222-2222-4222-8222-222222222222';
const MEAL = '33333333-3333-4333-8333-333333333333';
const PLAN = '44444444-4444-4444-8444-444444444444';
const LIST = '55555555-5555-4555-8555-555555555555';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function pageHtml(title: string, body: string): string {
  return `<!doctype html><html><head><title>${title}</title></head><body><main>${body}</main></body></html>`;
}

describe('authenticated synthetic member pages', () => {
  let server: Server;
  let origin: string;
  let browser: Browser;

  beforeAll(async () => {
    const confirmPage = require('@/pages/app/log/confirm/[previewId]').default;
    const consentPage = require('@/pages/member/oauth/consent').default;
    const confirmProps = {
      previewId: PREVIEW,
      csrfToken: 'csrf-synthetic',
      action: 'commit_food_log',
      email: 'synthetic-a@example.test',
      occurredAt: '2026-06-02T15:00:00.000Z',
      timeZone: 'America/Chicago',
      expiresAt: '2026-06-02T15:15:00.000Z',
      committable: true,
      items: [{
        food_id: '66666666-6666-4666-8666-666666666666',
        name: 'Roasted chicken',
        quantity: 150,
        unit: 'g',
        consumed: { calories: 300, protein_g: 15, carbs_g: 0, fat_g: 7.5, fiber_g: 0 },
      }],
    };
    const confirm = renderToStaticMarkup(createElement(confirmPage, { ...confirmProps, state: 'review' }));
    const cancelled = renderToStaticMarkup(createElement(confirmPage, { ...confirmProps, state: 'cancelled' }));
    const approved = renderToStaticMarkup(createElement(confirmPage, { ...confirmProps, state: 'approved' }));
    const consent = renderToStaticMarkup(createElement(consentPage, {
      uid: 'interaction-synthetic',
      clientId: 'synthetic-public',
      scopes: ['food.read', 'journal.read'],
      email: 'synthetic-a@example.test',
    }));
    const plan = APP_ROUTE_BUILDERS.planDayWithPlan('2026-06-02', PLAN);
    const grocery = APP_ROUTE_BUILDERS.foodGroceryList(LIST);
    const meal = `/app/food/meals?document=${encodeURIComponent(MEAL)}`;
    const journal = APP_ROUTE_BUILDERS.logEntry(ENTRY);
    const hub = pageHtml('Home', `
      <p>Synthetic member A</p>
      <a href="/app/log/confirm/${PREVIEW}">Confirm</a>
      <a href="${journal}">Journal</a>
      <a href="${meal}">Meal</a>
      <a href="${plan}">Plan</a>
      <a href="${grocery}">Grocery</a>
    `);
    const pages = new Map<string, string>([
      ['/app', hub],
      [`/app/log/confirm/${PREVIEW}`, confirm],
      [`/app/log/confirm/${PREVIEW}?result=cancelled`, cancelled],
      [`/app/log/confirm/${PREVIEW}?result=approved`, approved],
      ['/member/oauth/consent?uid=interaction-synthetic', consent],
      [journal, pageHtml('Journal', '<h1>Journal entry</h1><p>Synthetic member A</p><p>Roasted chicken</p>')],
      [meal, pageHtml('Meal', `<h1>Saved meal</h1><p>Synthetic member A</p><p>document ${MEAL}</p>`)],
      [plan, pageHtml('Plan', '<h1>Plan day</h1><p>Synthetic member A</p><p>2026-06-02</p>')],
      [grocery, pageHtml('Grocery', `<h1>Grocery list</h1><p>Synthetic member A</p><p>list ${LIST}</p>`)],
    ]);
    server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const signedIn = (req.headers.cookie ?? '').includes('fd-synthetic-session=member-a');
      if (url.pathname === '/login') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(pageHtml('Sign in', '<h1>Sign in</h1>'));
        return;
      }
      if (!signedIn) {
        const destination = `/login?redirect=${encodeURIComponent(url.pathname + url.search)}`;
        res.writeHead(302, { location: destination });
        res.end();
        return;
      }
      const body = pages.get(url.pathname + url.search) ?? pages.get(url.pathname);
      if (!body) {
        res.writeHead(404, { 'content-type': 'text/html' });
        res.end(pageHtml('Missing', '<h1>Missing</h1>'));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(body.includes('<html') ? body : pageHtml('Fine Diet', body));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('browser fixture did not bind');
    origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({
      headless: true,
      executablePath: existsSync(CHROME) ? CHROME : undefined,
    });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function signedInPage(): Promise<Page> {
    const context = await browser.newContext();
    await context.addCookies([{
      name: 'fd-synthetic-session',
      value: 'member-a',
      url: origin,
    }]);
    return context.newPage();
  }

  it('shows consent, confirmation, and the member links only for the synthetic session', async () => {
    const anon = await browser.newPage();
    await anon.goto(`${origin}/app/log/confirm/${PREVIEW}`, { waitUntil: 'domcontentloaded' });
    expect(await anon.locator('h1').innerText()).toBe('Sign in');
    expect(await anon.locator('body').innerText()).not.toContain('Roasted chicken');
    await anon.goto(`${origin}/member/oauth/consent?uid=interaction-synthetic`, { waitUntil: 'domcontentloaded' });
    expect(await anon.locator('h1').innerText()).toBe('Sign in');
    await anon.close();

    const page = await signedInPage();
    await page.goto(`${origin}/app`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: 'Confirm' }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    const approve = page.getByRole('button', { name: 'Approve this entry' });
    await approve.scrollIntoViewIfNeeded();
    expect(await approve.isVisible()).toBe(true);
    const confirmed = await page.locator('body').innerText();
    expect(confirmed).toContain('Add this to your journal?');
    expect(confirmed).toContain('Roasted chicken');
    expect(confirmed).toContain('300 kcal');
    expect(confirmed).toContain('7.5 g fat');
    expect(confirmed).toContain(formatJournalWhen('2026-06-02T15:00:00.000Z', 'America/Chicago'));
    expect(confirmed).not.toContain('2026-06-02T15:00:00.000Z');
    expect(confirmed).toContain('synthetic-a@example.test is signed in.');
    await page.getByRole('link', { name: 'Cancel' }).click();
    expect(page.url()).toContain('result=cancelled');
    expect(await page.locator('body').innerText()).toContain('Nothing was approved and the journal was not changed.');
    await page.goto(`${origin}/app/log/confirm/${PREVIEW}?result=approved`, { waitUntil: 'domcontentloaded' });
    const approvedText = await page.locator('body').innerText();
    expect(approvedText).toContain('ChatGPT can add this');
    expect(approvedText).toContain('Return to ChatGPT');
    expect(approvedText).not.toContain('saved to your journal');

    await page.goto(`${origin}/member/oauth/consent?uid=interaction-synthetic`, { waitUntil: 'domcontentloaded' });
    const consent = await page.locator('body').innerText();
    expect(consent).toContain('synthetic-a@example.test is signed in.');
    expect(consent).toContain('food.read');
    expect(consent).toContain('journal.read');
    expect(consent).not.toContain('food.write');

    await page.goto(`${origin}/app`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: 'Journal' }).click();
    expect(page.url()).toMatch(new RegExp(`/app/log/entry/${ENTRY}$`));
    expect(await page.locator('h1').innerText()).toBe('Journal entry');
    await page.goto(`${origin}/app`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: 'Meal' }).click();
    expect(page.url()).toMatch(new RegExp(`/app/food/meals\\?document=${MEAL}$`));
    await page.goto(`${origin}/app`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: 'Plan' }).click();
    expect(page.url()).toMatch(new RegExp(`/app/plans/day/2026-06-02\\?planId=${PLAN}$`));
    await page.goto(`${origin}/app`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: 'Grocery' }).click();
    expect(page.url()).toMatch(new RegExp(`/app/food/lists\\?listId=${LIST}$`));
    const grocery = await page.locator('body').innerText();
    expect(grocery).toContain('Synthetic member A');
    expect(grocery).not.toContain('Synthetic member B');
    await page.close();
  }, 60_000);
});
