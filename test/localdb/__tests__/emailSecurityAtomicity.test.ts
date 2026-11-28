/**
 * Disposable PostgreSQL proof for consent/suppression atomicity. This applies
 * the exact unapplied migration to an isolated local cluster only.
 */
import path from 'path';
import type { Client } from 'pg';
import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

jest.setTimeout(180_000);

const MIGRATION = path.join(process.cwd(), 'supabase/migrations/20261108070157_email_security_atomicity.sql');
const R3_MIGRATION = path.join(process.cwd(), 'supabase/migrations/20261109090000_email_security_r3_atomicity.sql');
const GATE3B_MIGRATION = path.join(process.cwd(), 'supabase/migrations/20261116190000_gate3b_marketing_delivery_ledger.sql');
const GATE3B_SEQUENCE_MIGRATION = path.join(process.cwd(), 'supabase/migrations/20261117100000_gate3b_doi_stage_scheduler_reconciliation.sql');
const GATE3B_RECEIPT_MIGRATION = path.join(process.cwd(), 'supabase/migrations/20261118004055_gate3b_signed_resend_attempt_binding.sql');
const GATE3B_RECEIPT_CANDIDATE_MIGRATION = path.join(process.cwd(), 'supabase/migrations/20261118013937_gate3b_signed_receipt_candidate_correction.sql');
const IDS = {
  stale: '10000000-0000-4000-8000-000000000001',
  confirmRace: '10000000-0000-4000-8000-000000000002',
  suppressionFirst: '10000000-0000-4000-8000-000000000003',
  replay: '10000000-0000-4000-8000-000000000004',
  unsubscribeRace: '10000000-0000-4000-8000-000000000005',
  beginRace: '10000000-0000-4000-8000-000000000006',
  notifyRollback: '10000000-0000-4000-8000-000000000007',
  confirmUnsubscribeFirst: '10000000-0000-4000-8000-000000000008',
  unsubscribeConfirmFirst: '10000000-0000-4000-8000-000000000009',
  rls: '10000000-0000-4000-8000-000000000010',
  roleRpc: '10000000-0000-4000-8000-000000000011',
  constraint: '10000000-0000-4000-8000-000000000012',
};

const FIXTURE_SQL = `
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
GRANT anon, authenticated, service_role TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

CREATE TABLE public.people (
  id uuid PRIMARY KEY,
  email text NOT NULL,
  status text NOT NULL DEFAULT 'marketing_only',
  email_marketing_opt_in boolean NOT NULL DEFAULT false,
  email_opt_in_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.people ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Service role can manage people" ON public.people FOR ALL USING (true) WITH CHECK (true);
CREATE TABLE public.email_preferences (
  person_id uuid PRIMARY KEY REFERENCES public.people(id),
  product_updates boolean NOT NULL DEFAULT false,
  nutrition_insights boolean NOT NULL DEFAULT false,
  program_offers boolean NOT NULL DEFAULT false,
  early_access boolean NOT NULL DEFAULT false,
  double_opt_in_confirmed_at timestamptz,
  unsubscribe_all_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.email_preferences ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Service role can manage email_preferences" ON public.email_preferences FOR ALL USING (true) WITH CHECK (true);
CREATE TABLE public.subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id uuid NOT NULL REFERENCES public.people(id),
  subscription_type text NOT NULL,
  program_slug text,
  is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Service role can manage subscriptions" ON public.subscriptions FOR ALL USING (true) WITH CHECK (true);
CREATE UNIQUE INDEX idx_subscriptions_unique ON public.subscriptions
  (person_id, subscription_type, COALESCE(program_slug, ''));
CREATE TABLE public.people_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id uuid NOT NULL REFERENCES public.people(id) ON DELETE CASCADE,
  event_type text NOT NULL CONSTRAINT people_events_event_type_check CHECK (event_type IN ('newsletter_signup','waitlist_join','status_change','profile_update','email_sent','sms_sent','unsubscribed','other')),
  source text, channel text, metadata jsonb NOT NULL DEFAULT '{}'::jsonb, created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT people_events_event_timestamp_guard CHECK (event_type <> 'other' OR created_at >= '2020-01-01T00:00:00Z'::timestamptz)
);
ALTER TABLE public.people_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Service role can manage people_events" ON public.people_events FOR ALL USING (true) WITH CHECK (true);
CREATE TABLE public.assessment_submissions (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.webhook_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id uuid NOT NULL REFERENCES public.assessment_submissions(id) ON DELETE CASCADE,
  target text NOT NULL, webhook_url text NOT NULL, payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending', attempts integer NOT NULL DEFAULT 0,
  CONSTRAINT check_webhook_outbox_status CHECK (status IN ('pending','sent','failed')),
  last_attempt_at timestamptz, error_message text, created_at timestamptz DEFAULT now(), sent_at timestamptz
);
CREATE UNIQUE INDEX webhook_outbox_submission_target_unique ON public.webhook_outbox (submission_id, target);
ALTER TABLE public.webhook_outbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY service_role_manage_webhook_outbox ON public.webhook_outbox FOR ALL TO service_role USING (true) WITH CHECK (true);
GRANT ALL ON public.webhook_outbox TO service_role;
INSERT INTO public.assessment_submissions (id) VALUES ('20000000-0000-4000-8000-000000000001');
INSERT INTO public.webhook_outbox (id, submission_id, target, webhook_url, payload, status, attempts)
VALUES ('20000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001',
        'n8n_email_capture', 'https://n8n.example.invalid/hook', '{}'::jsonb, 'sent', 1);
CREATE TABLE public.communication_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), person_id uuid NOT NULL REFERENCES public.people(id),
  campaign_key text, channel text NOT NULL CHECK (channel IN ('email','sms')), provider text NOT NULL,
  to_address text NOT NULL, subject text, body text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','scheduled','sending','sent','failed','skipped','cancelled')),
  scheduled_for timestamptz, attempts integer NOT NULL DEFAULT 0, metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.communication_outbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Service role can manage communication_outbox" ON public.communication_outbox FOR ALL TO service_role USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.people, public.email_preferences, public.subscriptions, public.people_events, public.communication_outbox TO service_role;
`;

let cluster: LocalCluster;
let db: Client;

async function insertPerson(id: string, metadata: Record<string, unknown> = {}): Promise<void> {
  await db.query('INSERT INTO public.people (id, email, metadata) VALUES ($1, $2, $3::jsonb)', [
    id, `${id}@local.invalid`, JSON.stringify(metadata),
  ]);
}

async function waitUntilLockWait(pid: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const result = await db.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1', [pid]);
    if (result.rows[0]?.wait_event_type === 'Lock') return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`PostgreSQL backend ${pid} did not enter a lock wait`);
}

beforeAll(async () => {
  cluster = await startLocalCluster();
  db = await cluster.connect();
  await db.query(FIXTURE_SQL);
  await applySqlFile(db, MIGRATION);
  await applySqlFile(db, R3_MIGRATION);
  await applySqlFile(db, GATE3B_MIGRATION);
  await applySqlFile(db, GATE3B_SEQUENCE_MIGRATION);
  const historicalPerson = '10000000-0000-4000-8000-000000000090';
  const historicalEvent = '10000000-0000-4000-8000-000000000091';
  await db.query(`INSERT INTO public.people(id,email) VALUES ($1,'historical@example.test')`, [historicalPerson]);
  await db.query(`INSERT INTO public.people_events(id,person_id,event_type,source,channel,metadata)
    VALUES ($1,$2,'email_consent_confirmed','fixture','test','{}'::jsonb)`, [historicalEvent, historicalPerson]);
  await db.query(`INSERT INTO public.marketing_sequences(person_id,source_event_id,sequence_version,starts_at)
    VALUES ($1,$2,'historical-v0',now() - interval '20 days')`, [historicalPerson, historicalEvent]);
  await applySqlFile(db, GATE3B_RECEIPT_MIGRATION);
  await applySqlFile(db, GATE3B_RECEIPT_CANDIDATE_MIGRATION);
});

afterAll(async () => {
  if (db) await db.end();
  if (cluster) await cluster.destroy();
});

