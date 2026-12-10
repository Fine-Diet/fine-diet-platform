import { hasGlobalPrivacyControl, readCookie, type ConsentChoice } from './consent';
import { hasPreviewCookie, hasSupabaseAuthCookie } from './requestPolicy';

export const EXTERNAL_CONSENT_COOKIE = 'fd_external_measurement_v1';
export const ADVERTISING_CONSENT_COOKIE = 'fd_advertising_measurement_v1';
export const EXTERNAL_CONSENT_SIGNAL = 'fd-external-measurement-v1';
export const COMPANY_PATH = '/company';
export const GA_FRAME_PATH = '/company/analytics';
export const COMPANY_LOCATION = 'https://myfinediet.com/company';
export const GA_CONTAINER = 'GTM-KL8CSZFS';
export const COMPANY_EVENT = 'fd_company_view';

export interface ExternalConsent {
  analytics: ConsentChoice;
  advertising: ConsentChoice;
}

type MeasurementRequest = Pick<Request, 'url' | 'headers'>;

export function externalHostAllowed(url: URL, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.NODE_ENV === 'development') {
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  }
  return env.VERCEL_ENV === 'production' && url.origin === 'https://myfinediet.com';
}

export function googleAnalyticsAvailable(request: MeasurementRequest, env: NodeJS.ProcessEnv = process.env): boolean {
  return env.FD_C2_GA4 === 'on' && externalHostAllowed(new URL(request.url), env);
}

export function effectiveExternalConsent(request: MeasurementRequest): ExternalConsent {
  const value = readCookie(request.headers.get('cookie'), EXTERNAL_CONSENT_COOKIE);
  return {
    analytics: value === 'analytics-allowed' && !hasGlobalPrivacyControl(request.headers) ? 'granted' : 'denied',
    // Advertising is held pending a new provider-specific review and disclosure.
    advertising: 'denied',
  };
}

export function canRenderGoogle(
  request: MeasurementRequest,
  path: typeof COMPANY_PATH | typeof GA_FRAME_PATH,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const url = new URL(request.url);
  const frame = path === GA_FRAME_PATH;
  return googleAnalyticsAvailable(request, env)
    && url.href === url.origin + path
    // The frame accepts only the fixed same-origin company referrer. Its own
    // response suppresses that internal referrer on every outbound request.
    && (frame ? request.headers.get('referer') === url.origin + COMPANY_PATH : !request.headers.has('referer'))
    && !hasPreviewCookie(request.headers)
    && !hasSupabaseAuthCookie(request.headers)
    && request.headers.get('sec-fetch-dest') === (frame ? 'iframe' : 'document')
    && (!frame || request.headers.get('sec-fetch-site') === 'same-origin')
    && effectiveExternalConsent(request).analytics === 'granted';
}
