/**
 * Isolated PostgreSQL proof for Member API claim, recovery, and rate limits.
 * Applies only the unapplied member API migrations to a disposable cluster.
 */
import path from 'path';
import type { Client } from 'pg';

import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

jest.setTimeout(180_000);

const MIGRATIONS = [
  path.join(process.cwd(), 'supabase/migrations/20261129235900_member_api_v1_confirmation_idempotency.sql'),
  path.join(process.cwd(), 'supabase/migrations/20261130013000_member_api_v1_claim_and_rate.sql'),
  path.join(process.cwd(), 'supabase/migrations/20261130020000_member_personal_food_provenance.sql'),
  path.join(process.cwd(), 'supabase/migrations/20261130021000_member_api_v1_grants.sql'),
];

const PERSON = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PREVIEW = '11111111-1111-4111-8111-111111111111';

async function claim(client: Client, hash: string, key: string, now: string) {
  const result = await client.query(
    `select public.member_api_v1_claim_commit($1,$2,$3,$4,$5,$6,$7,$8) as claim`,
    [PERSON, 'web', 'commit_food_log', key, hash, PREVIEW, now, 30],
  );
  return result.rows[0].claim;
}

describe('member API durable claim on an isolated database', () => {
  let cluster: LocalCluster;

  beforeAll(async () => {
    cluster = await startLocalCluster({
      onReady: async (client) => {
        await applySqlFile(client, MIGRATIONS[0]);
        await applySqlFile(client, MIGRATIONS[1]);
        await client.query('create table public.food_objects (id uuid primary key)');
        await applySqlFile(client, MIGRATIONS[2]);
        await applySqlFile(client, MIGRATIONS[3]);
      },
    });
  });

  afterAll(async () => {
    if (cluster) await cluster.destroy();
  });

  it('serializes two connections and recovers a lost claim without a second execute', async () => {
    const setup = await cluster.connect();
    await setup.query(
      `insert into public.member_api_v1_previews
        (id, person_id, connection_id, action, payload_digest, payload, status, expires_at, confirmed_at)
       values ($1,$2,'web','commit_food_log','digest','{}'::jsonb,'confirmed',$3,$4)`,
      [PREVIEW, PERSON, '2026-06-02T16:00:00Z', '2026-06-02T15:00:00Z'],
    );
    await setup.end();

    const left = await cluster.connect();
    const right = await cluster.connect();
    const [first, second] = await Promise.all([
      claim(left, 'hash-a', 'retry-key-01', '2026-06-02T15:01:00Z'),
      claim(right, 'hash-a', 'retry-key-01', '2026-06-02T15:01:00Z'),
    ]);
    const kinds = [first.kind, second.kind].sort();
    expect(kinds).toEqual(['execute', 'in_progress']);
    const winner = first.kind === 'execute' ? first : second;
    const winnerClient = first.kind === 'execute' ? left : right;
    const completed = await winnerClient.query(
      `select public.member_api_v1_complete_commit($1,$2,$3,$4,$5,$6::jsonb) as ok`,
      [PERSON, 'web', 'commit_food_log', 'retry-key-01', winner.claim_token, JSON.stringify({
        status: 'committed',
        calories: 300,
        protein_g: 15,
      })],
    );
    expect(completed.rows[0].ok).toBe(true);
    const replay = await claim(left, 'hash-a', 'retry-key-01', '2026-06-02T15:01:05Z');
    expect(replay.kind).toBe('completed');
    expect(replay.receipt).toMatchObject({ calories: 300, protein_g: 15 });
    const changed = await claim(right, 'hash-b', 'retry-key-01', '2026-06-02T15:01:06Z');
    expect(changed.kind).toBe('conflict');

    await left.query(
      `update public.member_api_v1_idempotency
         set status = 'claimed', claimed_at = '2026-06-02T14:00:00Z', receipt = null
       where idempotency_key = 'retry-key-01'`,
    );
    await left.query(
      `update public.member_api_v1_previews set status = 'executing' where id = $1`,
      [PREVIEW],
    );
    const recovered = await claim(right, 'hash-a', 'retry-key-01', '2026-06-02T15:03:00Z');
    expect(recovered.kind).toBe('recover');
    await left.end();
    await right.end();
  });

  it('shares a write limit across two connections', async () => {
    const left = await cluster.connect();
    const right = await cluster.connect();
    const now = '2026-06-02T15:10:10Z';
    for (let i = 0; i < 10; i += 1) {
      const client = i % 2 === 0 ? left : right;
      const row = await client.query(
        `select public.member_api_v1_take_rate($1,'write',10,$2) as decision`,
        [PERSON, now],
      );
      expect(row.rows[0].decision.allowed).toBe(true);
    }
    const denied = await right.query(
      `select public.member_api_v1_take_rate($1,'write',10,$2) as decision`,
      [PERSON, now],
    );
    expect(denied.rows[0].decision.allowed).toBe(false);
    expect(denied.rows[0].decision.retry_after_seconds).toBeGreaterThan(0);
    await left.end();
    await right.end();
  });

  it('stores an A2 preview action and a personal-food provenance column', async () => {
    const client = await cluster.connect();
    await client.query(
      `insert into public.member_api_v1_previews
        (id, person_id, connection_id, action, payload_digest, payload, status, expires_at)
       values ($1,$2,'web','create_personal_food','digest','{}'::jsonb,'pending',$3)`,
      ['33333333-3333-4333-8333-333333333333', PERSON, '2026-06-02T16:00:00Z'],
    );
    await client.query(
      `insert into public.food_objects (id, member_nutrition_provenance)
       values ($1, $2::jsonb)`,
      ['44444444-4444-4444-8444-444444444444', JSON.stringify({
        origin: 'llm',
        evidence_class: 'estimated',
        verification: 'unverified',
        verified: false,
      })],
    );
    const stored = await client.query(
      `select member_nutrition_provenance->>'verification' as verification
       from public.food_objects where id = $1`,
      ['44444444-4444-4444-8444-444444444444'],
    );
    expect(stored.rows[0].verification).toBe('unverified');
    await client.end();
  });
});
