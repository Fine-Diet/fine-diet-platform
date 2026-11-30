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
const REVIEW = path.join(process.cwd(), 'supabase/migrations/20261130052000_member_api_review_integrity.sql');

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
          create table public.generated_grocery_lists (
            id uuid primary key,
            plan_id uuid not null,
            person_id uuid not null,
            date_range_start date not null,
            date_range_end date not null
          );
          create table public.grocery_items (
            id uuid primary key,
            grocery_list_id uuid references public.generated_grocery_lists(id) on delete cascade,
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
        await applySqlFile(client, REVIEW);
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
    const call = async (itemId: string) => {
      const client = await cluster.connect();
      try {
        const result = await client.query(
          `select public.member_api_v1_acquire_grocery_into_pantry(
             $1, $2,
             (select quantity from public.grocery_items where id = $2),
             (select unit from public.grocery_items where id = $2),
             'Oats'
           ) as row`,
          [PERSON, itemId],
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
      [PERSON, `${FOOD}::cup`],
    );
    const transfers = await check.query('select count(*)::int as count from public.member_api_v1_grocery_transfers');
    const again = await check.query(
      `select public.member_api_v1_acquire_grocery_into_pantry($1, $2, 2, 'cup', 'Oats') as row`,
      [PERSON, FIRST],
    );
    expect(pantry.rows[0].quantity).toBe(5);
    expect(transfers.rows[0].count).toBe(2);
    expect(again.rows[0].row.outcome).toBe('duplicate');
    expect(Number(again.rows[0].row.quantity)).toBe(5);

    await check.query("create role member_release_probe nologin");
    await check.query('grant usage on schema public to member_release_probe');
    await check.query('set role member_release_probe');
    await expect(check.query(
      `select public.member_api_v1_acquire_grocery_into_pantry($1, $2, 3, 'cup', 'Oats')`,
      [PERSON, SECOND],
    )).rejects.toThrow(/permission denied/);
    await check.query('reset role');
    await check.end();
  });

  it('rejects a stale unit and does not add the same planned need after regeneration', async () => {
    const plan = '44444444-4444-4444-8444-444444444444';
    const listA = '55555555-5555-4555-8555-555555555555';
    const listB = '66666666-6666-4666-8666-666666666666';
    const original = '77777777-7777-4777-8777-777777777777';
    const replacement = '88888888-8888-4888-8888-888888888888';
    const edited = '99999999-9999-4999-8999-999999999999';
    const food = 'abcdabcd-abcd-4bcd-8bcd-abcdabcdabcd';
    const client = await cluster.connect();
    await client.query(
      `insert into public.generated_grocery_lists (id, plan_id, person_id, date_range_start, date_range_end)
       values ($1, $3, $4, '2026-06-01', '2026-06-07'), ($2, $3, $4, '2026-06-01', '2026-06-07')`,
      [listA, listB, plan, PERSON],
    );
    await client.query(
      `insert into public.grocery_items (id, grocery_list_id, person_id, name, quantity, unit, food_object_id)
       values ($1, $2, $3, 'Oats', 2, 'cup', $4), ($5, $2, $3, 'Oats', 2, 'cup', $4)`,
      [original, listA, PERSON, food, edited],
    );
    const acquired = await client.query(
      `select public.member_api_v1_acquire_grocery_into_pantry($1, $2, 2, 'cup', 'Oats') as row`,
      [PERSON, original],
    );
    expect(acquired.rows[0].row.outcome).toBe('acquired');
    expect(Number(acquired.rows[0].row.quantity_added)).toBe(2);

    await client.query(`update public.grocery_items set quantity = 3, unit = 'kg' where id = $1`, [edited]);
    const stale = await client.query(
      `select public.member_api_v1_acquire_grocery_into_pantry($1, $2, 2, 'cup', 'Oats') as row`,
      [PERSON, edited],
    );
    expect(stale.rows[0].row.outcome).toBe('stale');
    const consistent = await client.query(
      `select public.member_api_v1_acquire_grocery_into_pantry($1, $2, 3, 'kg', 'Oats') as row`,
      [PERSON, edited],
    );
    expect(consistent.rows[0].row).toMatchObject({ outcome: 'acquired', unit: 'kg' });
    expect(Number(consistent.rows[0].row.quantity_added)).toBe(3);

    await client.query('delete from public.grocery_items where id = $1', [original]);
    await client.query(
      `insert into public.grocery_items (id, grocery_list_id, person_id, name, quantity, unit, food_object_id, status)
       values ($1, $2, $3, 'Oats', 2, 'cup', $4, 'bought')`,
      [replacement, listB, PERSON, food],
    );
    const again = await client.query(
      `select public.member_api_v1_acquire_grocery_into_pantry($1, $2, 2, 'cup', 'Oats') as row`,
      [PERSON, replacement],
    );
    expect(again.rows[0].row.outcome).toBe('duplicate');
    expect(Number(again.rows[0].row.quantity_added)).toBe(0);
    expect(Number(again.rows[0].row.committed_quantity_added)).toBe(2);
    const pantry = await client.query(
      'select key, quantity::float as quantity from public.pantry_on_hand_items where person_id = $1 and food_object_id = $2 order by key',
      [PERSON, food],
    );
    expect(pantry.rows).toEqual([
      { key: `${food}::cup`, quantity: 2 },
      { key: `${food}::kg`, quantity: 3 },
    ]);
    const marker = await client.query(
      'select grocery_item_id from public.member_api_v1_grocery_transfers where person_id = $1 and pantry_key = $2',
      [PERSON, `${food}::cup`],
    );
    expect(marker.rows[0].grocery_item_id).toBe(replacement);
    await client.end();
  });

  it('waits for a direct pantry set before adding', async () => {
    const food = 'bcbcbcbc-bcbc-4cbc-8cbc-bcbcbcbcbcbc';
    const item = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
    const key = `${food}::cup`;
    const setup = await cluster.connect();
    await setup.query(
      `insert into public.grocery_items (id, person_id, name, quantity, unit, food_object_id)
       values ($1, $2, 'Rice', 2, 'cup', $3)`,
      [item, PERSON, food],
    );
    await setup.end();
    const holder = await cluster.connect();
    const setter = await cluster.connect();
    const reader = await cluster.connect();
    await holder.query('begin');
    await holder.query(
      `select pg_advisory_xact_lock(hashtextextended($1, 0))`,
      [`${PERSON}\u001f${key}`],
    );
    const setting = setter.query(
      `select public.member_api_v1_set_pantry_quantity($1, $2, $3, 'Rice', 10, 'cup')`,
      [PERSON, key, food],
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    const hidden = await reader.query(
      'select quantity from public.pantry_on_hand_items where person_id = $1 and key = $2',
      [PERSON, key],
    );
    expect(hidden.rows).toHaveLength(0);
    await holder.query('commit');
    await setting;
    const acquirer = await cluster.connect();
    const acquired = await acquirer.query(
      `select public.member_api_v1_acquire_grocery_into_pantry($1, $2, 2, 'cup', 'Rice') as row`,
      [PERSON, item],
    );
    expect(acquired.rows[0].row.outcome).toBe('acquired');
    expect(Number(acquired.rows[0].row.quantity)).toBe(12);
    await holder.end();
    await setter.end();
    await reader.end();
    await acquirer.end();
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
