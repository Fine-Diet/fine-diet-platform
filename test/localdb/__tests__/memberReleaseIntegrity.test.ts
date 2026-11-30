/**
 * Isolated PostgreSQL proof for grocery acquisition and OAuth grant races.
 * Nothing here is applied to a hosted database.
 */
import path from 'path';

import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

jest.setTimeout(180_000);

const OAUTH = path.join(process.cwd(), 'supabase/migrations/20261130043000_member_oauth_authorization.sql');
const INTEGRITY = path.join(process.cwd(), 'supabase/migrations/20261130051000_member_api_release_integrity.sql');

const PERSON = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FOOD = '11111111-1111-4111-8111-111111111111';
const FIRST = '22222222-2222-4222-8222-222222222222';
const SECOND = '33333333-3333-4333-8333-333333333333';

describe('member release integrity on isolated postgres', () => {
  let cluster: LocalCluster;

  beforeAll(async () => {
    cluster = await startLocalCluster({
      onReady: async (client) => {
        await client.query(`
          create table public.grocery_items (
            id uuid primary key,
            person_id uuid not null,
            name text not null,
            quantity numeric,
            unit text,
            food_object_id uuid,
            status text not null default 'pending',
            created_at timestamptz not null default now(),
            updated_at timestamptz not null default now()
          );
          create table public.pantry_on_hand_items (
            id uuid primary key default gen_random_uuid(),
            person_id uuid not null,
            key text not null,
            food_object_id uuid not null,
            name text not null,
            quantity numeric,
            unit text,
            storage_source text not null default 'table_direct',
            legacy_metadata_backfilled_at timestamptz,
            created_at timestamptz not null default now(),
            updated_at timestamptz not null default now(),
            unique (person_id, key)
          );
          create table public.member_api_v1_grocery_transfers (
            person_id uuid not null,
            grocery_item_id uuid not null,
            pantry_key text not null,
            quantity_added numeric not null,
            unit text,
            created_at timestamptz not null default now(),
            primary key (person_id, grocery_item_id)
          );
        `);
        await applySqlFile(client, OAUTH);
        await applySqlFile(client, INTEGRITY);
      },
    });
  });

  afterAll(async () => {
    if (cluster) await cluster.destroy();
  });

  it('adds concurrent grocery acquisitions once each and keeps the pantry sum', async () => {
    const setup = await cluster.connect();
    await setup.query(
      `insert into public.grocery_items (id, person_id, name, quantity, unit, food_object_id)
       values ($1, $3, 'Oats', 2, 'cup', $4), ($2, $3, 'Oats', 3, 'cup', $4)`,
      [FIRST, SECOND, PERSON, FOOD],
    );
    await setup.end();
    const key = `${FOOD}::cup`;
    const call = async (itemId: string) => {
      const client = await cluster.connect();
      try {
        const result = await client.query(
          `select public.member_api_v1_acquire_grocery_into_pantry($1, $2, $3, 'cup', 'Oats') as row`,
          [PERSON, itemId, key],
        );
        return result.rows[0].row as { outcome: string; quantity: number };
      } finally {
        await client.end();
      }
    };
    const [left, right] = await Promise.all([call(FIRST), call(SECOND)]);
    expect([left.outcome, right.outcome].sort()).toEqual(['acquired', 'acquired']);
    const check = await cluster.connect();
    const pantry = await check.query(
      'select quantity::float as quantity from public.pantry_on_hand_items where person_id = $1 and key = $2',
      [PERSON, key],
    );
    const transfers = await check.query('select count(*)::int as count from public.member_api_v1_grocery_transfers');
    const again = await check.query(
      `select public.member_api_v1_acquire_grocery_into_pantry($1, $2, $3, 'cup', 'Oats') as row`,
      [PERSON, FIRST, key],
    );
    expect(pantry.rows[0].quantity).toBe(5);
    expect(transfers.rows[0].count).toBe(2);
    expect(again.rows[0].row.outcome).toBe('duplicate');
    expect(Number(again.rows[0].row.quantity)).toBe(5);

    await check.query("create role member_release_probe nologin");
    await check.query('grant usage on schema public to member_release_probe');
    await check.query('set role member_release_probe');
    await expect(check.query(
      `select public.member_api_v1_acquire_grocery_into_pantry($1, $2, $3, 'cup', 'Oats')`,
      [PERSON, SECOND, key],
    )).rejects.toThrow(/permission denied/);
    await check.query('reset role');
    await check.end();
  });

  it('lets one of two consume calls win and blocks a revoked grant from a later upsert', async () => {
    const client = await cluster.connect();
    await client.query(
      `select public.member_oauth_upsert('RefreshToken', 'hash-1', '{"grantId":"grant-1"}'::jsonb, 'grant-1', null, null, null, now() + interval '1 day')`,
    );
    await client.end();
    const consume = async () => {
      const connection = await cluster.connect();
      try {
        const result = await connection.query(`select public.member_oauth_consume('RefreshToken', 'hash-1') as ok`);
        return result.rows[0].ok === true;
      } finally {
        await connection.end();
      }
    };
    const [first, second] = await Promise.all([consume(), consume()]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    const after = await cluster.connect();
    await after.query(`select public.member_oauth_revoke_grant('grant-1')`);
    const hidden = await after.query(`select count(*)::int as count from public.member_oauth_find('RefreshToken', 'hash-1')`);
    const upsert = await after.query(
      `select public.member_oauth_upsert('AccessToken', 'hash-2', '{"grantId":"grant-1"}'::jsonb, 'grant-1', null, null, null, now() + interval '10 minutes') as ok`,
    );
    expect(hidden.rows[0].count).toBe(0);
    expect(upsert.rows[0].ok).toBe(false);
    await after.end();
  });
});
