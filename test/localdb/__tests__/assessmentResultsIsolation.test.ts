import path from 'path';
import type { Client } from 'pg';
import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

jest.setTimeout(180_000);

const MIGRATIONS = [
  'supabase/migrations/20261128234500_server_owned_assessment_results_claim.sql',
  'supabase/migrations/20261129001000_server_owned_assessment_results_revalidation.sql',
  'supabase/migrations/20261129023000_assessment_pause_isolation_and_atomic_enqueue.sql',
].map((file) => path.join(process.cwd(), file));

const SUBMISSION = '20000000-0000-4000-8000-000000000030';
const RACE = '20000000-0000-4000-8000-000000000031';
const SENT = '20000000-0000-4000-8000-000000000032';
const FRESH = '20000000-0000-4000-8000-000000000033';
const OWNER = '30000000-0000-4000-8000-000000000003';
const WEBHOOK = 'https://outbound.invalid/assessment-results-ready';

const FIXTURE = `
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN NOINHERIT;
GRANT anon, authenticated, service_role TO CURRENT_USER;
CREATE TABLE public.people (id uuid PRIMARY KEY, email text NOT NULL, metadata jsonb NOT NULL DEFAULT '{}'::jsonb);
CREATE TABLE public.email_preferences (person_id uuid PRIMARY KEY REFERENCES public.people(id), unsubscribe_all_at timestamptz);
CREATE TABLE public.fd_email_dispatch_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  mode text NOT NULL CHECK (mode IN ('off', 'canary', 'live'))
);
INSERT INTO public.fd_email_dispatch_control (singleton, mode) VALUES (true, 'live');
CREATE TABLE public.assessment_submissions (
  id uuid PRIMARY KEY, email text, session_id text, assessment_type text, assessment_version integer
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
CREATE UNIQUE INDEX webhook_outbox_submission_target_unique ON public.webhook_outbox (submission_id, target);
INSERT INTO public.assessment_submissions (id, email, session_id, assessment_type, assessment_version) VALUES
  ('${SUBMISSION}', 'person@example.com', 'session-1', 'gut-check', 1),
  ('${RACE}', NULL, 'session-race', 'gut-check', 1),
  ('${SENT}', 'kept@example.com', 'session-sent', 'gut-check', 1);
`;

let cluster: LocalCluster;
let db: Client;

function payload(email: string) {
  return JSON.stringify({
    channel: 'resend', kind: 'assessment_results_ready', submissionId: RACE,
    email, subject: 'Your Gut Check results are ready', text: 'Ready.',
  });
}

beforeAll(async () => {
  cluster = await startLocalCluster();
  db = await cluster.connect();
  await db.query(FIXTURE);
  for (const file of MIGRATIONS) await applySqlFile(db, file);
  await db.query(`UPDATE public.fd_email_dispatch_control SET mode = 'live', assessment_results_after = '2026-11-28T12:00:00Z', assessment_results_paused = false`);
});

afterAll(async () => {
  await db?.end().catch(() => undefined);
  await cluster?.destroy().catch(() => undefined);
});

