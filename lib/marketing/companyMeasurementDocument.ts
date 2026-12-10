import { createHash } from 'node:crypto';

import {
  COMPANY_EVENT,
  COMPANY_LOCATION,
  COMPANY_PATH,
  EXTERNAL_CONSENT_SIGNAL,
  GA_CONTAINER,
  GA_FRAME_PATH,
} from './externalConsent';

const GOOGLE_TAG = 'https://www.googletagmanager.com';
const GA_COLLECT = 'https://www.google-analytics.com/g/collect https://region1.google-analytics.com/g/collect';

const loadFrame = `
(() => {
  if (location.href !== location.origin + '${COMPANY_PATH}' || document.referrer
      || navigator.globalPrivacyControl === true || document.visibilityState !== 'visible'
      || typeof BroadcastChannel !== 'function') return;
  try { if (localStorage.getItem('${EXTERNAL_CONSENT_SIGNAL}') === 'denied') return; }
  catch { return; }
  const channel = new BroadcastChannel('${EXTERNAL_CONSENT_SIGNAL}');
  const frame = document.createElement('iframe');
  const stop = () => {
    clearTimeout(deadline);
    frame.remove();
    channel.close();
    document.removeEventListener('visibilitychange', visibilityChanged);
    window.removeEventListener('pagehide', stop);
    window.removeEventListener('storage', storageChanged);
  };
  const visibilityChanged = () => { if (document.hidden) stop(); };
  const storageChanged = (event) => { if (event.key === '${EXTERNAL_CONSENT_SIGNAL}') stop(); };
  const deadline = setTimeout(stop, 10000);
  channel.onmessage = stop;
  window.addEventListener('pagehide', stop, { once: true });
  window.addEventListener('storage', storageChanged);
  document.addEventListener('visibilitychange', visibilityChanged);
  frame.hidden = true;
  frame.title = 'Optional Google Analytics';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.referrerPolicy = 'same-origin';
  frame.src = '${GA_FRAME_PATH}';
  document.body.append(frame);
})();`;

const googleBootstrap = `
(() => {
  if (window.top === window || location.href !== location.origin + '${GA_FRAME_PATH}'
      || document.referrer !== location.origin + '${COMPANY_PATH}' || navigator.globalPrivacyControl === true) return;
  window.dataLayer = [];
  function gtag() { window.dataLayer.push(arguments); }
  gtag('consent', 'default', {
    analytics_storage: 'denied', ad_storage: 'denied',
    ad_user_data: 'denied', ad_personalization: 'denied'
  });
  gtag('set', 'ads_data_redaction', true);
  gtag('set', 'url_passthrough', false);
  gtag('consent', 'update', {
    analytics_storage: 'granted', ad_storage: 'denied',
    ad_user_data: 'denied', ad_personalization: 'denied'
  });
  window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' });
  window.dataLayer.push({
    event: '${COMPANY_EVENT}', page_location: '${COMPANY_LOCATION}',
    page_title: 'Company information', page_referrer: ''
  });
  const script = document.createElement('script');
  script.async = true;
  script.referrerPolicy = 'no-referrer';
  script.src = '${GOOGLE_TAG}/gtm.js?id=${GA_CONTAINER}';
  document.head.append(script);
})();`;

function inlineHash(script: string) {
  return `'sha256-${createHash('sha256').update(script).digest('base64')}'`;
}

export function companyDocument(loadGoogle: boolean): Response {
  const script = loadGoogle ? `<script>${loadFrame}</script>` : '';
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Company information</title></head><body><main><h1>Company information</h1><p>Fine Diet is a trade name of Raire Label, Inc.</p><p><a href="/" rel="noreferrer">Fine Diet home</a> · <a href="/privacy#external-measurement" rel="noreferrer">Measurement settings</a></p></main>${script}</body></html>`,
    { headers: documentHeaders(
      `default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; script-src ${loadGoogle ? inlineHash(loadFrame) : "'none'"}; frame-src ${loadGoogle ? "'self'" : "'none'"}`,
    ) },
  );
}

export function googleFrameDocument(loadGoogle: boolean): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Company information</title></head><body>${loadGoogle ? `<script>${googleBootstrap}</script>` : ''}</body></html>`;
  return new Response(html, {
    status: loadGoogle ? 200 : 404,
    headers: documentHeaders(
      `default-src 'none'; sandbox allow-scripts; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; ` +
        (loadGoogle
          ? `script-src ${inlineHash(googleBootstrap)} ${GOOGLE_TAG}/gtm.js ${GOOGLE_TAG}/gtag/js ${GOOGLE_TAG}/gtag/destination; connect-src ${GA_COLLECT}; img-src ${GA_COLLECT}`
          : "script-src 'none'"),
    ),
  });
}

function documentHeaders(csp: string): HeadersInit {
  return {
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': csp,
    'Content-Type': 'text/html; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex',
  };
}
