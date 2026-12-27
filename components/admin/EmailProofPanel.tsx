import { useEffect, useState } from 'react';

type ProofHistory = { recipient: string; history: { created_at: string; status: string }[] };
export function EmailProofPanel({
  slug,
  messageKey,
  version,
  dirty,
}: {
  slug: string;
  messageKey: string;
  version: string | null;
  dirty: boolean;
}) {
  const url = '/api/admin/campaign-landings/' + slug + '/email-proof';
  const [details, setDetails] = useState<ProofHistory | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch(url + '?key=' + messageKey, { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (response.status === 404) return;
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted) {
          setDetails(data);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [url, messageKey, refresh]);
  async function send() {
    if (
      !details ||
      busy ||
      dirty ||
      !version ||
      failed ||
      !window.confirm('Send a test of saved ' + messageKey + ' to ' + details.recipient + ' only?')
    )
      return;
    setBusy(true);
    setNotice('');
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: messageKey, expectedUpdatedAt: version, confirm: true }),
      });
      const result = await response.json();
      setNotice(
        result.success
          ? 'Test accepted by Resend. Check your inbox and Spam.'
          : result.error || 'Test not confirmed.',
      );
    } catch {
      setNotice('Delivery uncertain. Check your inbox before retrying.');
    } finally {
      setBusy(false);
      setRefresh((n) => n + 1);
    }
  }
  if (failed) return <p role="alert">Test history unavailable. Reload to try again.</p>;
  if (!details) return null;
  return (
    <section className="rounded-lg border bg-white p-4 space-y-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold">Inbox preview · {messageKey}</h2>
          <p>Only {details.recipient} · links disabled</p>
        </div>
        <button
          type="button"
          onClick={send}
          disabled={busy || dirty || !version}
          className="rounded-md bg-brand-400 px-4 py-2 text-brand-50 disabled:opacity-40"
        >
          {busy ? 'Sending test…' : 'Send Test Email'}
        </button>
      </div>
      {dirty && <p>Save drafts before testing your changes.</p>}
      {notice && <p role="status">{notice}</p>}
      <details>
        <summary>Recent tests</summary>
        {details.history.length ? (
          <ul>
            {details.history.map((entry) => (
              <li key={entry.created_at}>
                {new Date(entry.created_at).toLocaleString()} · {entry.status}
              </li>
            ))}
          </ul>
        ) : (
          <p>No tests recorded.</p>
        )}
      </details>
    </section>
  );
}
