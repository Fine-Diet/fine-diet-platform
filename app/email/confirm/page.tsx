'use client';

import { FormEvent, useEffect, useState } from 'react';

export default function ConfirmEmailPage() {
  const [token, setToken] = useState<string | null>(null);
  const [state, setState] = useState<'ready' | 'submitting' | 'success' | 'error'>('ready');
  const [message, setMessage] = useState('Confirm the email preferences you requested.');

  useEffect(() => {
    const value = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('t');
    if (value) setToken(value);
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
  }, []);

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) {
      setState('error');
      setMessage('This confirmation link is invalid or expired.');
      return;
    }
    setState('submitting');
    try {
      const response = await fetch('/api/people/email-consent/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      const body = await response.json();
      if (!response.ok || body.ok !== true) throw new Error(body.error || 'This link could not be confirmed.');
      setState('success');
      setMessage('Your email preferences are confirmed.');
    } catch (error) {
      setState('error');
      setMessage(error instanceof Error ? error.message : 'This link could not be confirmed.');
    }
  }

  return <main className="mx-auto max-w-xl px-6 py-20 text-center">
    <h1 className="text-3xl font-semibold">Confirm your email</h1>
    <p className="mt-4" role="status" aria-live="polite" aria-atomic="true">{message}</p>
    {state !== 'success' && <form onSubmit={confirm} className="mt-8">
      <button type="submit" disabled={state === 'submitting' || !token} className="rounded-full bg-neutral-900 px-6 py-3 text-white disabled:opacity-50">
        {state === 'submitting' ? 'Confirming…' : state === 'error' ? 'Try again' : 'Confirm preferences'}
      </button>
    </form>}
  </main>;
}
