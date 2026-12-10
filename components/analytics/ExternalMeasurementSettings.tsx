import { useEffect, useState } from 'react';

import { browserHasGpc } from '@/lib/marketing/client';
import type { ConsentChoice } from '@/lib/marketing/consent';
import { COMPANY_PATH, EXTERNAL_CONSENT_SIGNAL, type ExternalConsent } from '@/lib/marketing/externalConsent';

const endpoint = '/api/analytics/external-consent';
type State = ExternalConsent & { analyticsAvailable: boolean; gpc: boolean };

function pauseGoogleInBrowser() {
  try { localStorage.setItem(EXTERNAL_CONSENT_SIGNAL, 'denied'); } catch { /* The company page fails closed without storage. */ }
  if (typeof BroadcastChannel === 'function') {
    const channel = new BroadcastChannel(EXTERNAL_CONSENT_SIGNAL);
    channel.postMessage('denied');
    channel.close();
  }
}

export function ExternalMeasurementSettings() {
  const [state, setState] = useState<State | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [gpc, setGpc] = useState(false);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setGpc(browserHasGpc());
    try { setPaused(localStorage.getItem(EXTERNAL_CONSENT_SIGNAL) === 'denied'); }
    catch { setPaused(true); }
    fetch(endpoint, { cache: 'no-store', signal: controller.signal })
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then(setState)
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  async function choose(purpose: keyof ExternalConsent, choice: ConsentChoice) {
    setSaving(true);
    setFeedback('');
    const requested = browserHasGpc() ? 'denied' : choice;
    if (purpose === 'analytics' && requested === 'denied') {
      pauseGoogleInBrowser();
      setPaused(true);
    }
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ purpose, choice: requested }),
      });
      if (!response.ok) throw new Error('Preference was not saved');
      const saved: State = await response.json();
      if (purpose === 'analytics' && saved.analytics === 'granted') {
        localStorage.removeItem(EXTERNAL_CONSENT_SIGNAL);
        setPaused(false);
      }
      setState(saved);
      setFeedback('Preference saved.');
    } catch {
      setFeedback('We could not save your preference. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  const analyticsDisabled = !state?.analyticsAvailable || gpc || state.gpc;
  const button = 'rounded-full border border-white/70 px-4 py-2 text-sm hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white disabled:opacity-50';

  return (
    <section id="external-measurement" aria-labelledby="external-measurement-title" className="space-y-4 rounded-2xl border border-white/20 p-5 text-white">
      <h2 id="external-measurement-title" className="text-xl font-semibold">External measurement settings</h2>
      <fieldset className="space-y-2">
        <legend className="font-semibold">Google Analytics</legend>
        <p className="text-sm">
          If you allow it, Google Analytics measures visits to our company information page. Google receives a page event and browser connection data.
          Your choice for Fine Diet’s own analytics is separate.
        </p>
        <p className="text-sm">{gpc || state?.gpc ? 'Off because your browser sends Global Privacy Control.' :
          state?.analyticsAvailable ? (state.analytics === 'granted' && !paused ? 'Allowed.' : 'Off.') : 'Off. Google Analytics is currently unavailable.'}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={saving || analyticsDisabled} onClick={() => choose('analytics', 'granted')}>Allow Google Analytics</button>
          <button type="button" className={button} disabled={saving} onClick={() => choose('analytics', 'denied')}>Decline Google Analytics</button>
        </div>
        <a href={COMPANY_PATH} rel="noreferrer" className="inline-block text-sm underline">Company information</a>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="font-semibold">Advertising measurement</legend>
        <p className="text-sm">Off. Fine Diet will ask for a separate choice before using a website advertising tracker.</p>
        <button type="button" className={button} disabled={saving} onClick={() => choose('advertising', 'denied')}>Decline advertising measurement</button>
      </fieldset>
      <p role="status" className="text-sm">{feedback}</p>
    </section>
  );
}
