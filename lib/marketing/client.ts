/**
 * Browser side of consented measurement. Nothing is sent unless the visitor
 * has granted analytics consent and the browser does not assert Global
 * Privacy Control. Requests are fire-and-forget: a failure never affects the page.
 */

import {
  CONSENT_CHANGED_EVENT,
  CONSENT_COOKIE,
  OPEN_SETTINGS_EVENT,
  parseConsent,
  readCookie,
  type ConsentChoice,
} from './consent';
import type { CtaKey } from './taxonomy';

export function isMeasurementEnabledInBrowser(): boolean {
  return process.env.NEXT_PUBLIC_MARKETING_MEASUREMENT === 'on';
}

export function browserHasGpc(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
}

export function readBrowserConsent(): ConsentChoice | null {
  if (typeof document === 'undefined') return null;
  return parseConsent(readCookie(document.cookie, CONSENT_COOKIE));
}

let withdrawnThisPage = false;

function canSend(): boolean {
  return !withdrawnThisPage && isMeasurementEnabledInBrowser() && !browserHasGpc() && readBrowserConsent() === 'granted';
}

function newEventId(): string | null {
  if (typeof crypto === 'undefined' || typeof crypto.randomUUID !== 'function') return null;
  return crypto.randomUUID();
}

function post(body: Record<string, unknown>): void {
  const eventId = newEventId();
  if (!eventId) return;
  fetch('/api/analytics/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ eventId, ...body }),
    credentials: 'same-origin',
    keepalive: true,
  }).catch(() => undefined);
}

function currentPath(): string {
  const probe = new URLSearchParams(window.location.search).get('fd_probe') === '1';
  return probe ? `${window.location.pathname}?fd_probe=1` : window.location.pathname;
}

/** Only the referrer host and the three UTM tokens leave the browser; the server reduces them to categories. */
function landingContext(): Record<string, unknown> {
  const params = new URLSearchParams(window.location.search);
  let referrerHost: string | null = null;
  try {
    referrerHost = document.referrer ? new URL(document.referrer).hostname : null;
  } catch {
    referrerHost = null;
  }
  const utm = {
    source: params.get('utm_source')?.slice(0, 100) ?? null,
    medium: params.get('utm_medium')?.slice(0, 100) ?? null,
    campaign: params.get('utm_campaign')?.slice(0, 100) ?? null,
  };
  return { referrerHost: referrerHost?.slice(0, 253) ?? null, utm };
}

export function trackPageView(isFirstOfPageLoad: boolean): void {
  if (!canSend()) return;
  post({ type: 'page_view', path: currentPath(), ...(isFirstOfPageLoad ? landingContext() : {}) });
}

export function trackCtaClick(cta: CtaKey): void {
  if (!canSend()) return;
  post({ type: 'cta_click', path: currentPath(), cta });
}

export function linkAssessmentSession(assessmentSessionId: string): void {
  if (!canSend() || assessmentSessionId.startsWith('fd-preview-')) return;
  post({ type: 'assessment_link', path: currentPath(), assessmentSessionId });
}

export async function saveConsent(choice: ConsentChoice): Promise<ConsentChoice | null> {
  withdrawnThisPage = choice === 'denied';
  try {
    const response = await fetch('/api/analytics/consent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ choice }),
      credentials: 'same-origin',
    });
    if (!response.ok) return null;
    const result = (await response.json()) as { choice?: ConsentChoice };
    withdrawnThisPage = result.choice !== 'granted';
    window.dispatchEvent(new CustomEvent(CONSENT_CHANGED_EVENT, { detail: result.choice ?? null }));
    return result.choice ?? null;
  } catch {
    return null;
  }
}

export function openAnalyticsSettings(): void {
  window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT));
}
