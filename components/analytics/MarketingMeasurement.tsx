'use client';

import { useRouter } from 'next/router';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  browserHasGpc,
  isMeasurementEnabledInBrowser,
  readBrowserConsent,
  saveConsent,
  trackCtaClick,
  trackPageView,
} from '@/lib/marketing/client';
import { OPEN_SETTINGS_EVENT, type ConsentChoice } from '@/lib/marketing/consent';
import { isCtaKey } from '@/lib/marketing/taxonomy';

/**
 * Consent banner plus consented page-view and CTA measurement. Renders
 * nothing and sends nothing when measurement is disabled. The banner offers
 * Accept and Decline with equal weight and can be reopened from the footer.
 */
export function MarketingMeasurement() {
  const router = useRouter();
  const enabled = isMeasurementEnabledInBrowser();
  const [choice, setChoice] = useState<ConsentChoice | null>(null);
  const [open, setOpen] = useState(false);
  const [gpc, setGpc] = useState(false);
  const [saving, setSaving] = useState(false);
  const lastTrackedPath = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const current = readBrowserConsent();
    setChoice(current);
    setGpc(browserHasGpc());
    if (!current && !browserHasGpc()) setOpen(true);
    const reopen = () => {
      setChoice(readBrowserConsent());
      setOpen(true);
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, reopen);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, reopen);
  }, [enabled]);

  useEffect(() => {
    if (!enabled || choice !== 'granted' || !router.isReady) return;
    const track = (isFirstOfPageLoad: boolean) => {
      const path = window.location.pathname;
      if (path === lastTrackedPath.current) return;
      lastTrackedPath.current = path;
      trackPageView(isFirstOfPageLoad);
    };
    track(lastTrackedPath.current === null);
    const onRoute = () => track(false);
    router.events.on('routeChangeComplete', onRoute);
    return () => router.events.off('routeChangeComplete', onRoute);
  }, [enabled, choice, router.isReady, router.events]);

  useEffect(() => {
    if (!enabled || choice !== 'granted') return;
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest('[data-analytics-cta]') : null;
      const key = target?.getAttribute('data-analytics-cta');
      if (isCtaKey(key)) trackCtaClick(key);
    };
    document.addEventListener('click', onClick, { capture: true });
    return () => document.removeEventListener('click', onClick, { capture: true });
  }, [enabled, choice]);

  const decide = useCallback(async (next: ConsentChoice) => {
    setSaving(true);
    const saved = await saveConsent(next);
    setSaving(false);
    if (saved !== 'granted') lastTrackedPath.current = null;
    setChoice(saved ?? readBrowserConsent());
    setOpen(false);
  }, []);

  if (!enabled || !open) return null;

  const buttonClass =
    'min-w-[8rem] rounded-full border border-white/70 px-5 py-2 text-sm font-medium text-white antialiased hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-60';

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-labelledby="fd-analytics-consent-title"
      aria-describedby="fd-analytics-consent-body"
      className="fixed inset-x-4 bottom-4 z-[190] mx-auto max-w-xl rounded-2xl bg-brand-800/95 p-5 text-white shadow-xl backdrop-blur-sm"
    >
      <h2 id="fd-analytics-consent-title" className="text-base font-semibold antialiased">
        Analytics settings
      </h2>
      <p id="fd-analytics-consent-body" className="mt-2 text-sm text-white/85 antialiased">
        With your permission we count page visits and button clicks on our public pages, using a random
        identifier that lasts up to 30 days, to understand which pages help people get started. This choice is
        for Fine Diet’s own measurement. Checkout and sign-in work the same either way.{' '}
        <a href="/privacy#external-measurement" className="underline">External measurement settings</a>.
        {gpc ? ' Your browser sends a Global Privacy Control signal, so analytics stay off.' : ''}
        {choice ? ` Current choice: ${choice === 'granted' ? 'allowed' : 'declined'}.` : ''}
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        <button type="button" className={buttonClass} disabled={saving || gpc} onClick={() => decide('granted')}>
          Allow analytics
        </button>
        <button type="button" className={buttonClass} disabled={saving} onClick={() => decide('denied')}>
          Decline
        </button>
        {choice && (
          <button
            type="button"
            className="text-sm text-white/70 underline antialiased"
            onClick={() => setOpen(false)}
          >
            Close
          </button>
        )}
      </div>
    </div>
  );
}

export default MarketingMeasurement;
