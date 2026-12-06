import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import { describe, expect, test, afterAll } from '@jest/globals';

import { applyCommercialAction, getCommercialState } from '@/lib/commercial/workspace';
import { assertDisposablePostgresHost } from '@/lib/commercial/store/safety';
import { closeCommercialPostgresPool } from '@/lib/commercial/store/postgresStore';
import { startLocalCluster, type LocalCluster } from '@/test/localdb/localPostgres';

describe('disposable local postgres store', () => {
  let cluster: LocalCluster | null = null;

  afterAll(async () => {
    delete process.env.COMMERCIAL_PGHOST;
    delete process.env.COMMERCIAL_PGUSER;
    delete process.env.COMMERCIAL_PGPASSWORD;
    delete process.env.COMMERCIAL_PGDATABASE;
    delete process.env.COMMERCIAL_STORE;
    await closeCommercialPostgresPool();
    if (cluster) await cluster.destroy();
  });

  test('hosted targets are refused before a connection', () => {
    expect(() => assertDisposablePostgresHost('https://example.supabase.co')).toThrow(/hosted/);
    expect(() => assertDisposablePostgresHost('postgresql://postgres:secret@db.example.com/postgres')).toThrow(/hosted/);
    expect(() => assertDisposablePostgresHost('db.internal.example')).toThrow(/loopback/);
  });

  test('a second process reads the local database and no JSON file is written', async () => {
    cluster = await startLocalCluster();
    const client = await cluster.connect();
    try {
      const root = path.join(process.cwd(), 'scripts/sql/commercial');
      await client.query(fs.readFileSync(path.join(root, '001_draft_commercial_management.sql'), 'utf8'));
      const tooEarly = await client.query('SELECT to_regclass($1) AS name', ['public.commercial_renewal_facts']);
      expect(tooEarly.rows[0].name).toBeNull();
      await client.query(fs.readFileSync(path.join(root, '003_draft_operational_facts.sql'), 'utf8'));
    } finally {
      await client.end();
    }

    process.env.COMMERCIAL_STORE = 'local_postgres';
    process.env.COMMERCIAL_PGHOST = cluster.socketDirectory;
    process.env.COMMERCIAL_PGUSER = cluster.descriptor.user;
    process.env.COMMERCIAL_PGPASSWORD = cluster.ownerPassword;
    process.env.COMMERCIAL_PGDATABASE = cluster.descriptor.database;
    delete process.env.COMMERCIAL_WORKSPACE_FILE;
    await closeCommercialPostgresPool();

    const saved = await applyCommercialAction(
      { type: 'create_offer', name: 'Local database check', category: 'Media & Sponsorships', actor: 'admin' },
      '2026-12-06T21:00:00.000Z',
    );
    expect(saved.ok).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), '.local', 'commercial-workspace.json'))).toBe(false);

    const child = spawnSync(
      path.join(process.cwd(), 'node_modules', '.bin', 'tsx'),
      [
        '-e',
        `import { getCommercialState } from './lib/commercial/workspace';
async function main() {
  const state = await getCommercialState();
  const found = state.offers.some((offer) => offer.name === 'Local database check');
  const live = state.offers.some((offer) => offer.liveActivationAuthorized !== false);
  const priced = state.offers.some((offer) => offer.prices.some((price) => price.stripePriceId !== null));
  if (!found || live || priced || state.persistence !== 'local_postgres') {
    console.error(JSON.stringify({ found, live, priced, persistence: state.persistence, names: state.offers.map((offer) => offer.name) }));
    process.exit(1);
  }
}
main().catch((error) => { console.error(error); process.exit(2); });`,
      ],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          COMMERCIAL_STORE: 'local_postgres',
          COMMERCIAL_PGHOST: cluster.socketDirectory,
          COMMERCIAL_PGUSER: cluster.descriptor.user,
          COMMERCIAL_PGPASSWORD: cluster.ownerPassword,
          COMMERCIAL_PGDATABASE: cluster.descriptor.database,
        },
        encoding: 'utf8',
      },
    );
    if (child.status !== 0) {
      throw new Error(`child ${child.status}\n${child.stdout}\n${child.stderr}`);
    }

    const [first, second] = await Promise.all([
      applyCommercialAction(
        { type: 'create_offer', name: 'Parallel A', category: 'Nutrition OS', actor: 'parallel-a' },
        '2026-12-06T21:01:00.000Z',
      ),
      applyCommercialAction(
        { type: 'create_offer', name: 'Parallel B', category: 'Nutrition OS', actor: 'parallel-b' },
        '2026-12-06T21:01:01.000Z',
      ),
    ]);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    const overlap = await cluster.connect();
    try {
      const audits = await overlap.query<{ actor: string }>(
        `SELECT actor FROM public.commercial_audit WHERE actor IN ('parallel-a', 'parallel-b') ORDER BY actor`,
      );
      expect(audits.rows.map((row) => row.actor)).toEqual(['parallel-a', 'parallel-b']);
      const offers = await overlap.query<{ name: string }>(
        `SELECT name FROM public.commercial_offers WHERE name IN ('Parallel A', 'Parallel B') ORDER BY name`,
      );
      expect(offers.rows.map((row) => row.name)).toEqual(['Parallel A', 'Parallel B']);
    } finally {
      await overlap.end();
    }

    const state = await getCommercialState();
    expect(state.persistence).toBe('local_postgres');
    expect(state.offers.some((offer) => offer.name === 'Local database check')).toBe(true);
    expect(state.renewals).toEqual([]);
    expect(state.costs.every((cost) => cost.amountCents === null)).toBe(true);

    const reader = await cluster.connect();
    try {
      await expect(
        reader.query(`UPDATE public.commercial_price_versions SET stripe_price_id = 'price_live' WHERE id = 'price-nos-annual-v1'`),
      ).rejects.toThrow(/commercial_prices_not_activated/);
      const rollback = fs.readFileSync(path.join(process.cwd(), 'scripts/sql/commercial/099_rollback_draft.sql'), 'utf8');
      await reader.query(rollback);
      const left = await reader.query(
        `SELECT COUNT(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'commercial_%'`,
      );
      expect(left.rows[0].n).toBe(0);
    } finally {
      await reader.end();
    }
  }, 120000);
});
