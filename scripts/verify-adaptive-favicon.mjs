/**
 * Browser checks for the adaptive favicon.
 *
 * Usage: node scripts/verify-adaptive-favicon.mjs http://127.0.0.1:4173
 *
 * Renders the adaptive SVG in Chromium, Firefox, and WebKit, confirms the
 * tab-icon declaration on Pages and App Router documents, and checks that
 * WebKit swaps in the explicit PNG while the other engines keep the SVG.
 */

import { chromium, firefox, webkit } from 'playwright';

const baseURL = process.argv[2];
if (!baseURL) {
  console.error('Pass the local origin, for example http://127.0.0.1:4173');
  process.exit(1);
}

const pagesRoute = '/login';
const appRoute = '/journal-waitlist';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function sampleImage(page, href) {
  await page.goto(`${baseURL}/login`, { waitUntil: 'domcontentloaded' });
  const sample = await page.evaluate(async (src) => {
  const image = document.createElement('img');
    image.alt = '';
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let bar = null;
    for (let y = canvas.height - 1; y >= 0 && !bar; y -= 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        const index = (y * canvas.width + x) * 4;
        if (pixels[index + 3] > 200) {
          bar = [pixels[index], pixels[index + 1], pixels[index + 2], pixels[index + 3]];
          break;
        }
      }
    }
    const interiorIndex = (2 * canvas.width + 2) * 4;
    return {
      width: image.naturalWidth,
      height: image.naturalHeight,
      bar,
      corner: [pixels[0], pixels[1], pixels[2], pixels[3]],
      background: [pixels[interiorIndex], pixels[interiorIndex + 1], pixels[interiorIndex + 2], pixels[interiorIndex + 3]],
    };
  }, new URL(href, baseURL).toString());
  return sample;
}

function near(actual, expected, tolerance = 8) {
  return actual.slice(0, 3).every((channel, index) => Math.abs(channel - expected[index]) <= tolerance);
}

async function svgGroups(page, scheme) {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto(`${baseURL}/favicon.svg`, { waitUntil: 'load' });
    return page.evaluate(() => {
    const fills = (selector) =>
      Array.from(document.querySelectorAll(`${selector} [fill]`)).map((node) => node.getAttribute('fill'));
    return {
      light: getComputedStyle(document.querySelector('.light-mode')).display,
      dark: getComputedStyle(document.querySelector('.dark-mode')).display,
      lightFills: fills('.light-mode'),
      darkFills: fills('.dark-mode'),
    };
  });
}

async function iconHrefs(page, route, scheme, expectedHref) {
  await page.emulateMedia({ colorScheme: scheme });
  let response;
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      response = await page.goto(`${baseURL}${route}`, { waitUntil: 'domcontentloaded' });
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  await page.waitForFunction((href) => {
    const links = Array.from(document.querySelectorAll('link[rel="icon"], link[rel="shortcut icon"]'));
    return links.length === 1 && links[0].getAttribute('href') === href;
  }, expectedHref, { timeout: 4000 });
  const icons = await page.evaluate(() =>
    Array.from(document.querySelectorAll('link[rel="icon"], link[rel="shortcut icon"]')).map((link) => ({
      href: link.getAttribute('href'),
      type: link.getAttribute('type'),
    })),
  );
  const apple = await page.evaluate(
    () => document.querySelectorAll('link[rel="apple-touch-icon"]').length,
  );
  return { status: response?.status() ?? 0, icons, apple };
}

const results = [];

