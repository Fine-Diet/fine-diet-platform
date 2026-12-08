import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';

import { describe, expect, test, afterAll } from '@jest/globals';
import type { Client } from 'pg';

import { createFixtureState } from '@/lib/commercial/fixtures';
import { applyCommercialAction, getCommercialState } from '@/lib/commercial/workspace';
import { assertDestructiveTestHost, assertDisposablePostgresHost, COMMERCIAL_TABLES } from '@/lib/commercial/store/safety';
import { closeCommercialPostgresPool, postgresStore } from '@/lib/commercial/store/postgresStore';
import { startLocalCluster, type LocalCluster } from '@/test/localdb/localPostgres';
import { assertGuardedLocalTarget } from '@/test/localdb/localTargetGuard';

async function requireRunOwnedDisposable(cluster: LocalCluster, client?: Client): Promise<void> {
  assertDestructiveTestHost(cluster.socketDirectory);
  assertDestructiveTestHost(cluster.descriptor.host);
  expect(cluster.descriptor.host.startsWith('/')).toBe(true);
  const session = client ?? (await cluster.connect());
  try {
    await assertGuardedLocalTarget(session, cluster.descriptor);
  } finally {
    if (!client) await session.end();
  }
}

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
    expect(() => assertDisposablePostgresHost('127.0.0.1')).not.toThrow();
    expect(() => assertDestructiveTestHost('127.0.0.1')).toThrow(/loopback/);
    expect(() => assertDestructiveTestHost('localhost')).toThrow(/loopback/);
  });

  test('a second process reads the local database and no JSON file is written', async () => {
    cluster = await startLocalCluster();
    await requireRunOwnedDisposable(cluster);
    const client = await cluster.connect();
    try {
      await requireRunOwnedDisposable(cluster, client);
      const root = path.join(process.cwd(), 'scripts/sql/commercial');
      await client.query(fs.readFileSync(path.join(root, '001_draft_commercial_management.sql'), 'utf8'));
      const tooEarly = await client.query('SELECT to_regclass($1) AS name', ['public.commercial_renewal_facts']);
      expect(tooEarly.rows[0].name).toBeNull();
      await client.query(fs.readFileSync(path.join(root, '003_draft_operational_facts.sql'), 'utf8'));
      await client.query("SELECT set_config('commercial.expected_project_ref', 'disposable_local', false)");
      await client.query(fs.readFileSync(path.join(root, '006_business_integration.sql'), 'utf8'));
      await client.query(fs.readFileSync(path.join(root, '008_business_completion.sql'), 'utf8'));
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

    const probe = await cluster.connect();
    try {
      await requireRunOwnedDisposable(cluster, probe);
      await probe.query(
        `INSERT INTO public.commercial_audit (id, at, actor, action, detail)
         VALUES ('audit-stored-probe', '2026-01-15T00:00:00Z', 'stored-writer', 'record_fact', 'kept')`,
      );
      await probe.query(
        `INSERT INTO public.commercial_renewal_facts (id, offer_key, term_started_at, renewed, source)
         VALUES ('renewal-stored-probe', 'stored-offer', '2026-01-15T00:00:00Z', TRUE, 'stored_renewal_fact')`,
      );
      await probe.query(
        `INSERT INTO public.commercial_partners (id, display_name, kind, partnership, onboarding, auth_user_id)
         VALUES ('partner-stored', 'Stored Partner', 'organization', 'non_commission', 'active', NULL)`,
      );
      await probe.query(
        `INSERT INTO public.commercial_agreements (
           id, partner_id, title, version, status, effective_from, effective_to, body, created_at
         ) VALUES (
           'agr-stored', 'partner-stored', 'Stored terms', 1, 'draft', NULL, NULL, 'stored terms that must remain',
           '2026-01-15T00:00:00Z'
         )`,
      );
      await probe.query(
        `INSERT INTO public.commercial_subscription_counts (id, status, count, source)
         VALUES ('snapshot-1', 'active', 2, 'synthetic_stripe_offer_instances')`,
      );
    } finally {
      await probe.end();
    }

    const preserved = await getCommercialState();
    expect(preserved.offers.some((offer) => offer.id === 'offer-nutrition-os')).toBe(false);
    expect(preserved.audit.map((event) => event.id)).toEqual(['audit-stored-probe']);
    expect(preserved.renewals.map((renewal) => renewal.id)).toEqual(['renewal-stored-probe']);
    const fixture = createFixtureState();
    fixture.persistence = 'local_postgres';
    await expect(postgresStore.save(fixture)).rejects.toThrow(/will not overwrite stored facts or audit history/);
    const afterRefusal = await cluster.connect();
    try {
      const stillThere = await afterRefusal.query<{ id: string; body: string; sub_id: string }>(
        `SELECT audit.id, agreements.body, counts.id AS sub_id
         FROM public.commercial_audit AS audit
         JOIN public.commercial_agreements AS agreements ON agreements.id = 'agr-stored'
         JOIN public.commercial_subscription_counts AS counts ON counts.id = 'snapshot-1'
         WHERE audit.id = 'audit-stored-probe'`,
      );
      expect(stillThere.rows).toEqual([
        { id: 'audit-stored-probe', body: 'stored terms that must remain', sub_id: 'snapshot-1' },
      ]);
    } finally {
      await afterRefusal.end();
    }

    const kept = await applyCommercialAction(
      { type: 'create_offer', name: 'Preserve facts', category: 'Nutrition OS' },
      '2026-12-06T21:00:30.000Z',
      { id: 'preserve', role: 'admin' },
    );
    expect(kept.ok).toBe(true);
    const afterWrite = await getCommercialState();
    expect(afterWrite.offers.map((offer) => offer.name)).toEqual(['Preserve facts']);
    expect(afterWrite.audit.some((event) => event.id === 'audit-stored-probe')).toBe(true);
    expect(afterWrite.renewals.some((renewal) => renewal.id === 'renewal-stored-probe')).toBe(true);
    expect(afterWrite.audit.some((event) => event.id === 'audit-seed')).toBe(false);
    expect(afterWrite.agreements.find((agreement) => agreement.id === 'agr-stored')?.body).toBe(
      'stored terms that must remain',
    );
    expect(afterWrite.subscriptions.map((row) => row.id)).toEqual(['snapshot-1']);

    const clearer = await cluster.connect();
    try {
      await requireRunOwnedDisposable(cluster, clearer);
      const truncatable = COMMERCIAL_TABLES.filter((table) => table !== 'commercial_audit');
      await clearer.query(`TRUNCATE ${truncatable.map((table) => `public.${table}`).join(', ')}`);
      await expect(clearer.query('DELETE FROM public.commercial_audit')).rejects.toThrow(/append-only/);
    } finally {
      await clearer.end();
    }

    const saved = await applyCommercialAction(
      { type: 'create_offer', name: 'Local database check', category: 'Media & Sponsorships' },
      '2026-12-06T21:00:00.000Z',
      { id: 'admin', role: 'admin' },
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
        { type: 'create_offer', name: 'Parallel A', category: 'Nutrition OS' },
        '2026-12-06T21:01:00.000Z',
        { id: 'parallel-a', role: 'admin' },
      ),
      applyCommercialAction(
        { type: 'create_offer', name: 'Parallel B', category: 'Nutrition OS' },
        '2026-12-06T21:01:01.000Z',
        { id: 'parallel-b', role: 'admin' },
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
      await requireRunOwnedDisposable(cluster, reader);
      await reader.query(
        `INSERT INTO public.commercial_price_versions (
           id, offer_id, version, name, interval, billing_shape, package_keys, term_months, amount_cents, trial_days,
           currency, classification, includes_baseline, baseline_during_trial, stripe_price_id, activation_authorized, created_at
         )
         SELECT 'price-constraint-probe', id, 1, 'Annual', 'annual', 'recurring', '{}', 12, 7999, 14,
                'usd', 'standard', TRUE, FALSE, NULL, FALSE, NOW()
         FROM public.commercial_offers
         WHERE name = 'Local database check'`,
      );
      await expect(
        reader.query(`UPDATE public.commercial_price_versions SET stripe_price_id = 'price_live' WHERE id = 'price-constraint-probe'`),
      ).rejects.toThrow(/commercial_prices_not_activated/);
      await requireRunOwnedDisposable(cluster, reader);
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
