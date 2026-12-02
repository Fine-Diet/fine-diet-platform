/**
 * Rehearses the production Member API migration order on a disposable local
 * cluster shaped like production: program, feature, and journal entitlement
 * keys, and no journal-only entitlement check. Nothing here is applied to a
 * hosted database.
 */
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  EXCLUDED_QA_PRIVILEGE_REPAIR,
  PRODUCTION_MEMBER_API_MIGRATIONS,
} from '@/lib/memberApi/v1/productionMigrationSequence';

import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

jest.setTimeout(180_000);

const QA_PRIVILEGE_SHA256 = '17996bfc89d470632af9eebb4c7ccb7dad040815f3880e99bbf20d2eea8e6eed';
const PERSON = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const OAUTH_FUNCTIONS = [
  'public.member_oauth_upsert(text, text, jsonb, text, text, text, text, timestamptz)',
  'public.member_oauth_consume(text, text)',
  'public.member_oauth_revoke_grant(text)',
  'public.member_oauth_find(text, text)',
];

describe('production oauth privileges on a production-shaped database', () => {
  let cluster: LocalCluster;

  beforeAll(async () => {
    cluster = await startLocalCluster({
      onReady: async (client) => {
        await client.query(`
          create table public.food_objects (id uuid primary key);
          create table public.food_search_events (id int primary key);
          create table public.plans (id int primary key);
          create table public.plan_days (id int primary key);
          create table public.plan_slots (id int primary key);
          create table public.planned_meals (id int primary key);
          create table public.planned_substitutions (id int primary key);
          create table public.planned_eat_out_events (id int primary key);
          create table public.generated_grocery_lists (id int primary key);
          create table public.grocery_items (id int primary key);
          create table public.imported_menus (id int primary key);
          create table public.reusable_plan_day_templates (id int primary key);
          create table public.reusable_plan_week_patterns (id int primary key);
          create table public.grocery_ingredient_resolutions (id int primary key);
          create table public.pantry_on_hand_items (id int primary key);
          create table public.ai_runs (id int primary key);
          create table public.program_plan_guidance (id int primary key);
          create table public.person_entitlements (
            id uuid primary key,
            person_id uuid not null,
            entitlement_key text not null,
            constraint person_entitlements_entitlement_key_check
              check (
                entitlement_key = 'journal'
                or entitlement_key like 'program:%'
                or entitlement_key like 'feature:%'
              )
          );
          insert into public.person_entitlements (id, person_id, entitlement_key) values
            ('11111111-1111-4111-8111-111111111111', '${PERSON}', 'journal'),
            ('22222222-2222-4222-8222-222222222222', '${PERSON}', 'program:baseline'),
            ('33333333-3333-4333-8333-333333333333', '${PERSON}', 'feature:grocery-price-search');
          create role anon nologin noinherit;
          create role authenticated nologin noinherit;
          create role service_role nologin noinherit bypassrls;
          grant anon, authenticated, service_role to current_user;
        `);
        expect(PRODUCTION_MEMBER_API_MIGRATIONS).not.toContain(EXCLUDED_QA_PRIVILEGE_REPAIR);
        for (const relative of PRODUCTION_MEMBER_API_MIGRATIONS.slice(0, 8)) {
          await applySqlFile(client, path.join(process.cwd(), relative));
        }
        await client.query(`
          grant all on table public.member_oauth_records to public, anon, authenticated;
          grant execute on function public.member_oauth_upsert(text, text, jsonb, text, text, text, text, timestamptz) to public, anon, authenticated;
          grant execute on function public.member_oauth_consume(text, text) to public, anon, authenticated;
          grant execute on function public.member_oauth_revoke_grant(text) to public, anon, authenticated;
          grant execute on function public.member_oauth_find(text, text) to public, anon, authenticated;
        `);
      },
    });
  });

  afterAll(async () => {
    if (cluster) await cluster.destroy();
  });

  it('rejects the QA repair, then grants service_role without narrowing entitlement keys', async () => {
    const qaPath = path.join(process.cwd(), EXCLUDED_QA_PRIVILEGE_REPAIR);
    const qaBytes = fs.readFileSync(qaPath);
    expect(crypto.createHash('sha256').update(qaBytes).digest('hex')).toBe(QA_PRIVILEGE_SHA256);

    const probe = await cluster.connect();
    try {
      await expect(applySqlFile(probe, qaPath)).rejects.toThrow(/entitlement key check is not journal-only/);
    } finally {
      await probe.query('rollback').catch(() => undefined);
      await probe.end().catch(() => undefined);
    }

    const before = await cluster.connect();
    const keys = await before.query(
      `select entitlement_key from public.person_entitlements order by entitlement_key`,
    );
    const definition = await before.query(
      `select pg_get_constraintdef(oid) as definition
         from pg_constraint
        where conname = 'person_entitlements_entitlement_key_check'`,
    );
    expect(keys.rows.map((row) => row.entitlement_key)).toEqual([
      'feature:grocery-price-search',
      'journal',
      'program:baseline',
    ]);
    expect(definition.rows[0].definition).not.toBe(`CHECK ((entitlement_key = 'journal'::text))`);
    await before.end();

    const apply = await cluster.connect();
    await applySqlFile(apply, path.join(process.cwd(), PRODUCTION_MEMBER_API_MIGRATIONS[8]));
    await apply.end();

    const check = await cluster.connect();
    const grants = await check.query(
      `select grantee, privilege_type
         from information_schema.role_table_grants
        where table_schema = 'public'
          and table_name = 'member_oauth_records'
          and grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role')
        order by grantee, privilege_type`,
    );
    expect(grants.rows).toEqual([
      { grantee: 'service_role', privilege_type: 'DELETE' },
      { grantee: 'service_role', privilege_type: 'INSERT' },
      { grantee: 'service_role', privilege_type: 'SELECT' },
      { grantee: 'service_role', privilege_type: 'UPDATE' },
    ]);
    for (const fn of OAUTH_FUNCTIONS) {
      expect(await check.query(`select has_function_privilege('service_role', $1, 'EXECUTE') as ok`, [fn])).toMatchObject({
        rows: [{ ok: true }],
      });
      expect(await check.query(`select has_function_privilege('anon', $1, 'EXECUTE') as ok`, [fn])).toMatchObject({
        rows: [{ ok: false }],
      });
      expect(await check.query(`select has_function_privilege('authenticated', $1, 'EXECUTE') as ok`, [fn])).toMatchObject({
        rows: [{ ok: false }],
      });
    }
    const kept = await check.query(
      `select entitlement_key from public.person_entitlements order by entitlement_key`,
    );
    expect(kept.rows.map((row) => row.entitlement_key)).toEqual([
      'feature:grocery-price-search',
      'journal',
      'program:baseline',
    ]);

    await check.query('set role service_role');
    await check.query(
      `select public.member_oauth_upsert('AccessToken', 'hash-prod', '{"grantId":"g1"}'::jsonb, 'g1', null, null, null, now() + interval '10 minutes')`,
    );
    const found = await check.query(`select count(*)::int as count from public.member_oauth_find('AccessToken', 'hash-prod')`);
    expect(found.rows[0].count).toBe(1);
    await check.query(`select public.member_oauth_consume('AccessToken', 'hash-prod')`);
    await check.query(`select public.member_oauth_revoke_grant('g1')`);
    await check.query(`
      insert into public.member_oauth_records (kind, hashed_id, payload)
      values ('AccessToken', 'hash-direct', '{"ok":true}'::jsonb)
    `);
    await check.query(`update public.member_oauth_records set payload = '{"ok":false}'::jsonb where hashed_id = 'hash-direct'`);
    await check.query(`delete from public.member_oauth_records where hashed_id = 'hash-direct'`);
    await check.query('reset role');

    await expect(check.query(`
      set role anon;
      insert into public.member_oauth_records (kind, hashed_id, payload)
      values ('AccessToken', 'hash-anon', '{"no":true}'::jsonb);
    `)).rejects.toThrow(/permission denied/);
    await check.query('rollback');
    await check.end();
  });
});
