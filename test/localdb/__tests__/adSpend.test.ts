import path from 'node:path';
import type { Client } from 'pg';

import type { AdSpendPreview, AdSpendRow } from '@/lib/commercial/adSpend';
import { readAdSpend, storeAdSpend } from '@/lib/commercial/adSpendStore';
import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

const migration = path.join(process.cwd(), 'scripts/sql/commercial/015_ad_spend.sql');
const actorId = '00000000-0000-4000-8000-000000000001';
const originalFlag = process.env.FD_C2_AD_SPEND;
const row: AdSpendRow = {
  day: '2026-12-08', campaignKey: 'test-neutral', campaignId: '12345678901234567890',
  costCents: 12345, impressions: 40, clicks: 3,
};

function preview(sha256: string, exportedAt: string, platform: AdSpendPreview['platform'] = 'google'): AdSpendPreview {
  return {
    platform, accountId: platform === 'google' ? '1234567890' : '533815471008019',
    sha256: sha256.repeat(64), reviewKey: 'local', exportedAt, from: row.day, to: row.day, rows: 1,
    costCents: row.costCents, impressions: row.impressions, clicks: row.clicks,
  };
}

describe('015 campaign spend on disposable PostgreSQL', () => {
  let cluster: LocalCluster;
  let owner: Client;
  let runtime: Client;
  beforeAll(async () => {
    cluster = await startLocalCluster();
    owner = await cluster.connect();
    runtime = await cluster.connect();
    await owner.query(`
      CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN BYPASSRLS; CREATE ROLE commercial_runtime NOLOGIN;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role, commercial_runtime;
    `);
  });
  afterAll(async () => {
    if (originalFlag === undefined) delete process.env.FD_C2_AD_SPEND;
    else process.env.FD_C2_AD_SPEND = originalFlag;
    await runtime?.end();
    await owner?.end();
    await cluster?.destroy();
  });

  const query = async <T,>(sql: string, params?: unknown[]) => (await runtime.query(sql, params)).rows as T[];

  test('fails closed on an unverified project and applies twice locally', async () => {
    await expect(applySqlFile(owner, migration)).rejects.toThrow(/reviewed production or disposable/);
    await owner.query('ROLLBACK');
    await owner.query("SELECT set_config('commercial.expected_project_ref', 'tssvlflebugqhtogqdfs', false)");
    await expect(applySqlFile(owner, migration)).rejects.toThrow(/verified B3 production baseline/);
    await owner.query('ROLLBACK');
    await owner.query("SELECT set_config('commercial.expected_project_ref', 'disposable_local', false)");
    await applySqlFile(owner, migration);
    await applySqlFile(owner, migration);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await runtime.query(`SET ROLE ${role}`);
      await expect(runtime.query('SELECT * FROM public.commercial_ad_spend_daily')).rejects.toThrow(/permission denied/);
      await expect(runtime.query('SELECT * FROM public.commercial_ad_spend_imports')).rejects.toThrow(/permission denied/);
    }
    await runtime.query('SET ROLE commercial_runtime');
  });

  test('reports pipeline ready on an empty registry and empty schema', async () => {
    process.env.FD_C2_AD_SPEND = 'on';
    const range = { from: '2026-12-08', to: '2026-12-09' };
    expect(await readAdSpend(range, new Date('2026-12-10'), query)).toMatchObject({
      status: 'ready', days: 2, rows: [], receipts: [], activeMappings: 0,
    });
  });

  test('imports both providers, retries idempotently and keeps the latest correction', async () => {
    const current = preview('a', '2026-12-09T14:00:00Z');
    expect(await storeAdSpend(current, [row], actorId, query)).toEqual({ duplicate: false, applied: 1, skipped: 0 });
    expect(await storeAdSpend(current, [row], actorId, query)).toEqual({ duplicate: true, applied: 0, skipped: 1 });
    await storeAdSpend(preview('b', '2026-12-09T16:00:00Z'), [{ ...row, costCents: 12450 }], actorId, query);
    expect(await storeAdSpend(preview('c', '2026-12-09T15:00:00Z'), [row], actorId, query))
      .toEqual({ duplicate: false, applied: 0, skipped: 1 });
    await storeAdSpend(preview('d', '2026-12-09T14:00:00Z', 'meta'), [{ ...row, costCents: 0 }], actorId, query);

    const report = await readAdSpend({ from: '2026-12-08', to: '2026-12-09' }, new Date('2026-12-10'), query);
    expect(report).toMatchObject({
      status: 'ready', days: 2,
      rows: [
        { platform: 'google', campaignId: row.campaignId, impressions: '40', costCents: '12450', clicks: '3', reportedDays: 1 },
        { platform: 'meta', campaignId: row.campaignId, costCents: '0', reportedDays: 1 },
      ],
    });
    expect(await query('SELECT click_metric FROM public.commercial_ad_spend_daily ORDER BY platform'))
      .toEqual([{ click_metric: 'Clicks' }, { click_metric: 'Link clicks' }]);
  });

  test('A → B → A uses the newest export even when both A files have identical bytes', async () => {
    const first = preview('1', '2026-12-09T14:00:00Z');
    const corrected = preview('2', '2026-12-09T15:00:00Z');
    const restored = preview('1', '2026-12-09T16:00:00Z');
    const campaign = { ...row, campaignId: '101', costCents: 10000 };

    expect(await storeAdSpend(first, [campaign], actorId, query)).toMatchObject({ applied: 1 });
    expect(await storeAdSpend(corrected, [{ ...campaign, costCents: 12000 }], actorId, query)).toMatchObject({ applied: 1 });
    expect(await storeAdSpend(first, [campaign], actorId, query))
      .toEqual({ duplicate: true, applied: 0, skipped: 1 });
    expect(await query('SELECT cost_cents FROM public.commercial_ad_spend_daily WHERE campaign_id = $1', [campaign.campaignId]))
      .toEqual([{ cost_cents: '12000' }]);

    expect(await storeAdSpend(restored, [campaign], actorId, query))
      .toEqual({ duplicate: false, applied: 1, skipped: 0 });
    expect(await storeAdSpend(restored, [campaign], actorId, query))
      .toEqual({ duplicate: true, applied: 0, skipped: 1 });
    expect(await query(`
      SELECT d.cost_cents AS cost, r.exported_at AS export
      FROM public.commercial_ad_spend_daily d
      JOIN public.commercial_ad_spend_imports r
        ON (r.platform, r.account_id, r.sha256, r.exported_at)
         = (d.platform, d.account_id, d.report_sha256, d.reported_at)
      WHERE d.campaign_id = $1
    `, [campaign.campaignId])).toEqual([{ cost: '10000', export: new Date(restored.exportedAt) }]);
    expect(await query('SELECT exported_at FROM public.commercial_ad_spend_imports WHERE sha256 = $1 ORDER BY exported_at', [first.sha256]))
      .toEqual([{ exported_at: new Date(first.exportedAt) }, { exported_at: new Date(restored.exportedAt) }]);
    await expect(runtime.query(
      'UPDATE public.commercial_ad_spend_daily SET reported_at = $1 WHERE campaign_id = $2',
      ['2026-12-09T17:00:00Z', campaign.campaignId],
    )).rejects.toThrow(/foreign key constraint/);
  });

  test('an unchanged newer export advances freshness past an out-of-sequence correction', async () => {
    const first = preview('3', '2026-12-09T14:00:00Z');
    const unchanged = preview('3', '2026-12-09T16:00:00Z');
    const intermediate = preview('4', '2026-12-09T15:00:00Z');
    const sameTime = preview('5', unchanged.exportedAt);
    const campaign = { ...row, campaignId: '102', costCents: 10000 };
    const correction = { ...campaign, costCents: 12000 };

    await storeAdSpend(first, [campaign], actorId, query);
    expect(await storeAdSpend(unchanged, [campaign], actorId, query))
      .toEqual({ duplicate: false, applied: 1, skipped: 0 });
    expect(await storeAdSpend(intermediate, [correction], actorId, query))
      .toEqual({ duplicate: false, applied: 0, skipped: 1 });
    expect(await storeAdSpend(sameTime, [correction], actorId, query))
      .toEqual({ duplicate: false, applied: 0, skipped: 1 });
    expect(await query('SELECT cost_cents, reported_at FROM public.commercial_ad_spend_daily WHERE campaign_id = $1', [campaign.campaignId]))
      .toEqual([{ cost_cents: '10000', reported_at: new Date(unchanged.exportedAt) }]);
    expect(await query('SELECT count(*)::int AS n FROM public.commercial_ad_spend_imports WHERE sha256 = $1', [intermediate.sha256]))
      .toEqual([{ n: 1 }]);
  });

  test('an invalid row aborts the entire receipt and existing mappings cannot be rewritten', async () => {
    const p = preview('e', '2026-12-09T18:00:00Z');
    await expect(storeAdSpend(p, [row, { ...row, campaignId: '111', impressions: -1 }], actorId, query)).rejects.toThrow();
    expect(await query('SELECT count(*)::int AS n FROM public.commercial_ad_spend_imports WHERE sha256 = $1', [p.sha256])).toEqual([{ n: 0 }]);
    expect(await storeAdSpend(p, [{ ...row, campaignKey: 'other' }], actorId, query)).toMatchObject({ applied: 0, skipped: 1 });
    await expect(runtime.query('UPDATE public.commercial_ad_spend_daily SET campaign_key = $1', ['other'])).rejects.toThrow(/permission denied/);
    await expect(runtime.query('DELETE FROM public.commercial_ad_spend_daily')).rejects.toThrow(/permission denied/);
    await expect(runtime.query('UPDATE public.commercial_ad_spend_imports SET exported_at = now()')).rejects.toThrow(/permission denied/);
    await expect(runtime.query('DELETE FROM public.commercial_ad_spend_imports')).rejects.toThrow(/permission denied/);
  });
});