describe('assessment pause isolation and atomic enqueue', () => {
  it('pauses assessment without changing shared dispatch mode or a provider receipt', async () => {
    await db.query(
      `INSERT INTO public.webhook_outbox (id, submission_id, target, webhook_url, payload, status, provider_message_id, sent_at, transport_outcome, created_at)
       VALUES ($1, $2, 'resend_assessment_results', $3, '{"email":"kept@example.com"}'::jsonb, 'sent', 're_msg_kept', now(), 'transport_accepted', '2026-11-28T18:00:00Z')`,
      [SENT, SENT, WEBHOOK],
    );
    await db.query(`SELECT public.pause_server_owned_assessment_results(true)`);
    const control = await db.query(`SELECT mode, assessment_results_paused, assessment_results_after FROM public.fd_email_dispatch_control`);
    expect(control.rows[0]).toMatchObject({ mode: 'live', assessment_results_paused: true, assessment_results_after: null });
    expect((await db.query(`SELECT provider_message_id, status FROM public.webhook_outbox WHERE id = $1`, [SENT])).rows[0]).toMatchObject({
      provider_message_id: 're_msg_kept', status: 'sent',
    });
  });

  it('lets pause wait until an in-flight outbound start commits', async () => {
    await db.query(`UPDATE public.fd_email_dispatch_control SET mode = 'live', assessment_results_paused = false, assessment_results_after = '2026-11-28T12:00:00Z'`);
    await db.query(
      `INSERT INTO public.webhook_outbox (id, submission_id, target, webhook_url, payload, status, created_at)
       VALUES ($1, $2, 'resend_assessment_results', $3, '{"email":"person@example.com"}'::jsonb, 'pending', '2026-11-28T18:00:00Z')`,
      [FRESH, SUBMISSION, WEBHOOK],
    );
    await db.query(`SELECT id FROM public.claim_server_owned_assessment_results($1, 1, 30)`, [OWNER]);
    const first = await cluster.connect();
    const second = await cluster.connect();
    try {
      await first.query('BEGIN');
      expect((await first.query(`SELECT public.start_server_owned_assessment_dispatch($1, $2)`, [FRESH, OWNER])).rows[0].start_server_owned_assessment_dispatch).toBe(true);
      let paused = false;
      const waiting = second.query(`SELECT public.pause_server_owned_assessment_results(false)`).then(() => { paused = true; });
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(paused).toBe(false);
      await first.query('COMMIT');
      await waiting;
      const row = await db.query(`SELECT outbound_started_at IS NOT NULL AS started, provider_message_id FROM public.webhook_outbox WHERE id = $1`, [FRESH]);
      const control = await db.query(`SELECT mode, assessment_results_paused FROM public.fd_email_dispatch_control`);
      expect(row.rows[0]).toMatchObject({ started: true, provider_message_id: null });
      expect(control.rows[0]).toMatchObject({ mode: 'live', assessment_results_paused: true });
    } finally {
      await first.query('ROLLBACK').catch(() => undefined);
      await first.end();
      await second.end();
    }
  });

  it('allows one of two concurrent conflicting recipients to queue', async () => {
    const first = await cluster.connect();
    const second = await cluster.connect();
    try {
      const enqueue = (client: Client, email: string) => client.query(
        `SELECT public.enqueue_server_owned_assessment_results($1, 'session-race', 'gut-check', 1, $2, $3::jsonb)`,
        [RACE, email, payload(email)],
      );
      const [left, right] = await Promise.all([
        enqueue(first, 'one@example.com'),
        enqueue(second, 'two@example.com'),
      ]);
      const outcomes = [left.rows[0].enqueue_server_owned_assessment_results, right.rows[0].enqueue_server_owned_assessment_results].sort();
      expect(outcomes).toEqual(['conflict', 'queued']);
      const stored = await db.query(`SELECT email FROM public.assessment_submissions WHERE id = $1`, [RACE]);
      const rows = await db.query(`SELECT payload->>'email' AS email, status, provider_message_id FROM public.webhook_outbox WHERE submission_id = $1`, [RACE]);
      expect(rows.rows).toHaveLength(1);
      expect(stored.rows[0].email).toBe(rows.rows[0].email);
      expect(rows.rows[0].provider_message_id).toBeNull();
      const again = await db.query(
        `SELECT public.enqueue_server_owned_assessment_results($1, 'session-race', 'gut-check', 1, $2, $3::jsonb)`,
        [RACE, stored.rows[0].email, payload(stored.rows[0].email)],
      );
      expect(again.rows[0].enqueue_server_owned_assessment_results).toBe('duplicate');
      expect((await db.query(`SELECT count(*)::int AS n FROM public.webhook_outbox WHERE submission_id = $1`, [RACE])).rows[0].n).toBe(1);
    } finally {
      await first.end();
      await second.end();
    }
  });
});