describe('Gate 3b forward correction migration safety', () => {
  it('replays the correction over populated R1-shaped records without rewriting history', async () => {
    const r1Cluster = await startLocalCluster();
    const r1db = await r1Cluster.connect();
    try {
      await r1db.query(FIXTURE_SQL);
      await applySqlFile(r1db, MIGRATION);
      await applySqlFile(r1db, R3_MIGRATION);
      await applySqlFile(r1db, GATE3B_MIGRATION);
      await applySqlFile(r1db, GATE3B_SEQUENCE_MIGRATION);
      await applySqlFile(r1db, GATE3B_RECEIPT_MIGRATION);

      const personId = '81000000-0000-4000-8000-000000000001';
      const eventId = '81000000-0000-4000-8000-000000000002';
      const attemptId = '81000000-0000-4000-8000-000000000003';
      await r1db.query(`INSERT INTO public.people (id, email) VALUES ($1, 'r1-preserved@example.test')`, [personId]);
      await r1db.query(`INSERT INTO public.people_events (id, person_id, event_type, source, channel, metadata)
        VALUES ($1, $2, 'email_consent_confirmed', 'fixture', 'test', '{}'::jsonb)`, [eventId, personId]);
      await r1db.query(`INSERT INTO public.marketing_content_versions (stage, content_version, topic, content_sha256)
        VALUES ('e2', 'r1-preserved-v1', 'nutritionInsights', repeat('8',64))`);
      await r1db.query(`INSERT INTO public.marketing_content_payloads
        (stage, content_version, topic, subject, text_body, html_body, consent_promise, content_sha256)
        VALUES ('e2', 'r1-preserved-v1', 'nutritionInsights', 'R1 subject', 'R1 text', '<p>R1</p>', 'R1 consent', repeat('8',64))`);
      await r1db.query(`INSERT INTO public.marketing_sequences
        (person_id, source_event_id, sequence_version, starts_at, e2_content_version, e2_content_sha256)
        VALUES ($1, $2, 'r1-preserved-sequence', now() - interval '1 day', 'r1-preserved-v1', repeat('8',64))`, [personId, eventId]);
      const sequenceId = (await r1db.query(`SELECT id FROM public.marketing_sequences WHERE source_event_id = $1`, [eventId])).rows[0].id;
      const deliveryId = (await r1db.query(`INSERT INTO public.marketing_deliveries
        (sequence_id, person_id, stage, content_version, topic, due_at, status, attempt_count, provider_message_id)
        VALUES ($1, $2, 'e2', 'r1-preserved-v1', 'nutritionInsights', now() - interval '1 second',
          'provider_inflight', 1, 'r1-preserved-message') RETURNING id`, [sequenceId, personId])).rows[0].id;
      await r1db.query(`INSERT INTO public.marketing_delivery_attempts
        (id, delivery_id, attempt_no, idempotency_key, state, provider_message_id, attempt_tag)
        VALUES ($1, $2, 1, 'r1-preserved-key', 'provider_inflight', 'r1-preserved-message', ($1::uuid)::text)`, [attemptId, deliveryId]);
      await r1db.query(`INSERT INTO public.marketing_provider_events
        (provider, provider_event_id, delivery_id, event_type, occurred_at)
        VALUES ('resend', 'r1-preserved-failed-event', $1, 'failed', now())`, [deliveryId]);
      await r1db.query(`INSERT INTO public.marketing_provider_receipts
        (provider, provider_event_id, provider_message_id, attempt_id, event_type, sender, recipient, subject, signed_payload_sha256)
        VALUES ('resend', 'r1-preserved-receipt', 'r1-preserved-message', $1, 'email.failed',
          'sender@example.test', 'r1-preserved@example.test', 'R1 subject', repeat('9',64))`, [attemptId]);

      const before = (await r1db.query(`SELECT r.provider_event_id, r.provider_message_id, r.attempt_id,
          r.event_type, r.signed_payload_sha256, a.state, a.provider_message_id AS attempt_message_id,
          e.event_type AS downstream_event_type
        FROM public.marketing_provider_receipts r
        JOIN public.marketing_delivery_attempts a ON a.id = r.attempt_id
        JOIN public.marketing_provider_events e ON e.delivery_id = a.delivery_id
        WHERE r.provider_event_id = 'r1-preserved-receipt'`)).rows[0];
      await applySqlFile(r1db, GATE3B_RECEIPT_CANDIDATE_MIGRATION);
      const after = (await r1db.query(`SELECT r.provider_event_id, r.provider_message_id, r.attempt_id,
          r.event_type, r.signed_payload_sha256, a.state, a.provider_message_id AS attempt_message_id,
          e.event_type AS downstream_event_type
        FROM public.marketing_provider_receipts r
        JOIN public.marketing_delivery_attempts a ON a.id = r.attempt_id
        JOIN public.marketing_provider_events e ON e.delivery_id = a.delivery_id
        WHERE r.provider_event_id = 'r1-preserved-receipt'`)).rows[0];
      expect(after).toEqual(before);
      expect((await r1db.query(`SELECT count(*)::int AS count FROM public.marketing_provider_receipt_audit
        WHERE provider_event_id = 'r1-preserved-receipt'`)).rows[0].count).toBe(1);
      expect((await r1db.query(`SELECT count(*)::int AS count FROM public.marketing_provider_receipts
        WHERE provider_message_id = 'r1-preserved-message'`)).rows[0].count).toBe(1);
    } finally {
      await r1db.end();
      await r1Cluster.destroy();
    }
  });
});

