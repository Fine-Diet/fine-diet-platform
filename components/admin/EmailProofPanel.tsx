import { useEffect, useState } from 'react';

type ProofHistory = { recipient: string; canChangeRecipient: boolean; history: { created_at: string; status: string }[] };
type Scoped<T> = { scope: string; value: T };

export function EmailProofPanel({
  slug, messageKey, enabled, version, dirty, endpoint,
}: {
  slug: string;
  endpoint?: string;
  messageKey: string;
  enabled: boolean;
  version: string | null;
  dirty: boolean;
}) {
  const url = endpoint || '/api/admin/campaign-landings/' + slug + '/email-proof';
  const scope = url + (url.includes('?') ? '&key=' : '?key=') + messageKey;
  const [loaded, setLoaded] = useState<Scoped<ProofHistory> | null>(null);
  const [selection, setSelection] = useState<Scoped<string> | null>(null);
  const [notice, setNotice] = useState<Scoped<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);

  // One persistent panel, never a keyed panel per email. Discard previous message state.
  useEffect(() => {
    setLoaded(null);
    setSelection(null);
    setNotice(null);
    setFailed(null);
  }, [scope, enabled]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetch(scope, { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (response.status === 404) {
          if (!controller.signal.aborted) setLoaded(null);
          return;
        }
        if (!response.ok) throw new Error();
        const data: ProofHistory = await response.json();
        if (!controller.signal.aborted) {
          setLoaded({ scope, value: data });
          setFailed(null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(scope);
      });
    return () => controller.abort();
  }, [scope, enabled, refresh]);
  const details = enabled && loaded?.scope === scope ? loaded.value : null;
  const recipient = details?.canChangeRecipient && selection?.scope === scope
    ? selection.value : details?.recipient ?? '';
  const destination = recipient.trim();
  const validRecipient = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(destination) && destination.length <= 254;
  async function send() {
    if (!details || !enabled || busy || dirty || !version || failed === scope || !validRecipient ||
      !window.confirm('Send a test of saved ' + messageKey + ' to ' + destination + ' only?')
    ) return;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: messageKey, expectedUpdatedAt: version, confirm: true, recipient: destination }),
      });
      const result = await response.json();
      setNotice({ scope, value: result.success
        ? 'Test accepted by Resend for ' + destination + '. Check the inbox and Spam.'
        : result.error || 'Test not confirmed.' });
    } catch {
      setNotice({ scope, value: 'Delivery uncertain. Check your inbox before retrying.' });
    } finally {
      setBusy(false);
      setRefresh(n => n + 1);
    }
  }

  return (
    <div hidden={!enabled || (!details && failed !== scope)} className="mb-4">
      <details className="rounded-lg border bg-white px-4 py-2 text-sm" aria-label="Inbox preview">
        <summary className="cursor-pointer font-semibold">Test email · {messageKey}</summary>
        {failed === scope ? <p role="alert" className="mt-3">Test history unavailable. Reload to try again.</p> : details && (
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap items-end gap-3">
              <label className="block min-w-0 flex-1">
                Test recipient
                <input type="email" autoComplete="off" maxLength={254} required
                  value={recipient} readOnly={!details.canChangeRecipient} disabled={busy}
                  onChange={event => { setSelection({ scope, value: event.target.value }); setNotice(null); }}
                  className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 read-only:bg-gray-50" />
              </label>
              <button type="button" onClick={send} disabled={busy || dirty || !version || !validRecipient}
                className="rounded-md bg-brand-400 px-4 py-2 text-brand-50 disabled:opacity-40">
                {busy ? 'Sending test…' : 'Send Test Email'}
              </button>
            </div>
            <p className="text-gray-600">One recipient per test · assigned HTTPS links are clickable in the inbox</p>
            {!validRecipient && <p role="status">Enter one valid email address.</p>}
            {!details.canChangeRecipient && <p>Only an admin can change the test recipient.</p>}
            {dirty && <p>Save drafts before testing your changes.</p>}
            {notice?.scope === scope && <p role="status">{notice.value}</p>}
            <details>
              <summary className="cursor-pointer">Recent tests · {messageKey}</summary>
              {details.history.length ? (
                <ul className="max-h-32 overflow-y-auto">
                  {details.history.map(entry => (
                    <li key={entry.created_at}>{new Date(entry.created_at).toLocaleString()} · {entry.status}</li>
                  ))}
                </ul>
              ) : <p>No tests recorded.</p>}
            </details>
          </div>
        )}
      </details>
    </div>
  );
}
