import fs from 'fs';
import path from 'path';
import vm from 'vm';

import {
  ADAPTIVE_FAVICON_BOOT_SCRIPT,
  BROWSER_FAVICON,
  browserNeedsExplicitFavicon,
  explicitFaviconHref,
} from '@/lib/config/favicons';

const publicDir = path.join(process.cwd(), 'public');

function readPublic(name: string): string {
  return fs.readFileSync(path.join(publicDir, name), 'utf8');
}

function pngSize(fileName: string): { width: number; height: number } {
  const buf = fs.readFileSync(path.join(publicDir, fileName));
  expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

type FakeNode = {
  parentNode: FakeHead | null;
  id: string;
  rel: string;
  type: string;
  hasAttribute: (name: string) => boolean;
  removeAttribute: (name: string) => void;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
};

type FakeHead = {
  appendChild: (node: FakeNode) => void;
  removeChild: (node: FakeNode) => void;
};

function createNode(rel = '', href = ''): FakeNode {
  const attrs: Record<string, string> = {};
  if (rel) attrs.rel = rel;
  if (href) attrs.href = href;
  const node = {
    parentNode: null as FakeHead | null,
  } as FakeNode;
  node.hasAttribute = (name) => Object.prototype.hasOwnProperty.call(attrs, name);
  node.removeAttribute = (name) => {
    delete attrs[name];
  };
  node.getAttribute = (name) => (node.hasAttribute(name) ? attrs[name] : null);
  node.setAttribute = (name, value) => {
    attrs[name] = String(value);
  };
  Object.defineProperty(node, 'id', {
    get: () => attrs.id || '',
    set: (value: string) => {
      attrs.id = value;
    },
  });
  Object.defineProperty(node, 'rel', {
    get: () => attrs.rel || '',
    set: (value: string) => {
      attrs.rel = value;
    },
  });
  Object.defineProperty(node, 'type', {
    get: () => attrs.type || '',
    set: (value: string) => {
      attrs.type = value;
    },
  });
  return node;
}

function runBoot(input: {
  userAgent?: string;
  vendor?: string;
  platform?: string;
  maxTouchPoints?: number;
  scheme?: 'light' | 'dark';
  links?: Array<{ rel: string; href: string }>;
}) {
  const children: FakeNode[] = [];
  const head: FakeHead = {
    appendChild(node) {
      node.parentNode = head;
      children.push(node);
    },
    removeChild(node) {
      const index = children.indexOf(node);
      if (index >= 0) children.splice(index, 1);
      node.parentNode = null;
    },
  };
  (input.links || [{ rel: 'icon', href: BROWSER_FAVICON.adaptiveSvg }]).forEach((link) => {
    const node = createNode(link.rel, link.href);
    head.appendChild(node);
  });

  let scheme = input.scheme || 'light';
  let onChange: (() => void) | null = null;
  let observer: (() => void) | null = null;
  const sandbox = {
    navigator: {
      userAgent: input.userAgent || '',
      vendor: input.vendor || '',
      platform: input.platform || 'MacIntel',
      maxTouchPoints: input.maxTouchPoints || 0,
    },
    document: {
      readyState: 'complete',
      head,
      querySelectorAll(selector: string) {
        return children.filter((node) => {
          const rel = node.getAttribute('rel');
          if (selector.includes('rel="icon"') && rel === 'icon') return true;
          if (selector.includes('rel="shortcut icon"') && rel === 'shortcut icon') return true;
          return false;
        });
      },
      createElement() {
        return createNode();
      },
      addEventListener() {
        return undefined;
      },
    },
    window: {
      matchMedia() {
        return {
          get matches() {
            return scheme === 'dark';
          },
          addEventListener(_type: string, callback: () => void) {
            onChange = callback;
          },
          addListener(callback: () => void) {
            onChange = callback;
          },
        };
      },
    },
    MutationObserver: class {
      constructor(callback: () => void) {
        observer = callback;
      }
      observe() {
        observer?.();
      }
    },
  };

  vm.runInNewContext(ADAPTIVE_FAVICON_BOOT_SCRIPT, sandbox);

  return {
    icons: () => children.filter((node) => node.getAttribute('rel') === 'icon' || node.getAttribute('rel') === 'shortcut icon'),
    all: () => children.slice(),
    changeScheme(next: 'light' | 'dark') {
      scheme = next;
      onChange?.();
    },
    mutate() {
      observer?.();
    },
  };
}

describe('adaptive favicon assets', () => {
  it('preserves both original geometries and the approved colors in the adaptive SVG', () => {
    const light = readPublic('favicon-light.svg');
    const dark = readPublic('favicon-dark.svg');
    const adaptive = readPublic('favicon.svg');

    expect(light).toContain('fill: #302a21');
    expect(light).toContain('fill: #f3f3ea');
    expect(dark).toContain('fill: #f3f3ea');
    expect(dark).toContain('fill: #302a21');
    expect(adaptive).toContain('fill="#302a21"');
    expect(adaptive).toContain('fill="#f3f3ea"');
    expect(adaptive).toContain('@media (prefers-color-scheme: dark)');

    const pathData = (svg: string) => svg.match(/<path[^>]*\sd="([^"]+)"/)?.[1];
    expect(pathData(light)).toBeTruthy();
    expect(pathData(dark)).toBeTruthy();
    expect(adaptive).toContain(pathData(light));
    expect(adaptive).toContain(pathData(dark));

    for (const file of [light, dark]) {
      const points = file.match(/points="([^"]+)"/)?.[1];
      expect(points).toBeTruthy();
      expect(adaptive).toContain(points);
    }
    expect(light).toContain('class="cls-2" x="1.94"');
    expect(light).toContain('M254.19,230.5');
    expect(dark).toContain('class="cls-1" x=".6"');
    expect(dark).toContain('M252.86,230.5');
    expect(adaptive).toContain('<g class="light-mode"><rect x="1.94" y=".75" width="511.55" height="511.55" fill="#302a21"/>');
    expect(adaptive).toContain('<g class="dark-mode"><rect x=".6" y=".75" width="511.55" height="511.55" fill="#f3f3ea"/>');
  });

  it('ships 96px PNG fallbacks and a multi-size ico', () => {
    for (const fileName of ['favicon-light.png', 'favicon-dark.png', 'favicon.png']) {
      expect(pngSize(fileName)).toEqual({ width: 96, height: 96 });
    }
    const light = fs.readFileSync(path.join(publicDir, 'favicon-light.png'));
    const dark = fs.readFileSync(path.join(publicDir, 'favicon-dark.png'));
    expect(light.equals(dark)).toBe(false);

    const ico = fs.readFileSync(path.join(publicDir, 'favicon.ico'));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(3);
    expect(ico.includes(Buffer.from('89504e470d0a1a0a', 'hex'))).toBe(true);
  });
});