describe('atomic email consent and suppression migration', () => {
  it('creates one version-bound sequence only inside a newly confirmed DOI transaction and leaves stages unscheduled', async () => {
    const personId = '10000000-0000-4000-8000-000000000013';
    const tokenHash = 'a'.repeat(64);
    const confirmedAt = new Date().toISOString();
    await db.query(
      `INSERT INTO public.people (id, email, status, metadata)
       VALUES ($1, $2, 'waitlist', $3::jsonb)`,
      [personId, `${personId}@local.invalid`, JSON.stringify({ emailConsentPendingTokenHash: tokenHash })],
    );
    const prefs = { nutritionInsights: true, earlyAccess: true, productUpdates: false, programOffers: false, consentVersion: 'signed-version-v1' };
    const confirmed = await db.query(
      `SELECT public.confirm_email_consent($1, $2, $3, $4::jsonb, $5::timestamptz, NULL, NULL) AS outcome`,
      [personId, `${personId}@local.invalid`, tokenHash, JSON.stringify(prefs), confirmedAt],
    );
    expect(confirmed.rows[0].outcome).toBe('confirmed');
    const sequences = await db.query(
      'SELECT person_id, source_event_id, sequence_version, starts_at, expires_at, consent_epoch, expiry_policy_version, expiry_duration FROM public.marketing_sequences WHERE person_id = $1',
      [personId],
    );
    expect(sequences.rows).toHaveLength(1);
    expect(sequences.rows[0]).toMatchObject({ person_id: personId, sequence_version: 'signed-version-v1', consent_epoch: 1, expiry_policy_version: 1 });
    expect(sequences.rows[0].expiry_duration.days).toBe(14);
    expect(new Date(sequences.rows[0].expires_at).getTime()).toBe(new Date(confirmedAt).getTime() + 14 * 24 * 60 * 60 * 1000);
    expect(new Date(sequences.rows[0].starts_at).toISOString()).toBe(confirmedAt);

    const replay = await db.query(
      `SELECT public.confirm_email_consent($1, $2, $3, $4::jsonb, $5::timestamptz, NULL, NULL) AS outcome`,
      [personId, `${personId}@local.invalid`, tokenHash, JSON.stringify(prefs), confirmedAt],
    );
    expect(replay.rows[0].outcome).toBe('already_confirmed');
    expect((await db.query('SELECT count(*)::integer AS count FROM public.marketing_sequences WHERE person_id = $1', [personId])).rows[0].count).toBe(1);
    expect((await db.query('SELECT count(*)::integer AS count FROM public.marketing_deliveries WHERE person_id = $1', [personId])).rows[0].count).toBe(0);
    expect((await db.query('SELECT count(*)::integer AS count FROM public.marketing_content_versions')).rows[0].count).toBe(0);
    expect((await db.query('SELECT count(*)::integer AS count FROM public.materialize_due_marketing_deliveries(now())')).rows[0].count).toBe(0);

    const invalidId = '10000000-0000-4000-8000-000000000014';
    await db.query(`INSERT INTO public.people (id, email, metadata) VALUES ($1, $2, $3::jsonb)`, [
      invalidId, `${invalidId}@local.invalid`, JSON.stringify({ emailConsentPendingTokenHash: 'b'.repeat(64) }),
    ]);
    const invalid = await db.query(
      `SELECT public.confirm_email_consent($1, $2, $3, $4::jsonb, now(), NULL, NULL) AS outcome`,
      [invalidId, `${invalidId}@local.invalid`, 'c'.repeat(64), JSON.stringify(prefs)],
    );
    expect(invalid.rows[0].outcome).toBe('invalid');
    expect((await db.query('SELECT count(*)::integer AS count FROM public.marketing_sequences WHERE person_id = $1', [invalidId])).rows[0].count).toBe(0);

    const suppressedId = '10000000-0000-4000-8000-000000000015';
    const suppressedHash = 'd'.repeat(64);
    await db.query(`INSERT INTO public.people (id, email, metadata) VALUES ($1, $2, $3::jsonb)`, [
      suppressedId, `${suppressedId}@local.invalid`, JSON.stringify({ emailConsentPendingTokenHash: suppressedHash, emailSuppression: { reason: 'test_fixture' } }),
    ]);
    const suppressed = await db.query(
      `SELECT public.confirm_email_consent($1, $2, $3, $4::jsonb, now(), NULL, NULL) AS outcome`,
      [suppressedId, `${suppressedId}@local.invalid`, suppressedHash, JSON.stringify(prefs)],
    );
    expect(suppressed.rows[0].outcome).toBe('suppressed');
    expect((await db.query('SELECT count(*)::integer AS count FROM public.marketing_sequences WHERE person_id = $1', [suppressedId])).rows[0].count).toBe(0);
  });

  it('keeps historical NULL expiry held and pins activated policy versions only to new sequences', async () => {
    const historical = await db.query(`SELECT expires_at, expiry_policy_version FROM public.marketing_sequences
      WHERE source_event_id = '10000000-0000-4000-8000-000000000091'`);
    expect(historical.rows[0]).toEqual({ expires_at: null, expiry_policy_version: null });
    const personId = '10000000-0000-4000-8000-000000000092';
    await db.query(`SELECT public.register_marketing_sequence_expiry_policy(2,interval '30 days','synthetic offline policy activation regression')`);
    await db.query(`SELECT public.activate_marketing_sequence_expiry_policy(2,'synthetic local test only')`);
    const createdAt = new Date().toISOString();
    await db.query(`INSERT INTO public.people(id,email) VALUES ($1,'policy-v2@example.test')`, [personId]);
    await db.query(`INSERT INTO public.people_events(id,person_id,event_type,source,channel,metadata,created_at)
      VALUES ('10000000-0000-4000-8000-000000000093',$1,'email_consent_confirmed','fixture','test','{}'::jsonb,$2)`, [personId, createdAt]);
    await db.query(`INSERT INTO public.marketing_sequences(person_id,source_event_id,sequence_version,starts_at)
      VALUES ($1,'10000000-0000-4000-8000-000000000093','v2-test',$2)`, [personId, createdAt]);
    const created = await db.query(`SELECT expiry_policy_version, expiry_duration, starts_at, expires_at
      FROM public.marketing_sequences WHERE person_id = $1`, [personId]);
    expect(created.rows[0].expiry_policy_version).toBe(2);
    expect(created.rows[0].expiry_duration.days).toBe(30);
    expect(new Date(created.rows[0].expires_at).getTime()).toBe(new Date(created.rows[0].starts_at).getTime() + 30 * 24 * 60 * 60 * 1000);
    expect((await db.query(`SELECT expires_at FROM public.marketing_sequences
      WHERE source_event_id = '10000000-0000-4000-8000-000000000091'`)).rows[0].expires_at).toBeNull();
    expect((await db.query(`SELECT count(*)::int AS count FROM public.materialize_due_marketing_deliveries(now())
      WHERE delivery_id IN (SELECT id FROM public.marketing_deliveries WHERE sequence_id =
        (SELECT id FROM public.marketing_sequences WHERE source_event_id = '10000000-0000-4000-8000-000000000091'))`)).rows[0].count).toBe(0);
    expect((await db.query(`SELECT count(*)::int AS count FROM public.marketing_sequence_expiry_policy_audit WHERE active_version = 2`)).rows[0].count).toBe(1);
    await expect(db.query(`UPDATE public.marketing_sequence_expiry_policies SET duration = interval '90 days' WHERE version = 2`)).rejects.toThrow();
    expect((await db.query(`SELECT
      has_table_privilege('service_role','public.marketing_provider_receipts','INSERT') AS receipt_insert,
      has_table_privilege('service_role','public.marketing_provider_receipt_audit','UPDATE') AS audit_update,
      has_table_privilege('service_role','public.marketing_sequence_expiry_policy_state','UPDATE') AS state_update,
      has_function_privilege('service_role','public.activate_marketing_sequence_expiry_policy(integer,text)','EXECUTE') AS activate_exec,
      has_function_privilege('service_role','public.register_marketing_sequence_expiry_policy(integer,interval,text)','EXECUTE') AS register_exec`)).rows[0])
      .toEqual({ receipt_insert: false, audit_update: false, state_update: false, activate_exec: false, register_exec: false });
  });

  it('preserves suppression against stale metadata and refuses new consent', async () => {
    await insertPerson(IDS.stale, { preferences: { preserve: true } });
    const oldMetadata = (await db.query('SELECT metadata FROM public.people WHERE id = $1', [IDS.stale])).rows[0].metadata;
    await db.query('SELECT public.apply_email_suppression($1, $2, now())', [IDS.stale, 'complained']);

    await db.query(
      'UPDATE public.people SET metadata = $2::jsonb, email_marketing_opt_in = true WHERE id = $1',
      [IDS.stale, JSON.stringify(oldMetadata)],
    );
    const person = (await db.query('SELECT metadata, email_marketing_opt_in FROM public.people WHERE id = $1', [IDS.stale])).rows[0];
    expect(person.metadata.emailSuppression.reason).toBe('complained');
    expect(person.email_marketing_opt_in).toBe(false);
    const pending = await db.query(
      'SELECT public.begin_email_consent($1, $2, $3, $4::jsonb) AS saved',
      [IDS.stale, `${IDS.stale}@local.invalid`, 'hash-stale', JSON.stringify({ tokenHash: 'hash-stale' })],
    );
    expect(pending.rows[0].saved).toBe(false);
    const suppressed = await db.query(
      'SELECT public.confirm_email_consent($1, $2, $3, $4::jsonb) AS outcome',
      [IDS.stale, `${IDS.stale}@local.invalid`, 'hash-stale', JSON.stringify({ programOffers: true })],
    );
    expect(suppressed.rows[0].outcome).toBe('suppressed');
  });

  it('serializes confirmation then suppression so the committed state is suppressed', async () => {
    await insertPerson(IDS.confirmRace, { emailConsentPendingTokenHash: 'race-hash' });
    const first = await cluster.connect();
    const second = await cluster.connect();
    try {
      await first.query('BEGIN');
      const confirmed = await first.query(
        'SELECT public.confirm_email_consent($1, $2, $3, $4::jsonb, now()) AS outcome',
        [IDS.confirmRace, `${IDS.confirmRace}@local.invalid`, 'race-hash', JSON.stringify({ programOffers: true })],
      );
      expect(confirmed.rows[0].outcome).toBe('confirmed');

      const pid = Number((await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      const suppression = second.query('SELECT public.apply_email_suppression($1, $2, now())', [IDS.confirmRace, 'bounced']);
      await waitUntilLockWait(pid);
      await first.query('COMMIT');
      await suppression;

      const final = (await db.query(`
        SELECT p.email_marketing_opt_in, p.metadata->'emailSuppression' AS suppression,
               ep.unsubscribe_all_at,
               COALESCE(bool_or(s.is_active) FILTER (WHERE s.subscription_type IN ('email_marketing','product_updates')), false) AS active_marketing
        FROM public.people p
        LEFT JOIN public.email_preferences ep ON ep.person_id = p.id
        LEFT JOIN public.subscriptions s ON s.person_id = p.id
        WHERE p.id = $1 GROUP BY p.id, ep.unsubscribe_all_at`, [IDS.confirmRace])).rows[0];
      expect(final.email_marketing_opt_in).toBe(false);
      expect(final.suppression.reason).toBe('bounced');
      expect(final.unsubscribe_all_at).not.toBeNull();
      expect(final.active_marketing).toBe(false);
    } finally {
      await first.end();
      await second.end();
    }
  });

  it('serializes suppression first and rejects a waiting confirmation', async () => {
    await insertPerson(IDS.suppressionFirst, { emailConsentPendingTokenHash: 'blocked-hash' });
    const first = await cluster.connect();
    const second = await cluster.connect();
    try {
      await first.query('BEGIN');
      await first.query('SELECT public.apply_email_suppression($1, $2, now())', [IDS.suppressionFirst, 'complained']);
      const pid = Number((await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      const confirmation = second.query(
        'SELECT public.confirm_email_consent($1, $2, $3, $4::jsonb, now()) AS outcome',
        [IDS.suppressionFirst, `${IDS.suppressionFirst}@local.invalid`, 'blocked-hash', JSON.stringify({ programOffers: true })],
      );
      await waitUntilLockWait(pid);
      await first.query('COMMIT');
      expect((await confirmation).rows[0].outcome).toBe('suppressed');
      expect((await db.query('SELECT count(*)::int AS count FROM public.subscriptions WHERE person_id = $1', [IDS.suppressionFirst])).rows[0].count).toBe(0);
    } finally {
      await first.end();
      await second.end();
    }
  });

  it('makes confirmation idempotent and rejects token replay without duplicate rows', async () => {
    await insertPerson(IDS.replay, { emailConsentPendingTokenHash: 'once-hash' });
    const args = [IDS.replay, `${IDS.replay}@local.invalid`, 'once-hash', JSON.stringify({ productUpdates: true, programOffers: true })];
    const first = await db.query('SELECT public.confirm_email_consent($1, $2, $3, $4::jsonb, now()) AS outcome', args);
    const replay = await db.query('SELECT public.confirm_email_consent($1, $2, $3, $4::jsonb, now()) AS outcome', args);
    expect(first.rows[0].outcome).toBe('confirmed');
    expect(replay.rows[0].outcome).toBe('already_confirmed');
    expect((await db.query('SELECT count(*)::int AS count FROM public.subscriptions WHERE person_id = $1', [IDS.replay])).rows[0].count).toBe(2);
  });

  it('makes unsubscribe win over an older pending request and rejects later replay', async () => {
    await insertPerson(IDS.unsubscribeRace);
    const pending = { tokenHash: 'old-hash', createdAt: new Date(Date.now() - 1000).toISOString() };
    expect((await db.query('SELECT public.begin_email_consent($1,$2,$3,$4::jsonb) AS saved', [
      IDS.unsubscribeRace, `${IDS.unsubscribeRace}@local.invalid`, 'old-hash', JSON.stringify(pending),
    ])).rows[0].saved).toBe(true);
    expect((await db.query('SELECT public.unsubscribe_person_email($1,$2,now()) AS saved', [
      IDS.unsubscribeRace, `${IDS.unsubscribeRace}@local.invalid`,
    ])).rows[0].saved).toBe(true);
    expect((await db.query('SELECT public.confirm_email_consent($1,$2,$3,$4::jsonb,now()) AS outcome', [
      IDS.unsubscribeRace, `${IDS.unsubscribeRace}@local.invalid`, 'old-hash', JSON.stringify({ programOffers: true }),
    ])).rows[0].outcome).toBe('invalid');
    const state = (await db.query('SELECT p.email_marketing_opt_in, p.status, ep.unsubscribe_all_at FROM public.people p JOIN public.email_preferences ep ON ep.person_id=p.id WHERE p.id=$1', [IDS.unsubscribeRace])).rows[0];
    expect(state).toMatchObject({ email_marketing_opt_in: false, status: 'unsubscribed' });
    expect(state.unsubscribe_all_at).not.toBeNull();
  });

  it('keeps unsubscribe as the final state when confirmation holds the person lock first', async () => {
    await insertPerson(IDS.confirmUnsubscribeFirst, { emailConsentPendingTokenHash: 'confirm-unsub-hash' });
    const first = await cluster.connect();
    const second = await cluster.connect();
    try {
      await first.query('BEGIN');
      const confirmation = await first.query(
        'SELECT public.confirm_email_consent($1,$2,$3,$4::jsonb,now()) AS outcome',
        [IDS.confirmUnsubscribeFirst, `${IDS.confirmUnsubscribeFirst}@local.invalid`, 'confirm-unsub-hash', JSON.stringify({ programOffers: true })],
      );
      expect(confirmation.rows[0].outcome).toBe('confirmed');
      const pid = Number((await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      const unsubscribe = second.query('SELECT public.unsubscribe_person_email($1,$2,now())', [
        IDS.confirmUnsubscribeFirst, `${IDS.confirmUnsubscribeFirst}@local.invalid`,
      ]);
      await waitUntilLockWait(pid);
      await first.query('COMMIT');
      await unsubscribe;
      const state = (await db.query(`SELECT p.email_marketing_opt_in, ep.unsubscribe_all_at,
        COALESCE(bool_or(s.is_active) FILTER (WHERE s.subscription_type IN ('email_marketing','product_updates')), false) AS active_marketing
        FROM public.people p JOIN public.email_preferences ep ON ep.person_id=p.id LEFT JOIN public.subscriptions s ON s.person_id=p.id
        WHERE p.id=$1 GROUP BY p.id, ep.unsubscribe_all_at`, [IDS.confirmUnsubscribeFirst])).rows[0];
      expect(state.email_marketing_opt_in).toBe(false);
      expect(state.unsubscribe_all_at).not.toBeNull();
      expect(state.active_marketing).toBe(false);
    } finally {
      await first.end();
      await second.end();
    }
  });

  it('rejects confirmation when unsubscribe holds the person lock first', async () => {
    await insertPerson(IDS.unsubscribeConfirmFirst, { emailConsentPendingTokenHash: 'unsub-confirm-hash' });
    const first = await cluster.connect();
    const second = await cluster.connect();
    try {
      await first.query('BEGIN');
      await first.query('SELECT public.unsubscribe_person_email($1,$2,now())', [
        IDS.unsubscribeConfirmFirst, `${IDS.unsubscribeConfirmFirst}@local.invalid`,
      ]);
      const pid = Number((await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      const confirmation = second.query(
        'SELECT public.confirm_email_consent($1,$2,$3,$4::jsonb,now()) AS outcome',
        [IDS.unsubscribeConfirmFirst, `${IDS.unsubscribeConfirmFirst}@local.invalid`, 'unsub-confirm-hash', JSON.stringify({ programOffers: true })],
      );
      await waitUntilLockWait(pid);
      await first.query('COMMIT');
      expect((await confirmation).rows[0].outcome).toBe('invalid');
      const state = (await db.query('SELECT email_marketing_opt_in, status FROM public.people WHERE id=$1', [IDS.unsubscribeConfirmFirst])).rows[0];
      expect(state).toEqual({ email_marketing_opt_in: false, status: 'unsubscribed' });
    } finally {
      await first.end();
      await second.end();
    }
  });

  it('serializes signup and unsubscribe so the lock winner cannot erase suppression', async () => {
    await insertPerson(IDS.beginRace);
    const first = await cluster.connect(); const second = await cluster.connect();
    try {
      await first.query('BEGIN');
      await first.query('SELECT public.begin_email_consent($1,$2,$3,$4::jsonb)', [
        IDS.beginRace, `${IDS.beginRace}@local.invalid`, 'race-before-unsub', JSON.stringify({ tokenHash: 'race-before-unsub', createdAt: new Date().toISOString() }),
      ]);
      const pid = Number((await second.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
      const unsubscribe = second.query('SELECT public.unsubscribe_person_email($1,$2,now())', [IDS.beginRace, `${IDS.beginRace}@local.invalid`]);
      await waitUntilLockWait(pid);
      await first.query('COMMIT'); await unsubscribe;
      const state = (await db.query('SELECT p.email_marketing_opt_in, ep.unsubscribe_all_at, p.metadata ?\'emailConsentPendingTokenHash\' AS pending FROM public.people p JOIN public.email_preferences ep ON ep.person_id=p.id WHERE p.id=$1', [IDS.beginRace])).rows[0];
      expect(state.email_marketing_opt_in).toBe(false);
      expect(state.unsubscribe_all_at).not.toBeNull();
      expect(state.pending).toBe(false);
    } finally { await first.end(); await second.end(); }
  });

  it('rolls back confirmation state and durable notification together on outbox failure', async () => {
    await insertPerson(IDS.notifyRollback, { emailConsentPendingTokenHash: 'rollback-hash' });
    await db.query(`CREATE FUNCTION public.reject_email_test_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected outbox failure'; END $$`);
    await db.query(`CREATE TRIGGER reject_email_test_outbox BEFORE INSERT ON public.webhook_outbox FOR EACH ROW EXECUTE FUNCTION public.reject_email_test_outbox()`);
    await expect(db.query('SELECT public.confirm_email_consent($1,$2,$3,$4::jsonb,now(),$5::jsonb,$6)', [
      IDS.notifyRollback, `${IDS.notifyRollback}@local.invalid`, 'rollback-hash',
      JSON.stringify({ programOffers: true }), JSON.stringify({ confirmed: true }), 'https://n8n.example.invalid/hook',
    ])).rejects.toThrow('injected outbox failure');
    await db.query('DROP TRIGGER reject_email_test_outbox ON public.webhook_outbox; DROP FUNCTION public.reject_email_test_outbox()');
    const state = (await db.query('SELECT email_marketing_opt_in, metadata->>\'emailConsentPendingTokenHash\' AS pending FROM public.people WHERE id=$1', [IDS.notifyRollback])).rows[0];
    expect(state).toEqual({ email_marketing_opt_in: false, pending: 'rollback-hash' });
    expect((await db.query('SELECT count(*)::int AS count FROM public.people_events WHERE person_id=$1', [IDS.notifyRollback])).rows[0].count).toBe(0);
  });

  it('restricts RPC execution to service_role', async () => {
    const result = await db.query(`
      SELECT has_function_privilege('anon', 'public.confirm_email_consent(uuid,text,text,jsonb,timestamptz,jsonb,text)', 'EXECUTE') AS anon,
             has_function_privilege('authenticated', 'public.confirm_email_consent(uuid,text,text,jsonb,timestamptz,jsonb,text)', 'EXECUTE') AS authenticated,
             has_function_privilege('service_role', 'public.confirm_email_consent(uuid,text,text,jsonb,timestamptz,jsonb,text)', 'EXECUTE') AS service_role,
             has_function_privilege('anon', 'public.unsubscribe_person_email(uuid,text,timestamptz)', 'EXECUTE') AS anon_unsub,
             has_function_privilege('service_role', 'public.unsubscribe_person_email(uuid,text,timestamptz)', 'EXECUTE') AS service_unsub`);
    expect(result.rows[0]).toEqual({ anon: false, authenticated: false, service_role: true, anon_unsub: false, service_unsub: true });
  });

  it('enforces outbox RLS with sentinel rows, realistic roles, and service-role RPC access', async () => {
    await insertPerson(IDS.rls);
    await insertPerson(IDS.roleRpc, { emailConsentPendingTokenHash: 'service-role-hash' });
    await db.query(`INSERT INTO public.webhook_outbox (submission_id, person_id, target, webhook_url, payload, status, attempts)
      VALUES (NULL, $1, 'rls_sentinel', 'https://n8n.example.invalid/hook', '{}'::jsonb, 'pending', 0)`, [IDS.rls]);
    await db.query('GRANT SELECT ON public.webhook_outbox TO anon, authenticated');
    await db.query('SET ROLE anon');
    const anonRows = await db.query('SELECT * FROM public.webhook_outbox');
    expect(anonRows.rowCount).toBe(0);
    await db.query('RESET ROLE');
    await db.query('SET ROLE authenticated');
    const authenticatedRows = await db.query('SELECT * FROM public.webhook_outbox');
    expect(authenticatedRows.rowCount).toBe(0);
    await db.query('RESET ROLE');
    await db.query('SET ROLE service_role');
    const serviceRows = await db.query('SELECT * FROM public.webhook_outbox');
    expect(serviceRows.rowCount).toBe(2);
    const rpc = await db.query('SELECT public.confirm_email_consent($1,$2,$3,$4::jsonb,now()) AS outcome', [
      IDS.roleRpc, `${IDS.roleRpc}@local.invalid`, 'service-role-hash', JSON.stringify({ programOffers: true }),
    ]);
    expect(rpc.rows[0].outcome).toBe('confirmed');
    await db.query('RESET ROLE');
    const privileges = await db.query(`SELECT has_table_privilege('anon','public.communication_outbox','SELECT') AS anon_comm,
      has_table_privilege('service_role','public.communication_outbox','UPDATE') AS service_comm,
      has_column_privilege('service_role','public.webhook_outbox','person_id','INSERT') AS service_person`);
    expect(privileges.rows[0]).toEqual({ anon_comm: false, service_comm: true, service_person: true });
    const preserved = await db.query(`SELECT count(*)::int AS count FROM pg_constraint
      WHERE conrelid='public.people_events'::regclass AND conname='people_events_event_timestamp_guard'`);
    expect(preserved.rows[0].count).toBe(1);
    await insertPerson(IDS.constraint);
    await expect(db.query(`INSERT INTO public.people_events (person_id,event_type,created_at)
      VALUES ($1,'other','2010-01-01T00:00:00Z')`, [IDS.constraint])).rejects.toThrow(/people_events_event_timestamp_guard/);
  });
});

describe('Gate 3b assessment and marketing delivery ledger migration', () => {
  async function enableSyntheticStage(stage: 'e1' | 'e2' | 'e3'): Promise<void> {
    await db.query(`UPDATE public.marketing_stage_registry SET due_after_seconds = 0, schedule_enabled = true WHERE stage = $1`, [stage]);
  }

  async function addSyntheticContentPayload(stage: 'e1' | 'e2' | 'e3', version: string, topic: string, digest: string): Promise<void> {
    await db.query(`INSERT INTO public.marketing_content_payloads
      (stage, content_version, topic, subject, text_body, html_body, consent_promise, content_sha256)
      VALUES ($1, $2, $3, 'synthetic test subject', 'synthetic test text', '<p>synthetic test</p>', 'synthetic test consent', $4)`,
    [stage, version, topic, digest]);
  }

  async function createAssessmentOutboxRow(): Promise<string> {
    const submissionId = (await db.query(`INSERT INTO public.assessment_submissions DEFAULT VALUES RETURNING id`)).rows[0].id;
    return (await db.query(`INSERT INTO public.webhook_outbox
      (submission_id, target, webhook_url, payload, status, attempts)
      VALUES ($1, 'n8n_email_capture', 'https://n8n.example.invalid/hook', '{}'::jsonb, 'pending', 0)
      RETURNING id`, [submissionId])).rows[0].id;
  }

  it('preserves existing assessment outbox row, FK, target uniqueness, and deny-by-default grants', async () => {
    const oldRow = await db.query(`
      SELECT o.status, o.submission_id, a.id AS submission_exists
      FROM public.webhook_outbox o
      JOIN public.assessment_submissions a ON a.id = o.submission_id
      WHERE o.id = '20000000-0000-4000-8000-000000000002'
    `);
    expect(oldRow.rows[0]).toEqual({
      status: 'sent',
      submission_id: '20000000-0000-4000-8000-000000000001',
      submission_exists: '20000000-0000-4000-8000-000000000001',
    });
    expect((await db.query(`SELECT pg_catalog.has_table_privilege('anon', 'public.marketing_deliveries', 'SELECT') AS allowed`)).rows[0].allowed).toBe(false);
    expect((await db.query(`SELECT pg_catalog.has_table_privilege('authenticated', 'public.marketing_delivery_attempts', 'INSERT') AS allowed`)).rows[0].allowed).toBe(false);
    expect((await db.query(`SELECT pg_catalog.has_function_privilege('anon', 'public.begin_marketing_delivery_attempt(uuid,uuid)', 'EXECUTE') AS allowed`)).rows[0].allowed).toBe(false);
    await expect(db.query(`INSERT INTO public.webhook_outbox (submission_id, target, webhook_url, payload)
      VALUES ('20000000-0000-4000-8000-000000000001', 'n8n_email_capture', 'https://n8n.example.invalid/hook', '{}'::jsonb)`))
      .rejects.toThrow();
  });

  it('enforces E1/E2/E3 topic pairing and full consent at final eligibility', async () => {
    const personId = '20000000-0000-4000-8000-000000000041';
    const eventId = '20000000-0000-4000-8000-000000000042';
    await db.query(`INSERT INTO public.people (id, email, status, email_marketing_opt_in, email_opt_in_at, metadata)
      VALUES ($1, 'stage-policy@example.test', 'marketing_only', true, now(), '{}'::jsonb)`, [personId]);
    await db.query(`INSERT INTO public.email_preferences
      (person_id, nutrition_insights, double_opt_in_confirmed_at) VALUES ($1, true, now())`, [personId]);
    await db.query(`INSERT INTO public.subscriptions (person_id, subscription_type, program_slug, is_active)
      VALUES ($1, 'email_marketing', NULL, true)`, [personId]);
    await db.query(`INSERT INTO public.marketing_content_versions (stage, content_version, topic, content_sha256) VALUES
      ('e1', 'wrong', 'programOffers', repeat('d', 64)),
      ('e1', 'v1', 'nutritionInsights', repeat('e', 64)),
      ('e2', 'wrong', 'productUpdates', repeat('f', 64)),
      ('e2', 'v1', 'nutritionInsights', repeat('1', 64)),
      ('e3', 'wrong', 'nutritionInsights', repeat('2', 64)),
      ('e3', 'v1', 'productUpdates', repeat('3', 64))`);
    await enableSyntheticStage('e1');
    await enableSyntheticStage('e2');
    await enableSyntheticStage('e3');
    await addSyntheticContentPayload('e1', 'v1', 'nutritionInsights', 'e'.repeat(64));
    await addSyntheticContentPayload('e2', 'v1', 'nutritionInsights', '1'.repeat(64));
    await addSyntheticContentPayload('e3', 'v1', 'productUpdates', '3'.repeat(64));
    await db.query(`INSERT INTO public.people_events (id, person_id, event_type, source, channel, metadata)
      VALUES ($1, $2, 'email_consent_confirmed', 'test', 'web', '{"topics":{"nutritionInsights":true}}'::jsonb)`, [eventId, personId]);
    const sequenceId = (await db.query(`SELECT public.create_marketing_sequence($1) AS id`, [eventId])).rows[0].id;

    // Even an active content row cannot bind an unapproved topic to a stage.
    expect((await db.query(`SELECT public.create_marketing_delivery($1, 'e1', 'wrong') AS id`, [sequenceId])).rows[0].id).toBeNull();
    expect((await db.query(`SELECT public.create_marketing_delivery($1, 'e2', 'wrong') AS id`, [sequenceId])).rows[0].id).toBeNull();
    expect((await db.query(`SELECT public.create_marketing_delivery($1, 'e3', 'wrong') AS id`, [sequenceId])).rows[0].id).toBeNull();

    const e1 = (await db.query(`SELECT public.create_marketing_delivery($1, 'e1', 'v1') AS id`, [sequenceId])).rows[0].id;
    const e1Owner = '20000000-0000-4000-8000-000000000043';
    await db.query(`SELECT * FROM public.claim_marketing_delivery($1, $2, 60)`, [e1, e1Owner]);
    expect((await db.query(`SELECT count(*)::int AS count FROM public.begin_marketing_delivery_attempt($1, $2)`, [e1, e1Owner])).rows[0].count).toBe(0);
    expect((await db.query(`SELECT status FROM public.marketing_deliveries WHERE id = $1`, [e1])).rows[0].status).toBe('suppressed');

    const e2 = (await db.query(`SELECT public.create_marketing_delivery($1, 'e2', 'v1') AS id`, [sequenceId])).rows[0].id;
    const e2Owner = '20000000-0000-4000-8000-000000000044';
    await db.query(`SELECT * FROM public.claim_marketing_delivery($1, $2, 60)`, [e2, e2Owner]);
    expect((await db.query(`SELECT count(*)::int AS count FROM public.begin_marketing_delivery_attempt($1, $2)`, [e2, e2Owner])).rows[0].count).toBe(1);

    const e3 = (await db.query(`SELECT public.create_marketing_delivery($1, 'e3', 'v1') AS id`, [sequenceId])).rows[0].id;
    const e3Owner = '20000000-0000-4000-8000-000000000045';
    await db.query(`SELECT * FROM public.claim_marketing_delivery($1, $2, 60)`, [e3, e3Owner]);
    expect((await db.query(`SELECT count(*)::int AS count FROM public.begin_marketing_delivery_attempt($1, $2)`, [e3, e3Owner])).rows[0].count).toBe(0);
    expect((await db.query(`SELECT status FROM public.marketing_deliveries WHERE id = $1`, [e3])).rows[0].status).toBe('suppressed');
  });

  it('recovers only expired pre-I/O claims and quarantines claims marked before outbound I/O', async () => {
    const outboxId = await createAssessmentOutboxRow();
    const owner1 = '30000000-0000-4000-8000-000000000001';
    const owner2 = '30000000-0000-4000-8000-000000000002';
    const owner3 = '30000000-0000-4000-8000-000000000003';

    expect((await db.query(`SELECT id FROM public.claim_assessment_webhook_outbox($1, 1, 30)`, [owner1])).rows[0].id).toBe(outboxId);
    expect((await db.query(`SELECT public.start_assessment_webhook_dispatch($1, $2) AS started`, [outboxId, owner2])).rows[0].started).toBe(false);
    await db.query(`UPDATE public.webhook_outbox SET claim_expires_at = now() - interval '1 second' WHERE id = $1`, [outboxId]);

    // A crash before the durable outbound marker is safe to recover.
    expect((await db.query(`SELECT id FROM public.claim_assessment_webhook_outbox($1, 1, 30)`, [owner2])).rows[0].id).toBe(outboxId);
    expect((await db.query(`SELECT public.start_assessment_webhook_dispatch($1, $2) AS started`, [outboxId, owner1])).rows[0].started).toBe(false);
    expect((await db.query(`SELECT public.start_assessment_webhook_dispatch($1, $2) AS started`, [outboxId, owner2])).rows[0].started).toBe(true);

    // Once the marker is durable, expiry is ambiguous and can never requeue.
    await db.query(`UPDATE public.webhook_outbox SET claim_expires_at = now() - interval '1 second' WHERE id = $1`, [outboxId]);
    expect((await db.query(`SELECT id FROM public.claim_assessment_webhook_outbox($1, 1, 30)`, [owner3])).rows).toHaveLength(0);
    const terminal = (await db.query(`SELECT status, transport_outcome, claim_owner, last_error_code
      FROM public.webhook_outbox WHERE id = $1`, [outboxId])).rows[0];
    expect(terminal).toEqual({
      status: 'reconcile_required',
      transport_outcome: 'reconcile_required',
      claim_owner: null,
      last_error_code: 'worker_lost_after_outbound_start',
    });
    expect((await db.query(`SELECT public.finish_assessment_webhook_dispatch($1, $2, 'transport_accepted', NULL) AS saved`, [outboxId, owner2])).rows[0].saved).toBe(false);
    expect((await db.query(`SELECT public.start_assessment_webhook_dispatch($1, $2) AS started`, [outboxId, owner3])).rows[0].started).toBe(false);
  });

  it('terminally rejects a malformed preflight row without marking it attempted or stranding it', async () => {
    const outboxId = await createAssessmentOutboxRow();
    const owner = '30000000-0000-4000-8000-000000000021';
    const wrongOwner = '30000000-0000-4000-8000-000000000022';
    await db.query(`SELECT * FROM public.claim_assessment_webhook_outbox($1, 1, 30)`, [owner]);
    expect((await db.query(`SELECT public.finish_assessment_webhook_dispatch($1, $2, 'preflight_rejected', 'invalid_webhook_url') AS saved`, [outboxId, wrongOwner])).rows[0].saved).toBe(false);
    expect((await db.query(`SELECT public.finish_assessment_webhook_dispatch($1, $2, 'preflight_rejected', 'invalid_webhook_url') AS saved`, [outboxId, owner])).rows[0].saved).toBe(true);
    const row = (await db.query(`SELECT status, transport_outcome, outbound_started_at, claim_owner
      FROM public.webhook_outbox WHERE id = $1`, [outboxId])).rows[0];
    expect(row).toEqual({
      status: 'failed', transport_outcome: 'not_attempted', outbound_started_at: null, claim_owner: null,
    });
    expect((await db.query(`SELECT id FROM public.claim_assessment_webhook_outbox($1, 1, 30)`, [wrongOwner])).rows).toHaveLength(0);
  });

  it('does not give the same pending assessment row to concurrent claimers', async () => {
    const outboxId = await createAssessmentOutboxRow();
    const owner1 = '30000000-0000-4000-8000-000000000011';
    const owner2 = '30000000-0000-4000-8000-000000000012';
    const first = await cluster.connect();
    const second = await cluster.connect();
    try {
      await first.query('BEGIN');
      const claimed = await first.query(`SELECT id FROM public.claim_assessment_webhook_outbox($1, 1, 30)`, [owner1]);
      expect(claimed.rows[0].id).toBe(outboxId);
      const concurrent = await second.query(`SELECT id FROM public.claim_assessment_webhook_outbox($1, 1, 30)`, [owner2]);
      expect(concurrent.rows).toHaveLength(0);
      await first.query('COMMIT');
      expect((await db.query(`SELECT claim_owner FROM public.webhook_outbox WHERE id = $1`, [outboxId])).rows[0].claim_owner).toBe(owner1);
    } finally {
      await first.end();
      await second.end();
    }
  });

  it('keeps stage uniqueness immutable and persists the attempt key before provider I/O', async () => {
    const personId = '20000000-0000-4000-8000-000000000011';
    const eventId = '20000000-0000-4000-8000-000000000012';
    await db.query(`INSERT INTO public.people (id, email, status, email_marketing_opt_in, email_opt_in_at, metadata)
      VALUES ($1, 'ledger@example.test', 'marketing_only', true, now(), '{}'::jsonb)`, [personId]);
    await db.query(`INSERT INTO public.email_preferences
      (person_id, nutrition_insights, early_access, double_opt_in_confirmed_at) VALUES ($1, true, true, now())`, [personId]);
    await db.query(`INSERT INTO public.subscriptions (person_id, subscription_type, program_slug, is_active)
      VALUES ($1, 'email_marketing', NULL, true)`, [personId]);
    await db.query(`INSERT INTO public.marketing_content_versions (stage, content_version, topic, content_sha256)
      VALUES ('e1', 'attempt-order-v1', 'nutritionInsights', repeat('a', 64))`);
    await enableSyntheticStage('e1');
    await addSyntheticContentPayload('e1', 'attempt-order-v1', 'nutritionInsights', 'a'.repeat(64));
    await db.query(`INSERT INTO public.people_events (id, person_id, event_type, source, channel, metadata)
      VALUES ($1, $2, 'email_consent_confirmed', 'test', 'web', '{"topics":{"nutritionInsights":true,"earlyAccess":true}}'::jsonb)`, [eventId, personId]);
    const denied = await db.query(`SELECT public.create_marketing_sequence($1) AS id`, [eventId]);
    expect(denied.rows[0].id).not.toBeNull();
    const sequenceId = denied.rows[0].id;
    const pinned = (await db.query(`SELECT e1_content_version, e1_content_sha256 FROM public.marketing_sequences WHERE id = $1`, [sequenceId])).rows[0];
    expect(pinned).toEqual({ e1_content_version: 'attempt-order-v1', e1_content_sha256: 'a'.repeat(64) });
    await db.query(`INSERT INTO public.marketing_content_versions (stage, content_version, topic, content_sha256)
      VALUES ('e1', 'v2-later', 'nutritionInsights', repeat('9', 64))`);
    await addSyntheticContentPayload('e1', 'v2-later', 'nutritionInsights', '9'.repeat(64));
    expect((await db.query(`SELECT public.create_marketing_delivery($1, 'e1', 'unlisted') AS id`, [sequenceId])).rows[0].id).toBeNull();
    const deliveryId = (await db.query(`SELECT public.create_marketing_delivery($1, 'e1', 'attempt-order-v1') AS id`, [sequenceId])).rows[0].id;
    expect((await db.query(`SELECT public.create_marketing_delivery($1, 'e1', 'attempt-order-v1') AS id`, [sequenceId])).rows[0].id).toBe(deliveryId);
    expect((await db.query(`SELECT public.create_marketing_delivery($1, 'e1', 'v2-later') AS id`, [sequenceId])).rows[0].id).toBe(deliveryId);
    expect((await db.query(`SELECT content_version FROM public.marketing_deliveries WHERE id = $1`, [deliveryId])).rows[0].content_version)
      .toBe('attempt-order-v1');
    expect((await db.query(`SELECT delivery_id FROM public.materialize_due_marketing_deliveries(now()) WHERE delivery_id = $1`, [deliveryId])).rows)
      .toHaveLength(1);
    const firstOwner = '20000000-0000-4000-8000-000000000013';
    const owner = '20000000-0000-4000-8000-000000000014';
    expect((await db.query(`SELECT count(*)::int AS count FROM public.claim_marketing_delivery($1, $2, 60)`, [deliveryId, firstOwner])).rows[0].count).toBe(1);
    await db.query(`UPDATE public.marketing_deliveries SET claim_expires_at = now() - interval '1 second' WHERE id = $1`, [deliveryId]);
    expect((await db.query(`SELECT delivery_id FROM public.materialize_due_marketing_deliveries(now()) WHERE delivery_id = $1`, [deliveryId])).rows)
      .toHaveLength(1);
    const worker1 = await cluster.connect();
    const worker2 = await cluster.connect();
    const competingOwner = '20000000-0000-4000-8000-000000000015';
    try {
      await worker1.query('BEGIN');
      expect((await worker1.query(`SELECT count(*)::int AS count FROM public.claim_marketing_delivery($1, $2, 60)`, [deliveryId, owner])).rows[0].count).toBe(1);
      expect((await worker2.query(`SELECT count(*)::int AS count FROM public.claim_marketing_delivery($1, $2, 60)`, [deliveryId, competingOwner])).rows[0].count).toBe(0);
      await worker1.query('COMMIT');
    } finally {
      await worker1.end();
      await worker2.end();
    }
    expect((await db.query(`SELECT count(*)::int AS count FROM public.begin_marketing_delivery_attempt($1, $2)`, [deliveryId, firstOwner])).rows[0].count).toBe(0);
    const attempt = (await db.query(`SELECT * FROM public.begin_marketing_delivery_attempt($1, $2)`, [deliveryId, owner])).rows[0];
    expect(attempt.idempotency_key).toBe(`fd-marketing-${deliveryId}-1`);
    expect(attempt.request_fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(attempt.request_fingerprint).not.toContain('ledger@example.test');
    expect(attempt.request_fingerprint).not.toContain('synthetic test subject');
    expect(attempt.request_fingerprint).not.toContain('synthetic test text');
    expect((await db.query(`SELECT state FROM public.marketing_delivery_attempts WHERE id = $1`, [attempt.attempt_id])).rows[0].state).toBe('provider_inflight');
    const candidateArgs = [attempt.attempt_id, 'candidate-event-1', 'candidate-message-1', 'sender@example.test',
      'ledger@example.test', 'synthetic test subject', '2026-11-17T00:00:00.000Z', 'a'.repeat(64)];
    await db.query('SET ROLE service_role');
    expect((await db.query(`SELECT public.record_marketing_provider_receipt_candidate(
      $2, $3, $1, $4, $5, $6, $7::timestamptz, $8) AS saved`, candidateArgs)).rows[0].saved).toBe(true);
    expect((await db.query(`SELECT public.record_marketing_provider_receipt_candidate(
      $2, $3, $1, $4, $5, $6, $7::timestamptz, $8) AS saved`, candidateArgs)).rows[0].saved).toBe(true);
    await db.query('RESET ROLE');
    expect((await db.query(`SELECT provider_event_created_at, provider_record_verified, accepted_state_enabled
      FROM public.marketing_provider_receipts WHERE provider_event_id = 'candidate-event-1'`)).rows[0])
      .toEqual({ provider_event_created_at: new Date('2026-11-17T00:00:00.000Z'), provider_record_verified: false, accepted_state_enabled: false });
    expect((await db.query(`SELECT count(*)::int AS count FROM public.marketing_provider_receipt_audit
      WHERE provider_event_id = 'candidate-event-1' AND action = 'candidate_receipt_recorded'`)).rows[0].count).toBe(1);
    expect((await db.query(`SELECT state FROM public.marketing_delivery_attempts WHERE id = $1`, [attempt.attempt_id])).rows[0].state).toBe('provider_inflight');
    await db.query(`INSERT INTO public.marketing_provider_receipts
      (provider,provider_event_id,provider_message_id,attempt_id,event_type,sender,recipient,subject,signed_payload_sha256)
      VALUES ('resend','candidate-failed-event','candidate-message-1',$1,'email.failed','sender@example.test','ledger@example.test','synthetic test subject',repeat('e',64))`, [attempt.attempt_id]);
    expect((await db.query(`SELECT count(*)::int AS count FROM public.marketing_provider_receipts
      WHERE provider_message_id = 'candidate-message-1' AND attempt_id = $1`, [attempt.attempt_id])).rows[0].count).toBe(2);
    await expect(db.query(`SELECT public.record_marketing_provider_receipt_candidate(
      'candidate-event-1', 'conflicting-message', $1, 'sender@example.test', 'ledger@example.test',
      'synthetic test subject', now(), repeat('b',64))`, [attempt.attempt_id])).rejects.toThrow();
    await expect(db.query(`SELECT public.record_marketing_provider_receipt_candidate(
      'conflicting-event', 'candidate-message-1', $1, 'sender@example.test', 'ledger@example.test',
      'synthetic test subject', now(), repeat('c',64))`, [attempt.attempt_id])).rejects.toThrow();
    await expect(db.query(`SELECT public.record_marketing_provider_receipt_candidate(
      'candidate-event-1', 'candidate-message-1', $1, 'sender@example.test', 'ledger@example.test',
      'wrong subject', now(), repeat('a',64))`, [attempt.attempt_id])).rejects.toThrow();
    const otherAttemptId = (await db.query(`WITH generated AS (SELECT gen_random_uuid() AS id)
      INSERT INTO public.marketing_delivery_attempts
        (id, delivery_id, attempt_no, idempotency_key, state, attempt_tag, expected_recipient, expected_subject)
      SELECT id, $1, 2, 'candidate-race-other-attempt', 'provider_inflight', id::text,
        'ledger@example.test', 'synthetic test subject' FROM generated RETURNING id`, [deliveryId])).rows[0].id;
    const candidateRaceFirst = await cluster.connect();
    const candidateRaceSecond = await cluster.connect();
    try {
      await candidateRaceFirst.query('BEGIN');
      await candidateRaceFirst.query('SET ROLE service_role');
      expect((await candidateRaceFirst.query(`SELECT public.record_marketing_provider_receipt_candidate(
        'candidate-race-event-1', 'candidate-race-message', $1, 'sender@example.test',
        'ledger@example.test', 'synthetic test subject', now(), repeat('f',64)) AS saved`, [attempt.attempt_id])).rows[0].saved).toBe(true);
      await candidateRaceSecond.query('SET ROLE service_role');
      const waitingPid = (await candidateRaceSecond.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      const losingCandidate = candidateRaceSecond.query(`SELECT public.record_marketing_provider_receipt_candidate(
        'candidate-race-event-2', 'candidate-race-message', $1, 'sender@example.test',
        'ledger@example.test', 'synthetic test subject', now(), repeat('f',64)) AS saved`, [otherAttemptId]);
      await waitUntilLockWait(waitingPid);
      await candidateRaceFirst.query('COMMIT');
      await expect(losingCandidate).rejects.toThrow();
      await candidateRaceSecond.query('RESET ROLE');
    } finally {
      await candidateRaceFirst.query('ROLLBACK').catch(() => undefined);
      await candidateRaceFirst.end();
      await candidateRaceSecond.end();
    }
    expect((await db.query(`SELECT count(*)::int AS count FROM public.marketing_provider_receipts
      WHERE provider_message_id = 'candidate-race-message'`)).rows[0].count).toBe(1);
    await expect(db.query(`INSERT INTO public.marketing_provider_receipts
      (provider,provider_event_id,provider_message_id,attempt_id,event_type,sender,recipient,subject,signed_payload_sha256,provider_record_verified)
      VALUES ('resend','unverified-event','unverified-message',$1,'email.sent','sender@example.test','ledger@example.test','subject',repeat('d',64),true)`, [attempt.attempt_id])).rejects.toThrow();
    expect((await db.query(`SELECT count(*)::int AS count FROM public.marketing_provider_receipt_audit`)).rows[0].count).toBe(3);
    expect((await db.query(`SELECT state FROM public.marketing_delivery_attempts WHERE id = $1`, [attempt.attempt_id])).rows[0].state).toBe('provider_inflight');
    const guardedPrivileges = await db.query(`SELECT
      has_table_privilege('service_role', 'public.marketing_sequences', 'INSERT') AS sequence_insert,
      has_table_privilege('service_role', 'public.marketing_sequences', 'DELETE') AS sequence_delete,
      has_table_privilege('service_role', 'public.marketing_deliveries', 'INSERT') AS delivery_insert,
      has_table_privilege('service_role', 'public.marketing_deliveries', 'UPDATE') AS delivery_update,
      has_table_privilege('service_role', 'public.marketing_deliveries', 'DELETE') AS delivery_delete,
      has_table_privilege('service_role', 'public.marketing_delivery_attempts', 'INSERT') AS attempt_insert,
      has_table_privilege('service_role', 'public.marketing_delivery_attempts', 'UPDATE') AS attempt_update,
      has_table_privilege('service_role', 'public.marketing_delivery_attempts', 'DELETE') AS attempt_delete,
      has_table_privilege('service_role', 'public.marketing_provider_events', 'INSERT') AS event_insert,
      has_table_privilege('service_role', 'public.marketing_provider_events', 'UPDATE') AS event_update,
      has_table_privilege('service_role', 'public.marketing_provider_events', 'DELETE') AS event_delete,
      has_function_privilege('service_role', 'public.record_marketing_provider_receipt_candidate(text,text,uuid,text,text,text,timestamptz,text)', 'EXECUTE') AS candidate_rpc,
      has_function_privilege('anon', 'public.record_marketing_provider_receipt_candidate(text,text,uuid,text,text,text,timestamptz,text)', 'EXECUTE') AS anon_candidate_rpc,
      has_table_privilege('service_role', 'public.marketing_provider_receipt_audit', 'INSERT') AS receipt_audit_insert`);
    expect(guardedPrivileges.rows[0]).toEqual({
      sequence_insert: false, sequence_delete: false,
      delivery_insert: false, delivery_update: false, delivery_delete: false,
      attempt_insert: false, attempt_update: false, attempt_delete: false,
      event_insert: false, event_update: false, event_delete: false,
      candidate_rpc: true, anon_candidate_rpc: false, receipt_audit_insert: false,
    });
    const candidateSecurity = await db.query(`SELECT p.prosecdef, p.proconfig,
        pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = 'record_marketing_provider_receipt_candidate'`);
    expect(candidateSecurity.rows).toHaveLength(1);
    expect(candidateSecurity.rows[0].prosecdef).toBe(true);
    expect(candidateSecurity.rows[0].proconfig).toContain('search_path=""');
    expect(candidateSecurity.rows[0].authenticated_exec).toBe(false);
    await db.query('SET ROLE service_role');
    await expect(db.query(`INSERT INTO public.marketing_delivery_attempts
      (delivery_id, attempt_no, idempotency_key, state) VALUES ($1, 2, 'fabricated-attempt', 'provider_inflight')`, [deliveryId])).rejects.toThrow();
    await expect(db.query(`UPDATE public.marketing_delivery_attempts SET state = 'provider_rejected' WHERE id = $1`, [attempt.attempt_id])).rejects.toThrow();
    await expect(db.query(`DELETE FROM public.marketing_delivery_attempts WHERE id = $1`, [attempt.attempt_id])).rejects.toThrow();
    await expect(db.query(`UPDATE public.marketing_deliveries SET status = 'queued' WHERE id = $1`, [deliveryId])).rejects.toThrow();
    await expect(db.query(`DELETE FROM public.marketing_deliveries WHERE id = $1`, [deliveryId])).rejects.toThrow();
    await expect(db.query(`INSERT INTO public.marketing_deliveries
      (sequence_id, person_id, stage, content_version, topic, due_at)
      SELECT sequence_id, person_id, stage, content_version, topic, due_at FROM public.marketing_deliveries WHERE id = $1`, [deliveryId])).rejects.toThrow();
    await expect(db.query(`INSERT INTO public.marketing_sequences (person_id, source_event_id, sequence_version, starts_at)
      SELECT person_id, source_event_id, sequence_version, starts_at FROM public.marketing_sequences WHERE id =
      (SELECT sequence_id FROM public.marketing_deliveries WHERE id = $1)`, [deliveryId])).rejects.toThrow();
    await expect(db.query(`DELETE FROM public.marketing_sequences WHERE id = (SELECT sequence_id FROM public.marketing_deliveries WHERE id = $1)`, [deliveryId])).rejects.toThrow();
    await expect(db.query(`INSERT INTO public.marketing_provider_events
      (provider, provider_event_id, delivery_id, event_type, occurred_at) VALUES ('resend', 'fake-event', $1, 'delivered', now())`, [deliveryId])).rejects.toThrow();
    expect((await db.query(`SELECT public.finish_marketing_delivery_attempt($1, 'reconcile_required', NULL, 'timeout') AS saved`, [attempt.attempt_id])).rows[0].saved).toBe(true);
    await db.query('RESET ROLE');
    expect((await db.query(`SELECT state FROM public.marketing_delivery_attempts WHERE id = $1`, [attempt.attempt_id])).rows[0].state).toBe('reconcile_required');
    expect((await db.query(`SELECT status FROM public.marketing_deliveries WHERE id = $1`, [deliveryId])).rows[0].status).toBe('reconcile_required');
    expect((await db.query(`SELECT public.retry_rejected_marketing_delivery($1) AS retried`, [deliveryId])).rows[0].retried).toBe(false);
    expect((await db.query(`SELECT count(*)::int AS count FROM public.claim_marketing_delivery($1, $2, 60)`, [deliveryId, owner])).rows[0].count).toBe(0);
    expect((await db.query(`SELECT public.reconcile_marketing_delivery_attempt(
      $1, 'provider_accepted', 'synthetic-provider-receipt/fixture-1', repeat('4', 64), 'synthetic-provider-message-1'
    ) AS saved`, [attempt.attempt_id])).rows[0].saved).toBe(false);
    expect((await db.query(`SELECT status FROM public.marketing_deliveries WHERE id = $1`, [deliveryId])).rows[0].status).toBe('reconcile_required');
    expect((await db.query(`SELECT count(*)::int AS count FROM public.marketing_reconciliation_evidence WHERE attempt_id = $1`, [attempt.attempt_id])).rows[0].count).toBe(0);
    expect((await db.query(`SELECT public.reconcile_marketing_delivery_attempt(
      $1, 'provider_accepted', 'synthetic-provider-receipt/fixture-1', repeat('4', 64), 'synthetic-provider-message-1'
    ) AS saved`, [attempt.attempt_id])).rows[0].saved).toBe(false);
    expect((await db.query(`SELECT pg_catalog.has_table_privilege('service_role', 'public.marketing_deliveries', 'UPDATE') AS delivery_update,
      pg_catalog.has_table_privilege('service_role', 'public.marketing_delivery_attempts', 'UPDATE') AS attempt_update,
      pg_catalog.has_function_privilege('service_role', 'public.reconcile_marketing_delivery_attempt(uuid,text,text,text,text)', 'EXECUTE') AS reconcile_exec`)).rows[0])
      .toEqual({ delivery_update: false, attempt_update: false, reconcile_exec: false });
    await db.query('SET ROLE service_role');
    await expect(db.query(`UPDATE public.marketing_deliveries SET status = 'provider_accepted' WHERE id = $1`, [deliveryId])).rejects.toThrow();
    await expect(db.query(`SELECT public.reconcile_marketing_delivery_attempt(
      $1, 'provider_accepted', 'fake', repeat('4', 64), 'fake-message'
    )`, [attempt.attempt_id])).rejects.toThrow();
    await db.query('RESET ROLE');
    await expect(db.query(`UPDATE public.marketing_delivery_attempts SET started_at = now() - interval '25 hours' WHERE id = $1`, [attempt.attempt_id])).rejects.toThrow();
    expect((await db.query(`SELECT count(*)::int AS count FROM public.claim_marketing_delivery($1, $2, 60)`, [deliveryId, owner])).rows[0].count).toBe(0);
    expect((await db.query(`SELECT idempotency_key FROM public.marketing_delivery_attempts WHERE id = $1`, [attempt.attempt_id])).rows[0].idempotency_key).toBe(`fd-marketing-${deliveryId}-1`);
  });

  it('deduplicates provider webhook replay and keeps acceptance separate from delivery', async () => {
    const personId = '20000000-0000-4000-8000-000000000031';
    const eventId = '20000000-0000-4000-8000-000000000032';
    await db.query(`INSERT INTO public.people (id, email, status, email_marketing_opt_in, email_opt_in_at, metadata)
      VALUES ($1, 'webhook@example.test', 'marketing_only', true, now(), '{}'::jsonb)`, [personId]);
    await db.query(`INSERT INTO public.email_preferences
      (person_id, nutrition_insights, double_opt_in_confirmed_at) VALUES ($1, true, now())`, [personId]);
    await db.query(`INSERT INTO public.subscriptions (person_id, subscription_type, program_slug, is_active)
      VALUES ($1, 'email_marketing', NULL, true)`, [personId]);
    await db.query(`INSERT INTO public.marketing_content_versions (stage, content_version, topic, content_sha256)
      VALUES ('e2', 'webhook-v1', 'nutritionInsights', repeat('c', 64))`);
    await enableSyntheticStage('e2');
    await addSyntheticContentPayload('e2', 'webhook-v1', 'nutritionInsights', 'c'.repeat(64));
    await db.query(`INSERT INTO public.people_events (id, person_id, event_type, source, channel, metadata)
      VALUES ($1, $2, 'email_consent_confirmed', 'test', 'web', '{"topics":{"nutritionInsights":true}}'::jsonb)`, [eventId, personId]);
    const sequenceId = (await db.query(`SELECT public.create_marketing_sequence($1) AS id`, [eventId])).rows[0].id;
    const deliveryId = (await db.query(`SELECT public.create_marketing_delivery($1, 'e2', 'webhook-v1') AS id`, [sequenceId])).rows[0].id;
    const owner = '20000000-0000-4000-8000-000000000033';
    await db.query(`SELECT * FROM public.claim_marketing_delivery($1, $2, 60)`, [deliveryId, owner]);
    const attempt = (await db.query(`SELECT * FROM public.begin_marketing_delivery_attempt($1, $2)`, [deliveryId, owner])).rows[0];
    // Model an already independently authenticated provider result. The
    // webhook can advance this exact accepted attempt to delivery status.
    await db.query(`UPDATE public.marketing_delivery_attempts SET state = 'provider_accepted',
      provider_message_id = 'resend-id-1', completed_at = now() WHERE id = $1`, [attempt.attempt_id]);
    await db.query(`UPDATE public.marketing_deliveries SET status = 'provider_accepted',
      provider_message_id = 'resend-id-1' WHERE id = $1`, [deliveryId]);
    expect((await db.query(`SELECT status FROM public.marketing_deliveries WHERE id = $1`, [deliveryId])).rows[0].status).toBe('provider_accepted');
    expect((await db.query(`SELECT public.apply_marketing_delivery_webhook('svix-1', 'resend-id-1', 'delivered', now()) AS saved`)).rows[0].saved).toBe(true);
    expect((await db.query(`SELECT public.apply_marketing_delivery_webhook('svix-1', 'resend-id-1', 'delivered', now()) AS saved`)).rows[0].saved).toBe(true);
    expect((await db.query(`SELECT status FROM public.marketing_deliveries WHERE id = $1`, [deliveryId])).rows[0].status).toBe('delivered');
    expect((await db.query(`SELECT count(*)::int AS count FROM public.marketing_provider_events WHERE delivery_id = $1`, [deliveryId])).rows[0].count).toBe(1);
    expect((await db.query(`SELECT public.apply_marketing_delivery_webhook('svix-failed-1', 'resend-id-1', 'failed', now()) AS saved`)).rows[0].saved).toBe(true);
    expect((await db.query(`SELECT state FROM public.marketing_delivery_attempts WHERE delivery_id = $1`, [deliveryId])).rows[0].state).toBe('provider_accepted');
    expect((await db.query(`SELECT count(*)::int AS count FROM public.marketing_provider_events WHERE delivery_id = $1 AND event_type = 'failed'`, [deliveryId])).rows[0].count).toBe(1);
  });

  it('disabling a stage blocks queued and expired-claim recovery and final provider authorization', async () => {
    const personId = '20000000-0000-4000-8000-000000000061';
    const eventId = '20000000-0000-4000-8000-000000000062';
    await db.query(`INSERT INTO public.people (id, email, status, email_marketing_opt_in, email_opt_in_at, metadata)
      VALUES ($1, 'stage-disable@example.test', 'marketing_only', true, now(), '{}'::jsonb)`, [personId]);
    await db.query(`INSERT INTO public.email_preferences
      (person_id, nutrition_insights, double_opt_in_confirmed_at) VALUES ($1, true, now())`, [personId]);
    await db.query(`INSERT INTO public.subscriptions (person_id, subscription_type, program_slug, is_active)
      VALUES ($1, 'email_marketing', NULL, true)`, [personId]);
    await db.query(`INSERT INTO public.marketing_content_versions (stage, content_version, topic, content_sha256)
      VALUES ('e2', 'disable-v1', 'nutritionInsights', repeat('d', 64))`);
    await enableSyntheticStage('e2');
    await addSyntheticContentPayload('e2', 'disable-v1', 'nutritionInsights', 'd'.repeat(64));
    await db.query(`INSERT INTO public.people_events (id, person_id, event_type, source, channel, metadata)
      VALUES ($1, $2, 'email_consent_confirmed', 'test', 'web', '{"topics":{"nutritionInsights":true}}'::jsonb)`, [eventId, personId]);
    const sequenceId = (await db.query(`SELECT public.create_marketing_sequence($1) AS id`, [eventId])).rows[0].id;
    const deliveryId = (await db.query(`SELECT public.create_marketing_delivery($1, 'e2', 'disable-v1') AS id`, [sequenceId])).rows[0].id;
    expect(deliveryId).toBeTruthy();
    expect((await db.query(`SELECT delivery_id FROM public.materialize_due_marketing_deliveries(now()) WHERE delivery_id = $1`, [deliveryId])).rows)
      .toHaveLength(1);

    const owner = '20000000-0000-4000-8000-000000000063';
    await db.query('SET ROLE service_role');
    expect((await db.query(`SELECT count(*)::int AS count FROM public.claim_marketing_delivery($1, $2, 60)`, [deliveryId, owner])).rows[0].count).toBe(1);
    await db.query('RESET ROLE');
    await db.query(`UPDATE public.marketing_deliveries SET claim_expires_at = now() - interval '1 second' WHERE id = $1`, [deliveryId]);
    await db.query(`UPDATE public.marketing_stage_registry SET schedule_enabled = false, due_after_seconds = NULL WHERE stage = 'e2'`);

    await db.query('SET ROLE service_role');
    expect((await db.query(`SELECT delivery_id FROM public.materialize_due_marketing_deliveries(now()) WHERE delivery_id = $1`, [deliveryId])).rows)
      .toHaveLength(0);
    await db.query('RESET ROLE');
    expect((await db.query(`SELECT status FROM public.marketing_deliveries WHERE id = $1`, [deliveryId])).rows[0].status).toBe('claimed');

    // Model a stale worker selection after the operator flips the stage switch.
    await db.query(`UPDATE public.marketing_deliveries SET claim_expires_at = now() + interval '60 seconds' WHERE id = $1`, [deliveryId]);
    await db.query('SET ROLE service_role');
    expect((await db.query(`SELECT count(*)::int AS count FROM public.begin_marketing_delivery_attempt($1, $2)`, [deliveryId, owner])).rows[0].count).toBe(0);
    await db.query('RESET ROLE');
    expect((await db.query(`SELECT status FROM public.marketing_deliveries WHERE id = $1`, [deliveryId])).rows[0].status).toBe('cancelled');
    expect((await db.query(`SELECT count(*)::int AS count FROM public.marketing_delivery_attempts WHERE delivery_id = $1`, [deliveryId])).rows[0].count).toBe(0);
  });

  it('cancels a claimed stage when consent is revoked before the final policy read', async () => {
    const personId = '20000000-0000-4000-8000-000000000021';
    const eventId = '20000000-0000-4000-8000-000000000022';
    await db.query(`INSERT INTO public.people (id, email, status, email_marketing_opt_in, email_opt_in_at, metadata)
      VALUES ($1, 'revoke@example.test', 'marketing_only', true, now(), '{}'::jsonb)`, [personId]);
    await db.query(`INSERT INTO public.email_preferences
      (person_id, product_updates, double_opt_in_confirmed_at) VALUES ($1, true, now())`, [personId]);
    await db.query(`INSERT INTO public.subscriptions (person_id, subscription_type, program_slug, is_active)
      VALUES ($1, 'email_marketing', NULL, true), ($1, 'product_updates', NULL, true)`, [personId]);
    await db.query(`INSERT INTO public.marketing_content_versions (stage, content_version, topic, content_sha256)
      VALUES ('e3', 'revoke-v1', 'productUpdates', repeat('b', 64))`);
    await enableSyntheticStage('e3');
    await addSyntheticContentPayload('e3', 'revoke-v1', 'productUpdates', 'b'.repeat(64));
    await db.query(`INSERT INTO public.people_events (id, person_id, event_type, source, channel, metadata)
      VALUES ($1, $2, 'email_consent_confirmed', 'test', 'web', '{"topics":{"productUpdates":true}}'::jsonb)`, [eventId, personId]);
    const sequenceId = (await db.query(`SELECT public.create_marketing_sequence($1) AS id`, [eventId])).rows[0].id;
    const deliveryId = (await db.query(`SELECT public.create_marketing_delivery($1, 'e3', 'revoke-v1') AS id`, [sequenceId])).rows[0].id;
    const owner = '20000000-0000-4000-8000-000000000023';
    await db.query(`SELECT * FROM public.claim_marketing_delivery($1, $2, 60)`, [deliveryId, owner]);
    await db.query(`SELECT public.unsubscribe_person_email($1, 'revoke@example.test', now())`, [personId]);
    expect((await db.query(`SELECT count(*)::int AS count FROM public.begin_marketing_delivery_attempt($1, $2)`, [deliveryId, owner])).rows[0].count).toBe(0);
    expect((await db.query(`SELECT status FROM public.marketing_deliveries WHERE id = $1`, [deliveryId])).rows[0].status).toBe('cancelled');
  });
});
