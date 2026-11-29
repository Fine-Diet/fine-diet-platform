import path from 'path';
import type { Client } from 'pg';
import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

jest.setTimeout(180_000);

const MIGRATION = path.join(process.cwd(), 'supabase/migrations/20261128234500_server_owned_assessment_results_claim.sql');
const SUBMISSION = '20000000-0000-4000-8000-000000000010';
const FRESH = '20000000-0000-4000-8000-000000000011';
const OLD = '20000000-0000-4000-8000-000000000012';
const LEGACY = '20000000-0000-4000-8000-000000000013';
const MISMATCH = '20000000-0000-4000-8000-000000000014';
const OWNER_A = '30000000-0000-4000-8000-000000000001';
const OWNER_B = '30000000-0000-4000-8000-000000000002';
const WEBHOOK = 'https://outbound.invalid/assessment-results-ready';

const FIXTURE = `
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN NOINHERIT;
GRANT anon, authenticated, service_role TO CURRENT_USER;
CREATE TABLE public.people (
  id uuid PRIMARY KEY, email text NOT NULL, metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE TABLE public.email_preferences (
  person_id uuid PRIMARY KEY REFERENCES public.people(id), unsubscribe_all_at timestamptz
);
CREATE TABLE public.fd_email_dispatch_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  mode text NOT NULL CHECK (mode IN ('off', 'canary', 'live'))
);
INSERT INTO public.fd_email_dispatch_control (singleton, mode) VALUES (true, 'off');
CREATE TABLE public.assessment_submissions (
  id uuid PRIMARY KEY, email text
);
CREATE TABLE public.webhook_outbox (
  id uuid PRIMARY KEY, submission_id uuid NOT NULL REFERENCES public.assessment_submissions(id),
  target text NOT NULL, webhook_url text NOT NULL, payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0,
  last_attempt_at timestamptz, error_message text, created_at timestamptz DEFAULT now(), sent_at timestamptz,
  claim_owner uuid, claim_expires_at timestamptz, claimed_at timestamptz,
  transport_outcome text NOT NULL DEFAULT 'not_attempted',
  outbound_started_at timestamptz, transport_accepted_at timestamptz, last_error_code text,
  CONSTRAINT check_webhook_outbox_status CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'reconcile_required')),
  CONSTRAINT webhook_outbox_transport_outcome_check CHECK (transport_outcome IN ('not_attempted', 'outbound_started', 'transport_accepted', 'reconcile_required'))
);
INSERT INTO public.assessment_submissions (id, email) VALUES
  ('${SUBMISSION}', 'person@example.com'),
  ('40000000-0000-4000-8000-000000000099', 'other@example.com');
`;

let cluster: LocalCluster;
let db: Client;

async function insertOutbox(id: string, target: string, createdAt: string, email = 'person@example.com', submission = SUBMISSION) {
  await db.query(
    `INSERT INTO public.webhook_outbox (id, submission_id, target, webhook_url, payload, status, created_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, 'pending', $6)`,
    [id, submission, target, target === 'resend_assessment_results' ? WEBHOOK : 'https://n8n.example.invalid/hook',
      JSON.stringify({ email, subject: 'Your Gut Check results are ready', text: 'Ready.' }), createdAt],
  );
}

beforeAll(async () => {
  cluster = await startLocalCluster();
  db = await cluster.connect();
  await db.query(FIXTURE);
  await applySqlFile(db, MIGRATION);
});

afterAll(async () => {
  await db?.end().catch(() => undefined);
  await cluster?.destroy().catch(() => undefined);
});

