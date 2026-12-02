/**
 * Canonical food and meal tables plus the unapplied Member API migrations.
 * Baseline's partial food_objects is dropped first so the real create script runs.
 */
import path from 'path';
import type { Client } from 'pg';

import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

jest.setTimeout(180_000);

const ROOT = process.cwd();
const PERSON = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AUTH = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FOOD = '44444444-4444-4444-8444-444444444444';
const MEAL = '55555555-5555-4555-8555-555555555555';

async function claim(client: Client, action: string, preview: string, key: string, now: string) {
  const result = await client.query(
    `select public.member_api_v1_claim_commit($1,$2,$3,$4,$5,$6,$7,$8) as claim`,
    [PERSON, 'web', action, key, 'digest', preview, now, 30],
  );
  return result.rows[0].claim as { kind: string; claim_token?: string };
}

describe('member API food and meal recovery on the canonical schema', () => {
  let cluster: LocalCluster;

  beforeAll(async () => {
    cluster = await startLocalCluster({
      onReady: async (client) => {
        await applySqlFile(client, path.join(ROOT, 'test/localdb/baselineSchema.sql'));
        await client.query(`
          create or replace function auth.role()
          returns text
          language sql
          stable
          as $fn$
            select nullif(current_setting('request.jwt.claim.role', true), '');
          $fn$;
        `);
        await client.query('drop table if exists public.food_objects cascade');
        await applySqlFile(client, path.join(ROOT, 'scripts/createFoodObjectsTables.sql'));
        await client.query(`
          create or replace function public.update_journal_updated_at()
          returns trigger
          language plpgsql
          as $fn$
          begin
            new.updated_at = now();
            return new;
          end;
          $fn$;
        `);
        await applySqlFile(client, path.join(ROOT, 'scripts/sql/createMealDocuments.sql'));
        for (const file of [
          'supabase/migrations/20261129235900_member_api_v1_confirmation_idempotency.sql',
          'supabase/migrations/20261130013000_member_api_v1_claim_and_rate.sql',
          'supabase/migrations/20261130021000_member_api_v1_grants.sql',
          'supabase/migrations/20261130020000_member_personal_food_provenance.sql',
        ]) {
          await applySqlFile(client, path.join(ROOT, file));
        }
        await client.query(`insert into auth.users (id, email) values ($1, 'member@example.test')`, [AUTH]);
        await client.query(
          `insert into public.people (id, auth_user_id, full_name) values ($1, $2, 'Member')`,
          [PERSON, AUTH],
        );
      },
    });
  });

  afterAll(async () => {
    if (cluster) await cluster.destroy();
  });

  it('keeps one personal food when the receipt is interrupted', async () => {
    const preview = '11111111-1111-4111-8111-111111111111';
    const setup = await cluster.connect();
    await setup.query(
      `insert into public.member_api_v1_previews
        (id, person_id, connection_id, action, payload_digest, payload, status, expires_at, confirmed_at)
       values ($1,$2,'web','create_personal_food','digest','{}'::jsonb,'confirmed',$3,$4)`,
      [preview, PERSON, '2026-06-02T16:00:00Z', '2026-06-02T15:00:00Z'],
    );
    const first = await claim(setup, 'create_personal_food', preview, 'food-key', '2026-06-02T15:01:00Z');
    expect(first.kind).toBe('execute');
    await setup.query(
      `insert into public.food_objects
        (id, canonical_name, source_type, person_id, serving_size_g, calories, protein_g, member_nutrition_provenance)
       values ($1,'Oat bowl','user',$2,100,180,6,$3::jsonb)`,
      [FOOD, PERSON, JSON.stringify({ origin: 'member', evidence_class: 'manual', verification: 'unverified' })],
    );
    await setup.end();

    const recovery = await cluster.connect();
    const again = await claim(recovery, 'create_personal_food', preview, 'food-key', '2026-06-02T15:01:31Z');
    expect(again.kind).toBe('recover');
    const rows = await recovery.query(`select member_nutrition_provenance from public.food_objects where id = $1`, [FOOD]);
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].member_nutrition_provenance.verification).toBe('unverified');
    const finished = await recovery.query(
      `select public.member_api_v1_complete_commit($1,$2,$3,$4,$5,$6::jsonb) as ok`,
      [PERSON, 'web', 'create_personal_food', 'food-key', again.claim_token, JSON.stringify({ status: 'saved', food_id: FOOD })],
    );
    expect(finished.rows[0].ok).toBe(true);
    const stale = await recovery.query(
      `select public.member_api_v1_complete_commit($1,$2,$3,$4,$5,$6::jsonb) as ok`,
      [PERSON, 'web', 'create_personal_food', 'food-key', first.claim_token, JSON.stringify({ status: 'duplicate' })],
    );
    expect(stale.rows[0].ok).toBe(false);
    const count = await recovery.query(`select count(*)::int as n from public.food_objects where person_id = $1`, [PERSON]);
    expect(count.rows[0].n).toBe(1);
    await recovery.end();
  });

  it('keeps one saved meal when the receipt is interrupted', async () => {
    const preview = '22222222-2222-4222-8222-222222222222';
    const client = await cluster.connect();
    await client.query(
      `insert into public.member_api_v1_previews
        (id, person_id, connection_id, action, payload_digest, payload, status, expires_at, confirmed_at)
       values ($1,$2,'web','save_saved_meal','digest','{}'::jsonb,'confirmed',$3,$4)`,
      [preview, PERSON, '2026-06-02T16:00:00Z', '2026-06-02T15:00:00Z'],
    );
    const first = await claim(client, 'save_saved_meal', preview, 'meal-key', '2026-06-02T15:02:00Z');
    expect(first.kind).toBe('execute');
    await client.query(
      `insert into public.meal_documents (id, person_id, kind, title, document_json)
       values ($1,$2,'meal','Rice bowl',$3::jsonb)`,
      [MEAL, PERSON, JSON.stringify({ id: MEAL, title: 'Rice bowl', kind: 'meal' })],
    );
    const again = await claim(client, 'save_saved_meal', preview, 'meal-key', '2026-06-02T15:02:31Z');
    expect(again.kind).toBe('recover');
    const meals = await client.query(`select count(*)::int as n from public.meal_documents where person_id = $1`, [PERSON]);
    expect(meals.rows[0].n).toBe(1);
    const finished = await client.query(
      `select public.member_api_v1_complete_commit($1,$2,$3,$4,$5,$6::jsonb) as ok`,
      [PERSON, 'web', 'save_saved_meal', 'meal-key', again.claim_token, JSON.stringify({ status: 'saved', meal_id: MEAL })],
    );
    expect(finished.rows[0].ok).toBe(true);
    const stale = await client.query(
      `select public.member_api_v1_complete_commit($1,$2,$3,$4,$5,$6::jsonb) as ok`,
      [PERSON, 'web', 'save_saved_meal', 'meal-key', first.claim_token, JSON.stringify({ status: 'duplicate' })],
    );
    expect(stale.rows[0].ok).toBe(false);
    const stillOne = await client.query(`select count(*)::int as n from public.meal_documents where person_id = $1`, [PERSON]);
    expect(stillOne.rows[0].n).toBe(1);
    await client.end();
  });
});
