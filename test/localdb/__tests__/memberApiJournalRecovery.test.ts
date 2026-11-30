/**
 * Real journal schema plus the unapplied Member API migrations.
 * A crash is the side effect landing before the receipt.
 */
import path from 'path';
import type { Client } from 'pg';

import { logDraftJournalId } from '@/lib/logDraft/logDraftIds';
import { persistedFoodMatches, type MemberJournalRow } from '@/lib/memberApi/v1/foodLogService';
import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

jest.setTimeout(180_000);

const ROOT = process.cwd();
const SQL = [
  path.join(ROOT, 'test/localdb/baselineSchema.sql'),
  path.join(ROOT, 'supabase/migrations/20261129235900_member_api_v1_confirmation_idempotency.sql'),
  path.join(ROOT, 'supabase/migrations/20261130013000_member_api_v1_claim_and_rate.sql'),
  path.join(ROOT, 'supabase/migrations/20261130021000_member_api_v1_grants.sql'),
];

const PERSON = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AUTH = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PREVIEW = '11111111-1111-4111-8111-111111111111';
const DRAFT = '22222222-2222-4222-8222-222222222222';
const FOOD = '33333333-3333-4333-8333-333333333333';

const EXPECTED = {
  foodId: FOOD,
  consumed: {
    calories: 300,
    protein_g: 15,
    carbs_g: 0,
    fat_g: 7.5,
    fiber_g: 0,
    quantity_g: 150,
  },
};

function payload(calories: number) {
  return {
    name: 'Roasted chicken',
    quantity: 1.5,
    unit: 'g',
    foodObjectId: FOOD,
    calories,
    macros: { protein: 10, carbs: 0, fat: 5, fiber: 0 },
    log_draft_entry_id: DRAFT,
  };
}

async function claim(client: Client, now: string, key = 'journal-key') {
  const result = await client.query(
    `select public.member_api_v1_claim_commit($1,$2,$3,$4,$5,$6,$7,$8) as claim`,
    [PERSON, 'web', 'commit_food_log', key, 'digest', PREVIEW, now, 30],
  );
  return result.rows[0].claim as { kind: string; claim_token?: string };
}