describe('adaptive favicon selection', () => {
  it('uses the espresso PNG for light appearance and the cream PNG for dark appearance', () => {
    expect(explicitFaviconHref(false)).toBe(BROWSER_FAVICON.lightPng);
    expect(explicitFaviconHref(true)).toBe(BROWSER_FAVICON.darkPng);
  });

  it.each([
    ['Chrome', 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36', 'Google Inc.', 'MacIntel', 0, false],
    ['Firefox', 'Mozilla/5.0 Firefox/128.0', '', 'MacIntel', 0, false],
    ['Edge', 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 'Google Inc.', 'Win32', 0, false],
    ['Safari', 'Mozilla/5.0 Version/17.6 Safari/605.1.15', 'Apple Computer, Inc.', 'MacIntel', 0, true],
    ['iOS Chrome', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) CriOS/119.0.6045.109 Safari/604.1', 'Apple Computer, Inc.', 'iPhone', 5, true],
    ['iPadOS', 'Mozilla/5.0 CriOS/119.0.6045.109 Safari/604.1', 'Apple Computer, Inc.', 'MacIntel', 5, true],
  ])('detects %s', (_name, userAgent, vendor, platform, maxTouchPoints, expected) => {
    expect(browserNeedsExplicitFavicon({ userAgent, vendor, platform, maxTouchPoints })).toBe(expected);
  });

  it('keeps the adaptive SVG for Chrome, Firefox, and Edge', () => {
    for (const userAgent of [
      'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
      'Mozilla/5.0 Firefox/128.0',
      'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    ]) {
      const page = runBoot({ userAgent, vendor: userAgent.includes('Firefox') ? '' : 'Google Inc.' });
      expect(page.icons().map((icon) => icon.getAttribute('href'))).toEqual([BROWSER_FAVICON.adaptiveSvg]);
    }
  });

  it('swaps Safari to the appearance-specific PNG and follows scheme changes', () => {
    const page = runBoot({
      userAgent: 'Mozilla/5.0 Version/17.6 Safari/605.1.15',
      vendor: 'Apple Computer, Inc.',
      scheme: 'light',
      links: [
        { rel: 'icon', href: BROWSER_FAVICON.adaptiveSvg },
        { rel: 'shortcut icon', href: '/legacy.ico' },
        { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
      ],
    });

    expect(page.icons().map((icon) => icon.getAttribute('href'))).toEqual([BROWSER_FAVICON.lightPng]);
    expect(page.all().some((node) => node.getAttribute('rel') === 'apple-touch-icon')).toBe(true);

    page.changeScheme('dark');
    expect(page.icons().map((icon) => icon.getAttribute('href'))).toEqual([BROWSER_FAVICON.darkPng]);

    page.changeScheme('light');
    expect(page.icons().map((icon) => icon.getAttribute('href'))).toEqual([BROWSER_FAVICON.lightPng]);
  });

  it('uses the explicit PNG on iOS even when the UA names another browser', () => {
    const page = runBoot({
      userAgent: 'Mozilla/5.0 (iPhone) CriOS/119.0.6045.109 Safari/604.1',
      vendor: 'Apple Computer, Inc.',
      platform: 'iPhone',
      scheme: 'dark',
    });
    expect(page.icons().map((icon) => icon.getAttribute('href'))).toEqual([BROWSER_FAVICON.darkPng]);
  });
});