async function record(name, run) {
  try {
    const detail = await run();
    results.push({ name, ok: true, detail });
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : error}`);
  }
}

const launches = [
  ['chromium', () => chromium.launch()],
  ['firefox', () => firefox.launch()],
  ['webkit', () => webkit.launch()],
];

try {
  await launches[0][1]().then((browser) => browser.close());
} catch (error) {
  console.error('Playwright browsers are not installed.', error instanceof Error ? error.message : error);
  process.exit(1);
}

for (const [name, launch] of launches) {
  let browser;
  try {
    browser = await launch();
  } catch (error) {
    results.push({ name: `${name} launch`, ok: false, detail: error instanceof Error ? error.message : String(error) });
    console.error(`FAIL ${name} launch`);
    continue;
  }

  const page = await browser.newPage({ viewport: { width: 512, height: 512 } });

  await record(`${name} svg light appearance`, async () => {
    const groups = await svgGroups(page, 'light');
    assert(groups.light !== 'none', `light artwork hidden: ${JSON.stringify(groups)}`);
    assert(groups.dark === 'none', `dark artwork visible in light mode: ${JSON.stringify(groups)}`);
    assert(groups.lightFills.includes('#302a21') && groups.lightFills.includes('#f3f3ea'), JSON.stringify(groups.lightFills));
    assert(groups.darkFills.includes('#302a21') && groups.darkFills.includes('#f3f3ea'), JSON.stringify(groups.darkFills));
    return groups;
  });

  await record(`${name} svg dark appearance`, async () => {
    const groups = await svgGroups(page, 'dark');
    assert(groups.dark !== 'none', `dark artwork hidden: ${JSON.stringify(groups)}`);
    assert(groups.light === 'none', `light artwork visible in dark mode: ${JSON.stringify(groups)}`);
    return groups;
  });

  await record(`${name} svg live appearance switch`, async () => {
    await svgGroups(page, 'light');
    await page.emulateMedia({ colorScheme: 'dark' });
    const groups = await page.evaluate(() => ({
      light: getComputedStyle(document.querySelector('.light-mode')).display,
      dark: getComputedStyle(document.querySelector('.dark-mode')).display,
    }));
    assert(groups.light === 'none' && groups.dark !== 'none', JSON.stringify(groups));
    return groups;
  });

  if (name === 'chromium') {
    await record('png artwork colors', async () => {
      const light = await sampleImage(page, '/favicon-light.png');
      const dark = await sampleImage(page, '/favicon-dark.png');
      const fallback = await sampleImage(page, '/favicon.png');
      const cream = [243, 243, 234];
      const espresso = [48, 42, 33];
      assert(near(light.background, espresso), `light background ${light.background}`);
      assert(near(dark.background, cream), `dark background ${dark.background}`);
      assert(near(fallback.background, espresso), `fallback background ${fallback.background}`);
      assert(light.background[3] === 255 && dark.background[3] === 255, 'background rectangles are opaque');
      return { light: light.bar, dark: dark.bar, fallback: fallback.bar };
    });

    await record('asset cache headers', async () => {
      const headers = {};
      for (const file of ['/favicon.svg', '/favicon-light.png', '/favicon-dark.png', '/favicon.ico', '/favicon.png']) {
        const response = await page.request.get(`${baseURL}${file}`);
        assert(response.ok(), `${file} status ${response.status()}`);
        headers[file] = response.headers()['cache-control'] || '(none)';
      }
      return headers;
    });
  }

  for (const route of [pagesRoute, appRoute]) {
    await record(`${name} ${route} light icon`, async () => {
      const expected = name === 'webkit' ? '/favicon-light.png' : '/favicon.svg';
      const found = await iconHrefs(page, route, 'light', expected);
      if (name !== 'webkit') {
        assert(found.icons[0].type === 'image/svg+xml', JSON.stringify(found));
      }
      return found;
    });

    await record(`${name} ${route} dark icon switch`, async () => {
      const lightHref = name === 'webkit' ? '/favicon-light.png' : '/favicon.svg';
      const darkHref = name === 'webkit' ? '/favicon-dark.png' : '/favicon.svg';
      await iconHrefs(page, route, 'light', lightHref);
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForFunction((href) => {
        const links = Array.from(document.querySelectorAll('link[rel="icon"]'));
        return links.length === 1 && links[0].getAttribute('href') === href;
      }, darkHref, { timeout: 4000 });
      return darkHref;
    });
  }

  await browser.close();
}

let chromeBrowser;
try {
  chromeBrowser = await chromium.launch({ channel: 'chrome' });
  const page = await chromeBrowser.newPage();
  await record('system Chrome light svg groups', async () => {
    const groups = await svgGroups(page, 'light');
    assert(groups.light !== 'none' && groups.dark === 'none', JSON.stringify(groups));
    return groups;
  });
  await record('system Chrome pages icon', async () => {
    const found = await iconHrefs(page, pagesRoute, 'dark', '/favicon.svg');
    return found;
  });
  await chromeBrowser.close();
} catch (error) {
  results.push({
    name: 'system Chrome',
    ok: false,
    detail: error instanceof Error ? error.message : String(error),
  });
  console.error(`FAIL system Chrome: ${error instanceof Error ? error.message : error}`);
  if (chromeBrowser) await chromeBrowser.close();
}

const failed = results.filter((result) => !result.ok);
console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 2));
process.exit(failed.length === 0 ? 0 : 1);
