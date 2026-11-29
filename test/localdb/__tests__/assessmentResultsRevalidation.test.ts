import path from 'path';
import type { Client } from 'pg';
import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

jest.setTimeout(180_000);

const BASE = path.join(process.cwd(), 'supabase/migrations/20261128234500_server_owned_assessment_results_claim.sql');
const CORRECTION = path.join(process.cwd(), 'supabase/migrations/20261129001000_server_owned_assessment_results_revalidation.sql');
const SUBMISSION = '20000000-0000-4000-8000-000000000010';
const FRESH = '20000000-0000-4000-8000-000000000011';
const OLD = '20000000-0000-4000-8000-000000000012';
const SENT = '20000000-0000-4000-8000-000000000015';
const OWNER_A = '30000000-0000-4000-8000-000000000001';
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
CREATE UNIQUE INDEX webhook_outbox_submission_target_unique ON public.webhook_outbox (submission_id, target);
INSERT INTO public.assessment_submissions (id, email) VALUES
  ('${SUBMISSION}', 'person@example.com'),
  ('20000000-0000-4000-8000-000000000020', 'person@example.com'),
  ('20000000-0000-4000-8000-000000000021', 'person@example.com');
GRANT SELECT, UPDATE ON public.webhook_outbox TO service_role;
GRANT SELECT ON public.fd_email_dispatch_control, public.assessment_submissions, public.people, public.email_preferences TO service_role;
`;

let cluster: LocalCluster;
let db: Client;

async function insertOutbox(id: string, createdAt: string, submission = SUBMISSION) {
  await db.query(
    `INSERT INTO public.webhook_outbox (id, submission_id, target, webhook_url, payload, status, created_at)
     VALUES ($1, $2, 'resend_assessment_results', $3, $4::jsonb, 'pending', $5)`,
    [id, submission, WEBHOOK, JSON.stringify({ email: 'person@example.com', subject: 'Your Gut Check results are ready', text: 'Ready.' }), createdAt],
  );
}

beforeAll(async () => {
  cluster = await startLocalCluster();
  db = await cluster.connect();
  await db.query(FIXTURE);
  await applySqlFile(db, BASE);
  await applySqlFile(db, CORRECTION);
});

afterAll(async () => {
  await db?.end().catch(() => undefined);
  await cluster?.destroy().catch(() => undefined);
});

describe('assessment results revalidation', () => {
  beforeEach(async () => {
    await db.query('DELETE FROM public.webhook_outbox');
    await db.query(`DELETE FROM public.email_preferences`);
    await db.query('DELETE FROM public.people');
    await db.query(`UPDATE public.assessment_submissions SET email = 'person@example.com'`);
    await db.query(`UPDATE public.fd_email_dispatch_control SET mode = 'live', assessment_results_after = '2026-11-28T12:00:00Z'`);
  });

  it('rejects unbounded claim inputs and anonymous execution', async () => {
    await expect(db.query(`SELECT public.claim_server_owned_assessment_results(NULL, 1, 30)`)).rejects.toThrow(/Invalid assessment results claim/);
    await expect(db.query(`SELECT public.claim_server_owned_assessment_results($1, 0, 30)`, [OWNER_A])).rejects.toThrow(/Invalid assessment results claim/);
    await expect(db.query(`SELECT public.claim_server_owned_assessment_results($1, 11, 30)`, [OWNER_A])).rejects.toThrow(/Invalid assessment results claim/);
    await expect(db.query(`SELECT public.claim_server_owned_assessment_results($1, 1, 121)`, [OWNER_A])).rejects.toThrow(/Invalid assessment results claim/);
    const privileges = await db.query(`
      SELECT has_function_privilege('anon', 'public.claim_server_owned_assessment_results(uuid, integer, integer)', 'execute') AS anon_claim,
             has_function_privilege('authenticated', 'public.start_server_owned_assessment_dispatch(uuid, uuid)', 'execute') AS auth_start,
             has_function_privilege('service_role', 'public.claim_server_owned_assessment_results(uuid, integer, integer)', 'execute') AS service_claim,
             has_function_privilege('anon', 'public.pause_server_owned_assessment_results(boolean)', 'execute') AS anon_pause
    `);
    expect(privileges.rows[0]).toMatchObject({ anon_claim: false, auth_start: false, service_claim: true, anon_pause: false });
    try {
      await db.query('SET ROLE anon');
      await expect(db.query(`SELECT public.claim_server_owned_assessment_results($1, 1, 30)`, [OWNER_A])).rejects.toThrow(/permission denied/);
    } finally {
      await db.query('RESET ROLE');
    }
  });

  it('releases a claimed row on pause, recipient change, or suppression before outbound start', async () => {
    await insertOutbox(FRESH, '2026-11-28T18:00:00Z');
    await db.query(`SELECT id FROM public.claim_server_owned_assessment_results($1, 1, 30)`, [OWNER_A]);
    await db.query(`UPDATE public.fd_email_dispatch_control SET mode = 'off'`);
    expect((await db.query(`SELECT public.start_server_owned_assessment_dispatch($1, $2)`, [FRESH, OWNER_A])).rows[0].start_server_owned_assessment_dispatch).toBe(false);
    expect((await db.query(`SELECT status, outbound_started_at FROM public.webhook_outbox WHERE id = $1`, [FRESH])).rows[0]).toMatchObject({ status: 'pending', outbound_started_at: null });

    await db.query(`UPDATE public.fd_email_dispatch_control SET mode = 'live'`);
    await db.query(`SELECT id FROM public.claim_server_owned_assessment_results($1, 1, 30)`, [OWNER_A]);
    await db.query(`UPDATE public.assessment_submissions SET email = 'changed@example.com'`);
    expect((await db.query(`SELECT public.start_server_owned_assessment_dispatch($1, $2)`, [FRESH, OWNER_A])).rows[0].start_server_owned_assessment_dispatch).toBe(false);
    expect((await db.query(`SELECT status, last_error_code, outbound_started_at FROM public.webhook_outbox WHERE id = $1`, [FRESH])).rows[0]).toMatchObject({
      status: 'failed', last_error_code: 'submission_owner_mismatch', outbound_started_at: null,
    });

    await db.query(`UPDATE public.assessment_submissions SET email = 'person@example.com'`);
    await db.query(`UPDATE public.webhook_outbox SET status = 'pending', last_error_code = NULL, claim_owner = NULL WHERE id = $1`, [FRESH]);
    await db.query(`INSERT INTO public.people (id, email, metadata) VALUES ($1, 'person@example.com', '{"emailSuppression":{"reason":"complained"}}'::jsonb)`, ['50000000-0000-4000-8000-000000000001']);
    await db.query(`SELECT id FROM public.claim_server_owned_assessment_results($1, 1, 30)`, [OWNER_A]);
    expect((await db.query(`SELECT public.start_server_owned_assessment_dispatch($1, $2)`, [FRESH, OWNER_A])).rows[0].start_server_owned_assessment_dispatch).toBe(false);
    expect((await db.query(`SELECT status, last_error_code FROM public.webhook_outbox WHERE id = $1`, [FRESH])).rows[0]).toMatchObject({ status: 'failed', last_error_code: 'suppressed_no_send' });
  });

  it('preserves a provider receipt and does not reactivate a historical row on rollback', async () => {
    await insertOutbox(FRESH, '2026-11-28T18:00:00Z');
    await insertOutbox(OLD, '2026-11-01T00:00:00Z', '20000000-0000-4000-8000-000000000020');
    await db.query(
      `INSERT INTO public.webhook_outbox (id, submission_id, target, webhook_url, payload, status, created_at, provider_message_id, sent_at, transport_outcome)
       VALUES ($1, $2, 'resend_assessment_results', $3, '{"email":"person@example.com"}'::jsonb, 'sent', '2026-11-28T18:05:00Z', 're_msg_kept', now(), 'transport_accepted')`,
      [SENT, '20000000-0000-4000-8000-000000000021', WEBHOOK],
    );
    await db.query(`SELECT public.pause_server_owned_assessment_results(true)`);
    const kept = await db.query(`SELECT id, status, provider_message_id FROM public.webhook_outbox WHERE provider_message_id = 're_msg_kept'`);
    expect(kept.rows).toEqual([expect.objectContaining({ status: 'sent', provider_message_id: 're_msg_kept' })]);
    await db.query(`UPDATE public.fd_email_dispatch_control SET mode = 'live', assessment_results_after = '2026-11-28T12:00:00Z'`);
    const claimed = await db.query(`SELECT id FROM public.claim_server_owned_assessment_results($1, 10, 30)`, [OWNER_A]);
    expect(claimed.rows.map((row) => row.id)).not.toContain(OLD);
    expect((await db.query(`SELECT status FROM public.webhook_outbox WHERE id = $1`, [OLD])).rows[0].status).toBe('pending');
    await expect(db.query(
      `INSERT INTO public.webhook_outbox (id, submission_id, target, webhook_url, payload)
       VALUES ('20000000-0000-4000-8000-000000000022', $1, 'resend_assessment_results', $2, '{"email":"other@example.com"}'::jsonb)`,
      ['20000000-0000-4000-8000-000000000021', WEBHOOK],
    )).rejects.toThrow(/duplicate key/);
  });
});