describe('member API journal recovery on the canonical schema', () => {
  let cluster: LocalCluster;

  beforeAll(async () => {
    cluster = await startLocalCluster({
      onReady: async (client) => {
        for (const file of SQL) await applySqlFile(client, file);
        await client.query(
          `insert into auth.users (id, email) values ($1, 'member@example.test')`,
          [AUTH],
        );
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

  it('finishes one journal row after a crash and ignores the stale claim', async () => {
    const setup = await cluster.connect();
    await setup.query(
      `insert into public.member_api_v1_previews
        (id, person_id, connection_id, action, payload_digest, payload, status, expires_at, confirmed_at)
       values ($1,$2,'web','commit_food_log','digest','{}'::jsonb,'confirmed',$3,$4)`,
      [PREVIEW, PERSON, '2026-06-02T16:00:00Z', '2026-06-02T15:00:00Z'],
    );
    const first = await claim(setup, '2026-06-02T15:01:00Z');
    expect(first.kind).toBe('execute');
    const journalId = logDraftJournalId(PREVIEW, DRAFT);
    await setup.query(
      `insert into public.journal_entries
        (id, person_id, entry_type, occurred_at, payload, quantity_g)
       values ($1,$2,'intake',$3,$4::jsonb,150)`,
      [journalId, PERSON, '2026-06-02T03:30:00Z', JSON.stringify(payload(200))],
    );
    await setup.end();

    const recovery = await cluster.connect();
    const again = await claim(recovery, '2026-06-02T15:01:31Z');
    expect(again.kind).toBe('recover');
    const stored = await recovery.query(
      `select id, occurred_at, updated_at, quantity_g, payload
       from public.journal_entries where person_id = $1`,
      [PERSON],
    );
    expect(stored.rowCount).toBe(1);
    const row = stored.rows[0];
    const journal: MemberJournalRow = {
      id: row.id,
      type: 'intake',
      occurredAt: new Date(row.occurred_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      quantityG: Number(row.quantity_g),
      payload: row.payload,
    };
    expect(persistedFoodMatches(EXPECTED, journal)).toBe(true);
    const finished = await recovery.query(
      `select public.member_api_v1_complete_commit($1,$2,$3,$4,$5,$6::jsonb) as ok`,
      [PERSON, 'web', 'commit_food_log', 'journal-key', again.claim_token, JSON.stringify({ status: 'committed' })],
    );
    expect(finished.rows[0].ok).toBe(true);
    const stale = await recovery.query(
      `select public.member_api_v1_complete_commit($1,$2,$3,$4,$5,$6::jsonb) as ok`,
      [PERSON, 'web', 'commit_food_log', 'journal-key', first.claim_token, JSON.stringify({ status: 'forged' })],
    );
    expect(stale.rows[0].ok).toBe(false);
    const receipt = await recovery.query(
      `select receipt->>'status' as status from public.member_api_v1_idempotency
       where idempotency_key = 'journal-key'`,
    );
    expect(receipt.rows[0].status).toBe('committed');
    const count = await recovery.query(`select count(*)::int as n from public.journal_entries`);
    expect(count.rows[0].n).toBe(1);
    await recovery.end();
  });

  it('does not accept a partial nutrition row as the committed snapshot', async () => {
    const client = await cluster.connect();
    const badPreview = '44444444-4444-4444-8444-444444444444';
    const badDraft = '55555555-5555-4555-8555-555555555555';
    await client.query(
      `insert into public.member_api_v1_previews
        (id, person_id, connection_id, action, payload_digest, payload, status, expires_at, confirmed_at)
       values ($1,$2,'web','commit_food_log','digest','{}'::jsonb,'confirmed',$3,$4)`,
      [badPreview, PERSON, '2026-06-02T16:00:00Z', '2026-06-02T15:00:00Z'],
    );
    const claimed = await client.query(
      `select public.member_api_v1_claim_commit($1,$2,$3,$4,$5,$6,$7,$8) as claim`,
      [PERSON, 'web', 'commit_food_log', 'bad-nutrition', 'digest', badPreview, '2026-06-02T15:02:00Z', 30],
    );
    expect(claimed.rows[0].claim.kind).toBe('execute');
    const journalId = logDraftJournalId(badPreview, badDraft);
    await client.query(
      `insert into public.journal_entries
        (id, person_id, entry_type, occurred_at, payload, quantity_g)
       values ($1,$2,'intake',$3,$4::jsonb,150)`,
      [journalId, PERSON, '2026-06-02T03:30:00Z', JSON.stringify(payload(1))],
    );
    const stored = await client.query(`select payload, quantity_g, id, occurred_at, updated_at from public.journal_entries where id = $1`, [journalId]);
    const row = stored.rows[0];
    expect(persistedFoodMatches(EXPECTED, {
      id: row.id,
      type: 'intake',
      occurredAt: new Date(row.occurred_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      quantityG: Number(row.quantity_g),
      payload: row.payload,
    })).toBe(false);
    const open = await client.query(
      `select status, receipt from public.member_api_v1_idempotency where idempotency_key = 'bad-nutrition'`,
    );
    expect(open.rows[0].status).toBe('claimed');
    expect(open.rows[0].receipt).toBeNull();
    await client.end();
  });

  it('does not resurrect a deleted entry when undo crashes before the receipt', async () => {
    const client = await cluster.connect();
    const undoPreview = '66666666-6666-4666-8666-666666666666';
    const entryId = '77777777-7777-4777-8777-777777777777';
    await client.query(
      `insert into public.journal_entries (id, person_id, entry_type, occurred_at, payload)
       values ($1,$2,'intake',$3,'{"name":"Roasted chicken"}'::jsonb)`,
      [entryId, PERSON, '2026-06-02T03:30:00Z'],
    );
    await client.query(
      `insert into public.member_api_v1_previews
        (id, person_id, connection_id, action, payload_digest, payload, status, expires_at, confirmed_at)
       values ($1,$2,'web','undo_food_log','digest','{}'::jsonb,'confirmed',$3,$4)`,
      [undoPreview, PERSON, '2026-06-02T16:00:00Z', '2026-06-02T15:00:00Z'],
    );
    const claimed = await client.query(
      `select public.member_api_v1_claim_commit($1,$2,$3,$4,$5,$6,$7,$8) as claim`,
      [PERSON, 'web', 'undo_food_log', 'undo-key', 'digest', undoPreview, '2026-06-02T15:03:00Z', 30],
    );
    expect(claimed.rows[0].claim.kind).toBe('execute');
    await client.query(`delete from public.journal_entries where id = $1`, [entryId]);
    const recovered = await client.query(
      `select public.member_api_v1_claim_commit($1,$2,$3,$4,$5,$6,$7,$8) as claim`,
      [PERSON, 'web', 'undo_food_log', 'undo-key', 'digest', undoPreview, '2026-06-02T15:03:31Z', 30],
    );
    expect(recovered.rows[0].claim.kind).toBe('recover');
    const gone = await client.query(`select count(*)::int as n from public.journal_entries where id = $1`, [entryId]);
    expect(gone.rows[0].n).toBe(0);
    const finished = await client.query(
      `select public.member_api_v1_complete_commit($1,$2,$3,$4,$5,$6::jsonb) as ok`,
      [PERSON, 'web', 'undo_food_log', 'undo-key', recovered.rows[0].claim.claim_token, JSON.stringify({ status: 'removed' })],
    );
    expect(finished.rows[0].ok).toBe(true);
    const stale = await client.query(
      `select public.member_api_v1_complete_commit($1,$2,$3,$4,$5,$6::jsonb) as ok`,
      [PERSON, 'web', 'undo_food_log', 'undo-key', claimed.rows[0].claim.claim_token, JSON.stringify({ status: 'resurrected' })],
    );
    expect(stale.rows[0].ok).toBe(false);
    const stillGone = await client.query(`select count(*)::int as n from public.journal_entries where id = $1`, [entryId]);
    expect(stillGone.rows[0].n).toBe(0);
    await client.end();
  });

  it('lets only the service role purge expired rows', async () => {
    const client = await cluster.connect();
    await client.query(
      `insert into public.member_api_v1_previews
        (id, person_id, connection_id, action, payload_digest, payload, status, expires_at)
       values ('88888888-8888-4888-8888-888888888888',$1,'web','commit_food_log','digest','{}'::jsonb,'pending',$2)`,
      [PERSON, '2026-06-01T00:00:00Z'],
    );
    await client.query(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'member_api_probe') then
          create role member_api_probe nologin;
        end if;
      end $$;
    `);
    await client.query(`grant usage on schema public to member_api_probe`);
    await expect(client.query(`
      set role member_api_probe;
      select public.member_api_v1_purge_expired('2026-06-02T00:00:00Z');
    `)).rejects.toThrow(/permission denied/i);
    await client.query(`reset role`);
    await client.query(`set role service_role`);
    const purged = await client.query(
      `select public.member_api_v1_purge_expired('2026-06-02T00:00:00Z') as purged`,
    );
    await client.query(`reset role`);
    expect(purged.rows[0].purged.previews).toBeGreaterThanOrEqual(1);
    const left = await client.query(
      `select count(*)::int as n from public.member_api_v1_previews where id = '88888888-8888-4888-8888-888888888888'`,
    );
    expect(left.rows[0].n).toBe(0);
    const claimedLeft = await client.query(
      `select count(*)::int as n from public.member_api_v1_idempotency where status = 'claimed'`,
    );
    expect(claimedLeft.rows[0].n).toBeGreaterThanOrEqual(1);
    await client.end();
  });
});