describe('server-owned assessment claim', () => {
  beforeEach(async () => {
    await db.query(`DELETE FROM public.webhook_outbox`);
    await db.query(`UPDATE public.fd_email_dispatch_control SET mode = 'off', assessment_results_after = NULL`);
    await db.query(`DELETE FROM public.email_preferences`);
    await db.query(`DELETE FROM public.people`);
  });

  it('claims nothing while control is off, missing, historical, legacy, or the wrong recipient', async () => {
    await insertOutbox(FRESH, 'resend_assessment_results', '2026-11-28T18:00:00Z');
    await insertOutbox(OLD, 'resend_assessment_results', '2026-11-01T00:00:00Z');
    await insertOutbox(LEGACY, 'n8n_email_capture', '2026-11-28T18:00:00Z');
    await insertOutbox(MISMATCH, 'resend_assessment_results', '2026-11-28T18:00:00Z', 'stranger@example.com', '40000000-0000-4000-8000-000000000099');
    expect((await db.query(`SELECT id FROM public.claim_server_owned_assessment_results($1, 10, 30)`, [OWNER_A])).rows).toHaveLength(0);

    await db.query(`UPDATE public.fd_email_dispatch_control SET mode = 'live', assessment_results_after = '2026-11-28T12:00:00Z'`);
    const claimed = await db.query(`SELECT id FROM public.claim_server_owned_assessment_results($1, 1, 30)`, [OWNER_A]);
    expect(claimed.rows.map((row) => row.id)).toEqual([FRESH]);
    const states = await db.query(`SELECT id, status, last_error_code FROM public.webhook_outbox ORDER BY id`);
    expect(states.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: OLD, status: 'pending', last_error_code: null }),
      expect.objectContaining({ id: LEGACY, status: 'pending', last_error_code: null }),
      expect.objectContaining({ id: MISMATCH, status: 'failed', last_error_code: 'submission_owner_mismatch' }),
    ]));
  });

  it('gives a concurrent claim nothing and does not re-lease an outbound-started row', async () => {
    await insertOutbox(FRESH, 'resend_assessment_results', '2026-11-28T18:00:00Z');
    await db.query(`UPDATE public.fd_email_dispatch_control SET mode = 'live', assessment_results_after = '2026-11-28T12:00:00Z'`);
    const first = await cluster.connect();
    const second = await cluster.connect();
    try {
      await first.query('BEGIN');
      await second.query('BEGIN');
      const claimed = await first.query(`SELECT id FROM public.claim_server_owned_assessment_results($1, 1, 30)`, [OWNER_A]);
      const concurrent = await second.query(`SELECT id FROM public.claim_server_owned_assessment_results($1, 1, 30)`, [OWNER_B]);
      expect(claimed.rows).toHaveLength(1);
      expect(concurrent.rows).toHaveLength(0);
      await first.query('COMMIT');
      await second.query('COMMIT');
    } finally {
      await first.end();
      await second.end();
    }

    expect(await db.query(`SELECT public.start_server_owned_assessment_dispatch($1, $2)`, [FRESH, OWNER_A])).toMatchObject({ rows: [{ start_server_owned_assessment_dispatch: true }] });
    await db.query(`UPDATE public.webhook_outbox SET claim_expires_at = now() - interval '1 minute' WHERE id = $1`, [FRESH]);
    expect((await db.query(`SELECT id FROM public.claim_server_owned_assessment_results($1, 1, 30)`, [OWNER_B])).rows).toHaveLength(0);
    expect((await db.query(`SELECT status, transport_outcome FROM public.webhook_outbox WHERE id = $1`, [FRESH])).rows[0]).toMatchObject({
      status: 'reconcile_required', transport_outcome: 'reconcile_required',
    });
  });

  it('stores one provider receipt idempotently and denies a suppressed recipient without a second lease', async () => {
    await insertOutbox(FRESH, 'resend_assessment_results', '2026-11-28T18:00:00Z');
    await db.query(`UPDATE public.fd_email_dispatch_control SET mode = 'live', assessment_results_after = '2026-11-28T12:00:00Z'`);
    await db.query(`SELECT id FROM public.claim_server_owned_assessment_results($1, 1, 30)`, [OWNER_A]);
    await db.query(`SELECT public.start_server_owned_assessment_dispatch($1, $2)`, [FRESH, OWNER_A]);
    const accepted = await db.query(
      `SELECT public.finish_server_owned_assessment_dispatch($1, $2, 'provider_accepted', NULL, 're_msg_1')`,
      [FRESH, OWNER_A],
    );
    const replay = await db.query(
      `SELECT public.finish_server_owned_assessment_dispatch($1, $2, 'provider_accepted', NULL, 're_msg_1')`,
      [FRESH, OWNER_B],
    );
    expect(accepted.rows[0].finish_server_owned_assessment_dispatch).toBe(true);
    expect(replay.rows[0].finish_server_owned_assessment_dispatch).toBe(true);
    expect((await db.query(`SELECT provider_message_id, status FROM public.webhook_outbox WHERE id = $1`, [FRESH])).rows[0]).toMatchObject({
      provider_message_id: 're_msg_1', status: 'sent',
    });

    await db.query(`INSERT INTO public.people (id, email, metadata) VALUES ($1, 'person@example.com', '{"emailSuppression":{"reason":"complained"}}'::jsonb)`, ['50000000-0000-4000-8000-000000000001']);
    expect((await db.query(`SELECT public.server_owned_assessment_recipient_suppressed('person@example.com')`)).rows[0].server_owned_assessment_recipient_suppressed).toBe(true);
    await db.query(`UPDATE public.people SET metadata = '{}'::jsonb WHERE id = $1`, ['50000000-0000-4000-8000-000000000001']);
    await db.query(`INSERT INTO public.email_preferences (person_id, unsubscribe_all_at) VALUES ($1, now())`, ['50000000-0000-4000-8000-000000000001']);
    expect((await db.query(`SELECT public.server_owned_assessment_recipient_suppressed('person@example.com')`)).rows[0].server_owned_assessment_recipient_suppressed).toBe(true);
  });
});
