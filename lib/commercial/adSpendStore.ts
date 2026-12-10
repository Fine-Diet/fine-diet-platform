import { createHash } from 'node:crypto';

import { currentCampaignEnvironment } from '@/lib/marketing/campaigns';
import {
  AD_SPEND_PLATFORMS,
  type AdSpendInput,
  type AdSpendPreview,
  type AdSpendReceipt,
  type AdSpendReport,
  type AdSpendReportRow,
  type AdSpendRow,
  calendarAdDay,
  listedAdMappings,
  parseAdSpend,
} from './adSpend';
import { resolveMarketingPeriod, type OperationalQuery } from './marketingReport';
import type { PeriodFilter } from './reportingPeriod';
import { queryOperational } from './store/postgresStore';

export function adSpendEnabled() {
  return process.env.FD_C2_AD_SPEND === 'on';
}

export function previewAdSpend(
  input: AdSpendInput,
  now = new Date(),
): { preview: AdSpendPreview; rows: AdSpendRow[] } {
  const { accountId, rows } = parseAdSpend(input, currentCampaignEnvironment(), now);
  const days = rows.map(({ day }) => day).sort();
  const totals = rows.reduce((total, row) => ({
    costCents: total.costCents + row.costCents,
    impressions: total.impressions + row.impressions,
    clicks: total.clicks + row.clicks,
  }), { costCents: 0, impressions: 0, clicks: 0 });
  const sha256 = createHash('sha256').update(input.csv, 'utf8').digest('hex');
  const reviewKey = createHash('sha256').update(JSON.stringify([
    input.platform, accountId, input.exportedAt, sha256, rows,
  ])).digest('hex');
  return {
    preview: {
      platform: input.platform,
      accountId,
      exportedAt: input.exportedAt,
      rows: rows.length,
      from: days[0],
      to: days[days.length - 1],
      sha256,
      reviewKey,
      ...totals,
    },
    rows,
  };
}

// Identical CSV bytes can represent a newer provider observation. Each
// receipt identifies both the content and its original export time.
const APPLY_IMPORT = `
  WITH receipt AS (
    INSERT INTO public.commercial_ad_spend_imports
      (platform, account_id, sha256, exported_at, imported_by, report_from, report_to, row_count)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (platform, account_id, sha256, exported_at) DO NOTHING
    RETURNING *
  ), applied AS (
    INSERT INTO public.commercial_ad_spend_daily AS current
      (platform, account_id, campaign_id, campaign_key, day, cost_cents, impressions,
       clicks, click_metric, report_sha256, reported_at)
    SELECT receipt.platform, receipt.account_id, x."campaignId", x."campaignKey",
      x.day, x."costCents", x.impressions, x.clicks, $9, receipt.sha256, receipt.exported_at
    FROM receipt CROSS JOIN jsonb_to_recordset($10::jsonb)
      AS x("campaignId" text, "campaignKey" text, day date, "costCents" bigint, impressions integer, clicks integer)
    ORDER BY x."campaignId", x.day
    ON CONFLICT (platform, account_id, campaign_id, day) DO UPDATE SET
      cost_cents = EXCLUDED.cost_cents,
      impressions = EXCLUDED.impressions,
      clicks = EXCLUDED.clicks,
      report_sha256 = EXCLUDED.report_sha256,
      reported_at = EXCLUDED.reported_at
    WHERE current.reported_at < EXCLUDED.reported_at AND current.campaign_key = EXCLUDED.campaign_key
    RETURNING 1
  )
  SELECT EXISTS(SELECT 1 FROM receipt) AS accepted, (SELECT count(*)::int FROM applied) AS applied
`;

export async function storeAdSpend(
  preview: AdSpendPreview,
  rows: AdSpendRow[],
  actorId: string,
  query: OperationalQuery = queryOperational,
): Promise<{ duplicate: boolean; applied: number; skipped: number }> {
  const [result] = await query<{ accepted: boolean; applied: number }>(APPLY_IMPORT, [
    preview.platform, preview.accountId, preview.sha256, preview.exportedAt, actorId,
    preview.from, preview.to, rows.length, AD_SPEND_PLATFORMS[preview.platform].metric, JSON.stringify(rows),
  ]);
  return { duplicate: !result.accepted, applied: result.applied, skipped: rows.length - result.applied };
}

export async function readAdSpend(
  period: PeriodFilter,
  now = new Date(),
  query: OperationalQuery = queryOperational,
): Promise<AdSpendReport> {
  if (!adSpendEnabled()) return { status: 'disabled' };
  if ((period.from && !calendarAdDay(period.from)) || (period.to && !calendarAdDay(period.to))) return { status: 'unavailable' };
  const range = resolveMarketingPeriod(period, now.toISOString());
  if ('error' in range) return { status: 'unavailable' };
  const { from, to } = range;
  try {
    const [rows, receipts] = await Promise.all([
      query<AdSpendReportRow>(`
        SELECT platform, account_id AS "accountId", campaign_id AS "campaignId", campaign_key AS "campaignKey",
          sum(cost_cents)::text AS "costCents", sum(impressions)::text AS impressions, sum(clicks)::text AS clicks,
          count(*)::int AS "reportedDays", to_char(min(day), 'YYYY-MM-DD') AS "from",
          to_char(max(day), 'YYYY-MM-DD') AS "to", max(reported_at) AS "exportedAt"
        FROM public.commercial_ad_spend_daily WHERE day BETWEEN $1::date AND $2::date
        GROUP BY platform, account_id, campaign_id, campaign_key
        ORDER BY platform, campaign_key, account_id, campaign_id
      `, [from, to]),
      query<AdSpendReceipt>(`
        SELECT platform, account_id AS "accountId", sha256, exported_at AS "exportedAt",
          to_char(report_from, 'YYYY-MM-DD') AS "from", to_char(report_to, 'YYYY-MM-DD') AS "to", row_count AS rows
        FROM public.commercial_ad_spend_imports
        WHERE report_from <= $2::date AND report_to >= $1::date
        ORDER BY imported_at DESC, platform, account_id, sha256, exported_at DESC
        LIMIT 5
      `, [from, to]),
    ]);
    return {
      status: 'ready', from, to,
      days: (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1,
      activeMappings: listedAdMappings(currentCampaignEnvironment()).filter((mapping) => mapping.active).length,
      rows: rows.map((row) => ({ ...row, exportedAt: new Date(row.exportedAt).toISOString() })),
      receipts: receipts.map((receipt) => ({ ...receipt, exportedAt: new Date(receipt.exportedAt).toISOString() })),
    };
  } catch {
    return { status: 'unavailable' };
  }
}
