const { chromium } = require('playwright');
const { buildSync } = require('esbuild');
const assert = require('node:assert/strict');
(async () => {
  // Bundle only the client UI. Do not load Next server credentials, real routes or CMS data.
  const js = buildSync({
    stdin: {
      contents: `
 import {createRoot} from 'react-dom/client';
 import Editor from './pages/admin/campaign-landings/[landingSlug]/emails';
 import {createEmptyEmailSequence} from './lib/campaigns/campaignLandingTypes';
 createRoot(document.body).render(<Editor landing={{landingSlug:'qa',title:'QA'}} sequence={createEmptyEmailSequence('qa','test')} updatedAt="v1"/>)
 `,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    alias: {
      'next/link': './scripts/campaigns/previewStub.cjs',
      'next/head': './scripts/campaigns/previewStub.cjs',
      '@/lib/campaigns/campaignAdminAuth': './scripts/campaigns/previewStub.cjs',
      '@/lib/campaigns/campaignLandingApi': './scripts/campaigns/previewStub.cjs',
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    define: { 'process.env.NEXT_PUBLIC_SUPABASE_URL': '"https://synthetic.supabase.co"' },
  }).outputFiles[0].text;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(4500);
    p.on('pageerror', (e) => console.log('error', e.message));
    const png = await p.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 1200;
      c.height = 500;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#302a21';
      ctx.fillRect(0, 0, 1200, 500);
      ctx.fillStyle = '#f3f3ea';
      ctx.font = '64px Arial';
      ctx.fillText('A pause at the table', 60, 220);
      return c.toDataURL().split(',')[1];
    });
    const path = 'qa/100-art.png',
      url = 'https://synthetic.supabase.co/storage/v1/object/public/assets/' + path;
    let saved,
      unexpected = [];
    await p.route('**/*', (route) => {
      const r = route.request();
      if (r.url() === 'http://localhost/')
        return route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><body></body>' });
      if (r.url() === url)
        return route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') });
      if (r.url() === 'http://localhost/api/admin/assets')
        return route.fulfill({
          json: {
            success: true,
            assets: [
              {
                id: 'qa',
                filename: 'art.png',
                bucket: 'assets',
                path,
                public_url: url,
                mime_type: 'image/png',
              },
            ],
          },
        });
      if (r.url() === 'http://localhost/api/admin/campaign-landings/qa/emails' && r.method() === 'PUT') {
        saved = r.postDataJSON();
        return route.fulfill({ json: { success: true, updatedAt: 'v2' } });
      }
      unexpected.push(r.url());
      return route.abort();
    });
    await p.goto('http://localhost/');
    await p.addScriptTag({ content: js });
    const click = (name) => p.getByRole('button', { name, exact: true }).click();
    await p.getByText('E1', { exact: true }).click();
    await click('Create image design');
    await click('+ image');
    await click('Choose library image');
    await p.getByRole('button', { name: /art.png/ }).click();
    await p.waitForFunction(
      () => [...document.images].length === 2 && [...document.images].every((i) => i.naturalWidth),
    );
    await click('Select Image');
    await p.getByLabel(/Alt text/).fill('A pause at the table');
    await p.getByLabel(/Full slice/).fill('Take a moment to notice your meal.');
    await click('+ disclosure');
    await p.getByLabel('Live text').fill('Sample only');
    await p.getByRole('combobox', { name: 'Theme', exact: true }).selectOption('dark');
    await p.getByRole('combobox', { name: 'Footer', exact: true }).selectOption('light');
    await p.locator('article').last().getByText('Up').click();
    const frame = p.frameLocator('iframe');
    for (const inset of [0, 24]) {
      await p.locator('article').last().getByLabel('Inset').selectOption(String(inset));
      for (const w of [800, 600, 390, 375, 320]) {
        await p.getByRole('combobox', { name: 'Width', exact: true }).selectOption(String(w));
        await frame.locator('img').evaluate(async (img) => {
          await img.decode();
        });
        const metrics = await frame
          .locator('img')
          .evaluate((i) => [
            innerWidth,
            document.documentElement.scrollWidth,
            i.clientWidth,
            i.naturalWidth,
            document.links.length,
          ]);
        console.log(inset, metrics);
        assert.deepEqual(metrics, [w, w, Math.min(w, 600) - 2 * inset, 1200, 0]);
      }
    }
    await p.getByRole('combobox', { name: 'View', exact: true }).selectOption('Images off');
    await frame.getByText(/Take a moment/).waitFor();
    assert.equal(await frame.locator('img').count(), 0);
    await p.getByRole('combobox', { name: 'View', exact: true }).selectOption('Plain text');
    await p
      .locator('pre')
      .getByText(/Take a moment/)
      .waitFor();
    await click('Save drafts');
    await p.getByText(/Email drafts saved/).waitFor();
    assert.equal(saved.sequence.emails.length, 9);
    assert.equal(saved.expectedUpdatedAt, 'v1');
    assert.equal(saved.sequence.emails[1].design.modules[1].asset.width, 1200);
    assert.deepEqual(unexpected, []);
    console.log('Editor OK');
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
