import path from 'path';
import type { Client } from 'pg';
import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

jest.setTimeout(180_000);

const MIGRATIONS = [
  'supabase/migrations/20261128234500_server_owned_assessment_results_claim.sql',
  'supabase/migrations/20261129001000_server_owned_assessment_results_revalidation.sql',
  'supabase/migrations/20261129023000_assessment_pause_isolation_and_atomic_enqueue.sql',
  'supabase/migrations/20261129040000_assessment_dispatch_control_lock.sql',
].map((file) => path.join(process.cwd(), file));

const SUBMISSION = '20000000-0000-4000-8000-000000000040';
const OUTBOX = '20000000-0000-4000-8000-000000000041';
const HELD = '20000000-0000-4000-8000-000000000042';
const OWNER = '30000000-0000-4000-8000-000000000004';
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
  mode text NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'canary', 'live')),
  canary_started_at timestamptz,
  canary_expires_at timestamptz,
  CHECK (
    (mode IN ('off', 'live') AND canary_started_at IS NULL AND canary_expires_at IS NULL)
    OR (
      mode = 'canary' AND canary_started_at IS NOT NULL AND canary_expires_at IS NOT NULL
      AND canary_expires_at > canary_started_at
      AND canary_expires_at <= canary_started_at + interval '2 hours'
    )
  )
);
INSERT INTO public.fd_email_dispatch_control (singleton, mode) VALUES (true, 'off');
CREATE TABLE public.assessment_submissions (id uuid PRIMARY KEY, email text);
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
  ('20000000-0000-4000-8000-000000000043', 'person@example.com');
`;

const PRODUCTION_ACL = `
ALTER TABLE public.fd_email_dispatch_control ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fd_email_dispatch_control FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.fd_email_dispatch_control TO service_role;
DROP POLICY IF EXISTS fd_email_dispatch_control_read ON public.fd_email_dispatch_control;
CREATE POLICY fd_email_dispatch_control_read ON public.fd_email_dispatch_control
  FOR SELECT TO service_role USING (true);
ALTER TABLE public.webhook_outbox ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_role_manage_webhook_outbox ON public.webhook_outbox;
CREATE POLICY service_role_manage_webhook_outbox ON public.webhook_outbox
  FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.webhook_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.webhook_outbox TO service_role;
ALTER TABLE public.assessment_submissions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_role_read_assessment_submissions ON public.assessment_submissions;
CREATE POLICY service_role_read_assessment_submissions ON public.assessment_submissions
  FOR SELECT TO service_role USING (true);
