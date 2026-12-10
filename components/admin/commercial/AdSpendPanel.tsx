import { type FormEvent, useState } from 'react';
import { useRouter } from 'next/router';

import {
  AD_SPEND_PLATFORMS,
  AD_SPEND_ZONE,
  MAX_AD_SPEND_BYTES,
  type AdSpendPreview,
  type AdSpendReport,
} from '@/lib/commercial/adSpend';
import { campaignLabel, type AdPlatform } from '@/lib/marketing/campaigns';

const endpoint = '/api/admin/commercial/ad-spend';
const button = 'rounded bg-brand-800 px-4 py-2 text-sm font-medium text-white disabled:opacity-50';
const field = 'block w-full rounded border border-brand-300 bg-white p-2 text-sm';

function usd(cents: string | number): string {
  const digits = String(cents).padStart(3, '0');
  return `$${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${digits.slice(-2)}`;
}

function SpendImport() {
  const router = useRouter();
  const [platform, setPlatform] = useState<AdPlatform>('google');
  const [accountId, setAccountId] = useState('');
  const [exportTime, setExportTime] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<AdSpendPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || busy) return;
    if (file.size > MAX_AD_SPEND_BYTES) {
      setFeedback('Choose a CSV up to 128 KiB.');
      return;
    }
    setBusy(true);
    setFeedback('');
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: preview ? 'import' : 'preview',
          platform,
          accountId: accountId.trim(),
          exportedAt: new Date(exportTime).toISOString(),
          csv: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer()),
          ...(preview ? { reviewKey: preview.reviewKey } : {}),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'The report could not be processed.');
      if (preview) {
        const { duplicate, applied, skipped } = data.result;
        setFeedback(duplicate
          ? 'This export was already imported with the same file and export time.'
          : `Import recorded. Applied ${applied} rows. Skipped ${skipped} rows already current or newer, or with a different stored mapping.`);
        setPreview(null);
        await router.replace(router.asPath, undefined, { scroll: false });
      } else {
        setPreview(data.preview);
      }
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'The report could not be processed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="mt-4 space-y-3" onSubmit={submit} onChange={() => { setPreview(null); setFeedback(''); }}>
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Provider
          <select className={field} value={platform} onChange={(event) => setPlatform(event.target.value as AdPlatform)}>
            <option value="google">Google Ads</option>
            <option value="meta">Meta Ads</option>
          </select>
        </label>
        <label className="text-sm">Provider account ID
          <input className={field} value={accountId} onChange={(event) => setAccountId(event.target.value)} maxLength={24} required />
        </label>
        <label className="text-sm">Actual export time in your browser’s timezone
          <input className={field} type="datetime-local" step="1" value={exportTime} onChange={(event) => setExportTime(event.target.value)} required />
        </label>
        <label className="text-sm">Daily campaign CSV
          <input className={field} type="file" accept=".csv,text/csv" onChange={(event) => setFile(event.target.files?.[0] ?? null)} required />
        </label>
      </fieldset>
      {preview && (
        <div className="rounded border border-brand-300 p-3 text-sm" aria-live="polite">
          <p>{AD_SPEND_PLATFORMS[preview.platform].label} account {preview.accountId} · {preview.from} through {preview.to} · {preview.rows} rows</p>
          <p>{usd(preview.costCents)} USD · {preview.impressions} impressions · {preview.clicks} {AD_SPEND_PLATFORMS[preview.platform].metric.toLowerCase()}</p>
          <p>Exported {preview.exportedAt} · SHA-256 <code className="break-all">{preview.sha256}</code></p>
        </div>
      )}
      <button type="submit" className={button} disabled={busy}>{preview ? 'Confirm import' : 'Preview CSV'}</button>
      {feedback && <p className="text-sm" role="status">{feedback}</p>}
    </form>
  );
}

export function AdSpendPanel({ report }: { report: AdSpendReport }) {
  return (
    <section aria-labelledby="ad-spend-title" className="my-4 rounded-lg border border-brand-200 bg-white p-4">
      <h2 className="mb-2 text-lg font-semibold" id="ad-spend-title">Advertising expenditure</h2>
      <p className="text-sm">
        Google Ads Clicks and Meta Link clicks come from provider exports. Fine Diet reports consented first-touch journeys and verified captured payments separately on this page.
        Amounts are observed media spend in USD for completed {AD_SPEND_ZONE} days. Only the date range applies to these exports. Missing days are unavailable. CAC and ROAS are unavailable.
      </p>
      {report.status === 'disabled' && <p className="mt-2 text-sm">Imports are off. Expenditure unavailable.</p>}
      {report.status === 'unavailable' && <p className="mt-2 text-sm">Expenditure unavailable for the selected dates.</p>}
      {report.status === 'ready' && (
        <>
          <p className="mt-2 text-sm">{report.from} through {report.to}. {report.activeMappings} active approved provider mappings.</p>
          {Object.entries(AD_SPEND_PLATFORMS).map(([platform, source]) => {
            const rows = report.rows.filter((row) => row.platform === platform);
            return (
              <div className="mt-4 overflow-x-auto" key={platform}>
                <h3 className="font-semibold">{source.label}</h3>
                {rows.length === 0 ? <p className="text-sm">No mapped exports in this period. Expenditure unavailable.</p> : (
                  <table className="w-full text-left text-sm">
                    <thead><tr>{['Campaign', 'Account / campaign ID', 'Reported days', 'Observed spend (USD)', 'Impressions', source.metric, 'Latest export (UTC)'].map((column) => (
                      <th scope="col" className="py-2 pr-3" key={column}>{column}</th>
                    ))}</tr></thead>
                    <tbody>{rows.map((row) => (
                      <tr key={`${row.accountId}:${row.campaignId}:${row.campaignKey}`} className="border-t border-brand-100">
                        <th scope="row" className="py-2 pr-3">{campaignLabel(row.campaignKey)}</th>
                        <td className="pr-3">{row.accountId} / {row.campaignId}</td>
                        <td className="pr-3">{row.reportedDays} of {report.days} ({row.from} to {row.to})</td>
                        <td className="pr-3">{usd(row.costCents)}</td>
                        <td className="pr-3">{row.impressions}</td>
                        <td className="pr-3">{row.clicks}</td>
                        <td className="pr-3">{row.exportedAt}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                )}
              </div>
            );
          })}
          {report.activeMappings > 0
            ? <SpendImport />
            : <p className="mt-3 text-sm">Imports are ready when a campaign has an approved provider mapping.</p>}
          {report.receipts.length > 0 && (
            <details className="mt-4 text-sm">
              <summary>Recent import receipts</summary>
              <ul className="list-disc space-y-1 pl-5">
                {report.receipts.map((entry) => (
                  <li key={`${entry.platform}:${entry.accountId}:${entry.sha256}:${entry.exportedAt}`}>
                    {AD_SPEND_PLATFORMS[entry.platform].label} · {entry.accountId} · {entry.from} through {entry.to} · {entry.rows} submitted rows · {entry.exportedAt}
                    <br /><code className="break-all">{entry.sha256}</code>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
