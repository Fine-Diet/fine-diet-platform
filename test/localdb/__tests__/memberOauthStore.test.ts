/**
 * Isolated PostgreSQL proof for the Member OAuth hash store.
 * Applies only the unapplied OAuth migration to a disposable cluster.
 */
import path from 'path';

import { hashCredential, hashingAdapter, sealKeyFrom } from '@/lib/memberApi/oauth/adapter';
import { createSqlOauthStore } from '@/lib/memberApi/oauth/sqlStore';
import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

jest.setTimeout(180_000);

const MIGRATION = path.join(process.cwd(), 'supabase/migrations/20261130043000_member_oauth_authorization.sql');

describe('member oauth records stay hashed and closed to member roles', () => {
  let cluster: LocalCluster;

  beforeAll(async () => {
    cluster = await startLocalCluster({
      onReady: async (client) => {
        await applySqlFile(client, MIGRATION);
        await applySqlFile(client, path.join(process.cwd(), 'supabase/migrations/20261130051000_member_api_release_integrity.sql'));
      },
    });
  });

  afterAll(async () => {
    if (cluster) await cluster.destroy();
  });

  it('stores a hash, keeps RLS on without policies, and hides rows from a member role', async () => {
    const client = await cluster.connect();
    const raw = 'synthetic-access-token-value';
    const adapter = hashingAdapter(createSqlOauthStore(client), 'test-only-cookie-key');
    const records = new adapter('AccessToken');
    await records.upsert(raw, {
      jti: raw,
      kind: 'AccessToken',
      accountId: 'auth-user-synthetic-1',
      clientId: 'synthetic-public',
      grantId: 'grant-synthetic-1',
      scope: 'food.read',
      aud: 'https://member.example.test/api/mcp',
    }, 600);
    const found = await records.find(raw);
    expect(found?.jti).toBe(raw);
    expect(found?.accountId).toBe('auth-user-synthetic-1');

    const stored = await client.query('select hashed_id, payload::text as payload, sealed_id from public.member_oauth_records');
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0].hashed_id).toBe(hashCredential(raw));
    expect(String(stored.rows[0].payload)).not.toContain(raw);
    expect(stored.rows[0].sealed_id).toBeNull();
    expect(sealKeyFrom('test-only-cookie-key')).toHaveLength(32);

    const security = await client.query(
      `select c.relrowsecurity as rls,
              (select count(*)::int from pg_policies where tablename = 'member_oauth_records') as policies
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = 'member_oauth_records'`,
    );
    expect(security.rows[0]).toEqual({ rls: true, policies: 0 });

    await client.query('create role member_oauth_probe nologin');
    await client.query('grant usage on schema public to member_oauth_probe');
    await client.query('grant select on public.member_oauth_records to member_oauth_probe');
    await client.query('set role member_oauth_probe');
    const hidden = await client.query('select count(*)::int as count from public.member_oauth_records');
    expect(hidden.rows[0].count).toBe(0);
    await client.query('reset role');
    await client.end();
  });
});