GRANT SELECT ON public.assessment_submissions TO service_role;
ALTER TABLE public.people ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_preferences ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_role_read_people ON public.people;
DROP POLICY IF EXISTS service_role_read_email_preferences ON public.email_preferences;
CREATE POLICY service_role_read_people ON public.people FOR SELECT TO service_role USING (true);
CREATE POLICY service_role_read_email_preferences ON public.email_preferences FOR SELECT TO service_role USING (true);
GRANT SELECT ON public.people, public.email_preferences TO service_role;
`;

let cluster: LocalCluster;
let db: Client;

beforeAll(async () => {
  cluster = await startLocalCluster();
  db = await cluster.connect();
  await db.query(FIXTURE);
  for (const file of MIGRATIONS) await applySqlFile(db, file);
  await db.query(PRODUCTION_ACL);
  await db.query(`UPDATE public.fd_email_dispatch_control
    SET mode = 'live', assessment_results_after = '2026-11-28T12:00:00Z', assessment_results_paused = false`);
  await db.query(
    `INSERT INTO public.webhook_outbox (id, submission_id, target, webhook_url, payload, status, created_at)
     VALUES ($1, $2, 'resend_assessment_results', $3, '{"email":"person@example.com"}'::jsonb, 'pending', '2026-11-28T18:00:00Z'),
            ($4, '20000000-0000-4000-8000-000000000043', 'resend_assessment_results', $3, '{"email":"person@example.com"}'::jsonb, 'pending', '2026-11-28T18:00:00Z')`,
    [OUTBOX, SUBMISSION, WEBHOOK, HELD],
  );
});

afterAll(async () => {
  await db?.query('RESET ROLE').catch(() => undefined);
  await db?.end().catch(() => undefined);
  await cluster?.destroy().catch(() => undefined);
});

describe('service_role dispatch control lock', () => {
  it('claims, starts, and finishes as service_role without a control update grant', async () => {
    const privileges = await db.query(`
      SELECT has_table_privilege('service_role', 'public.fd_email_dispatch_control', 'SELECT') AS can_select,
             has_table_privilege('service_role', 'public.fd_email_dispatch_control', 'UPDATE') AS can_update,
             has_function_privilege('service_role', 'public.lock_fd_email_dispatch_control()', 'execute') AS can_lock,
             has_function_privilege('anon', 'public.lock_fd_email_dispatch_control()', 'execute') AS anon_lock
    `);
    expect(privileges.rows[0]).toMatchObject({ can_select: true, can_update: false, can_lock: true, anon_lock: false });

    await db.query('SET ROLE service_role');
    try {
      await expect(db.query(`UPDATE public.fd_email_dispatch_control SET mode = 'off'`)).rejects.toThrow(/permission denied/);
      await expect(db.query(`UPDATE public.fd_email_dispatch_control SET assessment_results_paused = true`)).rejects.toThrow(/permission denied/);
      await expect(db.query(`SELECT mode FROM public.fd_email_dispatch_control FOR UPDATE`)).rejects.toThrow(/permission denied/);
      await expect(db.query(`SELECT public.pause_server_owned_assessment_results(false)`)).rejects.toThrow(/permission denied/);

      const claimed = await db.query(`SELECT id FROM public.claim_server_owned_assessment_results($1, 1, 30)`, [OWNER]);
      expect(claimed.rows.map((row) => row.id)).toContain(OUTBOX);
      expect((await db.query(`SELECT public.start_server_owned_assessment_dispatch($1, $2)`, [OUTBOX, OWNER])).rows[0].start_server_owned_assessment_dispatch).toBe(true);
      expect((await db.query(
        `SELECT public.finish_server_owned_assessment_dispatch($1, $2, 'provider_accepted', NULL, 're_msg_role')`,
        [OUTBOX, OWNER],
      )).rows[0].finish_server_owned_assessment_dispatch).toBe(true);
    } finally {
      await db.query('RESET ROLE');
    }

    const stored = await db.query(`SELECT status, provider_message_id, mode, assessment_results_paused
      FROM public.webhook_outbox, public.fd_email_dispatch_control WHERE webhook_outbox.id = $1`, [OUTBOX]);
    expect(stored.rows[0]).toMatchObject({
      status: 'sent', provider_message_id: 're_msg_role', mode: 'live', assessment_results_paused: false,
    });
  });

  it('holds the control lock across a service_role start until the owner pause commits', async () => {
    const worker = await cluster.connect();
    const operator = await cluster.connect();
    try {
      await worker.query('SET ROLE service_role');
      await worker.query('BEGIN');
      const claimed = await worker.query(`SELECT id FROM public.claim_exact_server_owned_assessment_result($1, $2, 'person@example.com', 30)`, [OWNER, '20000000-0000-4000-8000-000000000043']);
      expect(claimed.rows[0].id).toBe(HELD);
      expect((await worker.query(`SELECT public.start_server_owned_assessment_dispatch($1, $2)`, [HELD, OWNER])).rows[0].start_server_owned_assessment_dispatch).toBe(true);
      let paused = false;
      const waiting = operator.query(`SELECT public.pause_server_owned_assessment_results(false)`).then(() => { paused = true; });
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(paused).toBe(false);
      await worker.query('COMMIT');
      await waiting;
      const row = await db.query(`SELECT outbound_started_at IS NOT NULL AS started, provider_message_id FROM public.webhook_outbox WHERE id = $1`, [HELD]);
      const control = await db.query(`SELECT mode, assessment_results_paused FROM public.fd_email_dispatch_control`);
      expect(row.rows[0]).toMatchObject({ started: true, provider_message_id: null });
      expect(control.rows[0]).toMatchObject({ mode: 'live', assessment_results_paused: true });
    } finally {
      await worker.query('ROLLBACK').catch(() => undefined);
      await worker.query('RESET ROLE').catch(() => undefined);
      await worker.end();
      await operator.end();
    }
  });
});
