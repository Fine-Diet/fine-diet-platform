/**
 * Real-PostgreSQL rehearsal of 012_marketing_measurement.sql.
 *
 * The source tables below are column-shape stubs of the staging tables 012
 * reads (checkout_events, assessment_sessions, stripe_offer_instances,
 * commercial_amount_facts, start_pages). 012 itself is the artifact under test.
 * Backdating rows as the owner stands in for elapsed time; it never runs on a
 * hosted database.
 */

import path from 'path';

import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import type { Client } from 'pg';

import { applySqlFile } from '../harness';
import { startLocalCluster, type LocalCluster } from '../localPostgres';

const MIGRATION = path.join(process.cwd(), 'scripts', 'sql', 'commercial', '012_marketing_measurement.sql');
const ROLLBACK = path.join(process.cwd(), 'scripts', 'sql', 'commercial', '012_marketing_measurement_rollback.sql');
const ROLE = path.join(process.cwd(), 'scripts', 'sql', 'commercial', '013_commercial_payment_role.sql');
const ROLE_ROLLBACK = path.join(process.cwd(), 'scripts', 'sql', 'commercial', '013_commercial_payment_role_rollback.sql');
const RECONCILE = path.join(process.cwd(), 'scripts', 'sql', 'commercial', '012_reconcile_duplicate_event_journey.sql');
const RECONCILE_ROLLBACK = path.join(process.cwd(), 'scripts', 'sql', 'commercial', '012_reconcile_duplicate_event_journey_rollback.sql');

const SOURCE_STUBS = `
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'commercial_runtime') THEN CREATE ROLE commercial_runtime NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role, commercial_runtime;
CREATE TABLE public.start_pages (slug TEXT PRIMARY KEY, route_path TEXT, status TEXT, primary_offer_key TEXT, price_option_keys TEXT[]);
CREATE TABLE public.checkout_events (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), session_id TEXT, event_type TEXT NOT NULL,
  stripe_checkout_session_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE public.assessment_sessions (session_id TEXT PRIMARY KEY, status TEXT NOT NULL, started_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL);
CREATE TABLE public.stripe_offer_instances (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), offer_key TEXT NOT NULL, status TEXT NOT NULL,
  stripe_checkout_session_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE public.commercial_amount_facts (id TEXT PRIMARY KEY, stripe_object_id TEXT NOT NULL, checkout_session_id TEXT,
  kind TEXT NOT NULL, amount_cents INTEGER NOT NULL, currency TEXT NOT NULL, occurred_at TIMESTAMPTZ NOT NULL, source TEXT NOT NULL);
INSERT INTO public.start_pages VALUES ('gut-reset', '/start/gut-reset', 'published', 'fd-program', '{}'), ('draft-page', '/start/draft-page', 'draft', 'fd-other', '{}');
`;

const PERIOD = { from: '2026-11-01', to: '2026-11-15' };
const AS_OF = '2026-12-07T18:00:00Z';

let uuidCounter = 0;
function uuid(): string {
  uuidCounter += 1;
  return `00000000-0000-4000-8000-${uuidCounter.toString(16).padStart(12, '0')}`;
}

interface EventInput {
  journey: string;
  session: string;
  type?: 'page_view' | 'cta_click' | 'assessment_link';
  route?: string;
  landing?: string | null;
  cta?: string | null;
  source?: string;
  campaign?: string | null;
  trafficClass?: 'visitor' | 'probe';
  assessmentSessionId?: string | null;
  eventId?: string;
  createJourney?: boolean;
}

describe('012 marketing measurement on a disposable cluster', () => {
  let cluster: LocalCluster;
  let db: Client;

  async function applyExpectingRefusal(file: string): Promise<string> {
    try {
      await applySqlFile(db, file);
    } catch (error) {
      await db.query('ROLLBACK');
      return (error as Error).message;
    }
    throw new Error(`${path.basename(file)} applied when a refusal was expected`);
  }

  async function asRole<T>(role: string, work: () => Promise<T>): Promise<T> {
    await db.query(`SET ROLE ${role}`);
    try {
      return await work();
    } finally {
      await db.query('RESET ROLE');
    }
  }

  async function record(input: EventInput): Promise<{ status: string }> {
    return asRole('service_role', async () => {
      const result = await db.query(
        `SELECT public.record_marketing_event($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) AS r`,
        [
          input.eventId ?? uuid(),
          input.journey,
          input.session,
          input.type ?? 'page_view',
          input.route ?? 'home',
          input.landing ?? null,
          input.cta ?? null,
          input.source ?? 'direct',
          'web',
          input.campaign ?? null,
          'none',
          input.trafficClass ?? 'visitor',
          input.assessmentSessionId ?? null,
          input.createJourney ?? true,
        ],
      );
      return result.rows[0].r;
    });
  }

  async function linkCheckout(journey: string, checkoutSessionId: string): Promise<string> {
    return asRole('service_role', async () => {
      const result = await db.query('SELECT public.record_marketing_checkout_link($1, $2) AS r', [journey, checkoutSessionId]);
      return result.rows[0].r;
    });
  }

  async function backdate(journey: string, startedAt: string): Promise<void> {
    await db.query('UPDATE public.marketing_journeys SET started_at = $2 WHERE journey_id = $1', [journey, startedAt]);
    await db.query('UPDATE public.marketing_events SET received_at = $2 WHERE journey_id = $1', [journey, startedAt]);
    await db.query('UPDATE public.marketing_journey_links SET linked_at = $2 WHERE journey_id = $1', [journey, startedAt]);
  }

  async function report(from: string, to: string, extra: Record<string, string | null> = {}) {
    return asRole('commercial_runtime', async () => {
      const result = await db.query(
        `SELECT public.marketing_measured_report($1::date, $2::date, $3, $4, $5, $6, $7, 30, $8::timestamptz) AS r`,
        [from, to, extra.source ?? null, null, extra.campaign ?? null, extra.landing ?? null, extra.offer ?? null, extra.asOf ?? AS_OF],
      );
      return result.rows[0].r;
    });
  }

  beforeAll(async () => {
    cluster = await startLocalCluster();
    db = await cluster.connect();
    await db.query(SOURCE_STUBS);
  });

  afterAll(async () => {
    if (db) await db.end();
    if (cluster) await cluster.destroy();
  });

  test('the guard refuses a missing, production or unexpected project ref', async () => {
    expect(await applyExpectingRefusal(MIGRATION)).toMatch(/requires commercial.expected_project_ref/);
    await db.query("SELECT set_config('commercial.expected_project_ref', 'tssvlflebugqhtogqdfs', false)");
    expect(await applyExpectingRefusal(MIGRATION)).toMatch(/refuses production/);
    expect(await applyExpectingRefusal(ROLLBACK)).toMatch(/refuses production/);
    await db.query("SELECT set_config('commercial.expected_project_ref', 'ymdhsvuaixiwhlioiree', false)");
    expect(await applyExpectingRefusal(MIGRATION)).toMatch(/unexpected project ref/);
    const exists = await db.query("SELECT to_regclass('public.marketing_events') AS t");
    expect(exists.rows[0].t).toBeNull();
  });

  test('applies on disposable_local, is re-runnable, and rolls back cleanly', async () => {
    await db.query("SELECT set_config('commercial.expected_project_ref', 'disposable_local', false)");
    await applySqlFile(db, MIGRATION);
    await applySqlFile(db, MIGRATION);
    await applySqlFile(db, ROLLBACK);
    const gone = await db.query("SELECT to_regclass('public.marketing_events') AS t");
    expect(gone.rows[0].t).toBeNull();
    const sourcesKept = await db.query("SELECT to_regclass('public.checkout_events') AS t");
    expect(sourcesKept.rows[0].t).not.toBeNull();
    await applySqlFile(db, MIGRATION);
  });

  test('stored columns are the minimized allowlist only', async () => {
    const result = await db.query(
      `SELECT table_name, array_agg(column_name::text ORDER BY column_name) AS cols
       FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name LIKE 'marketing_%'
       GROUP BY table_name ORDER BY table_name`,
    );
    const columns = Object.fromEntries(result.rows.map((row) => [row.table_name, row.cols]));
    expect(columns.marketing_events).toEqual([
      'campaign_key', 'channel', 'cta_key', 'event_id', 'event_type', 'journey_id', 'landing_key',
      'received_at', 'referrer_category', 'route_key', 'session_id', 'source', 'traffic_class',
    ]);
    expect(columns.marketing_journey_links).toEqual(['journey_id', 'link_kind', 'linked_at', 'ref_digest']);
    const all = result.rows.flatMap((row) => row.cols as string[]).join(' ');
    expect(all).not.toMatch(/\b(ip|user_agent|email|person_id|user_id|url|query|metadata|properties|answers|score)\b/);
  });

  test('anonymous, authenticated, service and reporting roles hold only their intended privilege', async () => {
    for (const role of ['anon', 'authenticated', 'service_role', 'commercial_runtime']) {
      for (const table of ['marketing_journeys', 'marketing_events', 'marketing_journey_links', 'marketing_daily_rollups', 'marketing_cohort_rollups', 'marketing_measurement_state']) {
        await expect(asRole(role, () => db.query(`SELECT 1 FROM public.${table} LIMIT 1`))).rejects.toThrow(/permission denied/);
        await expect(
          asRole(role, () => db.query(`DELETE FROM public.${table}`)),
        ).rejects.toThrow(/permission denied/);
      }
    }
    const call = (fn: string) => `SELECT has_function_privilege($1, '${fn}', 'EXECUTE') AS ok`;
    const writer = 'public.record_marketing_event(uuid,uuid,uuid,text,text,text,text,text,text,text,text,text,text,boolean)';
    const link = 'public.record_marketing_checkout_link(uuid,text)';
    const reader = 'public.marketing_measured_report(date,date,text,text,text,text,text,integer,timestamptz)';
    const outcomes = 'public.marketing_journey_outcomes(timestamptz,timestamptz,integer,timestamptz,text)';
    const purge = 'public.purge_marketing_raw(integer)';
    const matrix: Record<string, Record<string, boolean>> = {
      anon: { [writer]: false, [link]: false, [reader]: false, [outcomes]: false, [purge]: false },
      authenticated: { [writer]: false, [link]: false, [reader]: false, [outcomes]: false, [purge]: false },
      service_role: { [writer]: true, [link]: true, [reader]: false, [outcomes]: false, [purge]: false },
      commercial_runtime: { [writer]: false, [link]: false, [reader]: true, [outcomes]: false, [purge]: false },
    };
    for (const [role, fns] of Object.entries(matrix)) {
      for (const [fn, expected] of Object.entries(fns)) {
        const result = await db.query(call(fn), [role]);
        expect({ role, fn, ok: result.rows[0].ok }).toEqual({ role, fn, ok: expected });
      }
    }
    const rls = await db.query(
      "SELECT bool_and(relrowsecurity) AS on FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'marketing_%' AND relkind = 'r'",
    );
    expect(rls.rows[0].on).toBe(true);
  });

  test('the writer refuses to adopt an unknown journey id unless the server minted it', async () => {
    const forged = uuid();
    expect((await record({ journey: forged, session: uuid(), createJourney: false })).status).toBe('unknown_journey');
    const exists = await db.query('SELECT count(*)::int AS n FROM public.marketing_journeys WHERE journey_id = $1', [forged]);
    expect(exists.rows[0].n).toBe(0);
    expect((await record({ journey: forged, session: uuid(), createJourney: true })).status).toBe('stored');
    expect((await record({ journey: forged, session: uuid(), createJourney: false })).status).toBe('stored');
    await db.query('DELETE FROM public.marketing_journeys WHERE journey_id = $1', [forged]);
  });

  test('the writer is idempotent, keeps session attribution, and refuses preview or expired journeys', async () => {
    const journey = uuid();
    const session = uuid();
    const eventId = uuid();
    expect((await record({ journey, session, eventId, source: 'email' })).status).toBe('stored');
    expect((await record({ journey, session, eventId, source: 'email' })).status).toBe('duplicate');
    await record({ journey, session, source: 'social', route: 'start', landing: 'draft-page' });
    const rows = await db.query('SELECT source, landing_key FROM public.marketing_events WHERE journey_id = $1 ORDER BY received_at', [journey]);
    expect(rows.rows).toEqual([
      { source: 'email', landing_key: null },
      { source: 'email', landing_key: null },
    ]);
    expect(
      (await record({ journey, session, type: 'assessment_link', route: 'assessment', assessmentSessionId: 'fd-preview-abc12345' })).status,
    ).toBe('invalid');
    await db.query("UPDATE public.marketing_journeys SET started_at = now() - interval '31 days' WHERE journey_id = $1", [journey]);
    expect((await record({ journey, session })).status).toBe('journey_expired');
    expect(await linkCheckout(journey, 'cs_test_abcdefgh123')).toBe('journey_expired');
    expect(await linkCheckout(uuid(), 'cs_test_abcdefgh123')).toBe('no_journey');
    expect(await linkCheckout(journey, 'not-a-session')).toBe('invalid');
    const digests = await db.query('SELECT count(*)::int AS n FROM public.marketing_journey_links WHERE journey_id = $1', [journey]);
    expect(digests.rows[0].n).toBe(0);
    await db.query('DELETE FROM public.marketing_journeys WHERE journey_id = $1', [journey]);
  });

  test('cohort math: first touch, same-cohort numerators, maturity, unknown, duplicates, unmatched and probes', async () => {
    // J1: organic, published landing, checkout completes and pays 18 days later (cross-period, in window).
    const j1 = uuid();
    const s1 = uuid();
    await record({ journey: j1, session: s1, route: 'start', landing: 'gut-reset', source: 'organic', campaign: 'spring' });
    await record({ journey: j1, session: s1, type: 'cta_click', route: 'start', landing: 'gut-reset', cta: 'start_trial', source: 'organic' });
    expect(await linkCheckout(j1, 'cs_test_journeyone001')).toBe('linked');
    expect(await linkCheckout(j1, 'cs_test_journeyone001')).toBe('duplicate');
    await backdate(j1, '2026-11-02T15:00:00Z');
    await db.query(
      `INSERT INTO public.stripe_offer_instances (offer_key, status, stripe_checkout_session_id, created_at) VALUES ('fd-program', 'pending', 'cs_test_journeyone001', '2026-11-20T15:00:00Z')`,
    );
    await db.query(
      `INSERT INTO public.checkout_events (event_type, stripe_checkout_session_id, created_at) VALUES
       ('checkout_completed', 'cs_test_journeyone001', '2026-11-20T15:05:00Z'),
       ('checkout_completed', 'cs_test_journeyone001', '2026-11-20T15:06:00Z')`,
    );
    await db.query(
      `INSERT INTO public.commercial_amount_facts VALUES ('ch_1', 'ch_1', 'cs_test_journeyone001', 'charge', 4900, 'usd', '2026-11-20T15:05:00Z', 'stripe_amount_ledger')`,
    );

    // J2: unknown source, no milestones. Stays in the denominator.
    const j2 = uuid();
    await record({ journey: j2, session: uuid(), source: 'unknown' });
    await backdate(j2, '2026-11-03T15:00:00Z');

    // J3: email, purchase 32 days after first touch: outside the window.
    const j3 = uuid();
    await record({ journey: j3, session: uuid(), source: 'email' });
    await linkCheckout(j3, 'cs_test_journeythree1');
    await backdate(j3, '2026-11-04T15:00:00Z');
    await db.query(
      `INSERT INTO public.stripe_offer_instances (offer_key, status, stripe_checkout_session_id, created_at) VALUES ('fd-program', 'pending', 'cs_test_journeythree1', '2026-12-06T15:00:00Z')`,
    );

    // J4: direct first touch, returns through social, completes an assessment.
    const j4 = uuid();
    await record({ journey: j4, session: uuid(), source: 'direct' });
    await record({ journey: j4, session: uuid(), source: 'social', type: 'assessment_link', route: 'assessment', assessmentSessionId: 'sess-abc12345' });
    await backdate(j4, '2026-11-05T15:00:00Z');
    await db.query(`INSERT INTO public.assessment_sessions VALUES ('sess-abc12345', 'completed', '2026-11-05T15:01:00Z', '2026-11-05T15:20:00Z')`);

    // J5: linked checkout with no purchase row: reported as unmatched, never counted.
    const j5 = uuid();
    await record({ journey: j5, session: uuid(), source: 'referral' });
    await linkCheckout(j5, 'cs_test_unmatched0001');
    await backdate(j5, '2026-11-06T15:00:00Z');

    // J6: first touch after the period.
    const j6 = uuid();
    await record({ journey: j6, session: uuid(), source: 'organic' });
    await backdate(j6, '2026-11-30T15:00:00Z');

    // J7: immature cohort (window ends after as-of) with an early completion.
    const j7 = uuid();
    await record({ journey: j7, session: uuid(), source: 'paid' });
    await linkCheckout(j7, 'cs_test_immature00001');
    await backdate(j7, '2026-12-01T15:00:00Z');
    await db.query(
      `INSERT INTO public.stripe_offer_instances (offer_key, status, stripe_checkout_session_id, created_at) VALUES ('fd-program', 'pending', 'cs_test_immature00001', '2026-12-02T15:00:00Z')`,
    );
    await db.query(
      `INSERT INTO public.checkout_events (event_type, stripe_checkout_session_id, created_at) VALUES ('checkout_completed', 'cs_test_immature00001', '2026-12-02T15:05:00Z')`,
    );

    // Probe traffic in the period, and a purchase in the period from a buyer with no consented journey.
    const probe = uuid();
    await record({ journey: probe, session: uuid(), trafficClass: 'probe' });
    await backdate(probe, '2026-11-06T15:00:00Z');
    await db.query(
      `INSERT INTO public.stripe_offer_instances (offer_key, status, stripe_checkout_session_id, created_at) VALUES ('fd-program', 'pending', 'cs_test_noconsent0001', '2026-11-10T15:00:00Z')`,
    );

    // Production writes a checkout link right after the Stripe session exists.
    await db.query(`
      UPDATE public.marketing_journey_links l SET linked_at = o.created_at
      FROM public.stripe_offer_instances o
      WHERE l.link_kind = 'checkout' AND l.ref_digest = sha256(convert_to(o.stripe_checkout_session_id, 'UTF8'))`);

    const r = await report(PERIOD.from, PERIOD.to);
    expect(r.cohort).toEqual({
      journeys: 5,
      mature: 5,
      immature: 0,
      returning: 1,
      assisted: 1,
      mature_outcomes: {
        assessment_started: 1,
        assessment_completed: 1,
        checkout_started: 1,
        checkout_completed: 1,
        paid_verified: 1,
        checkout_completed_direct: 1,
        checkout_completed_assisted: 0,
      },
      immature_outcomes_so_far: {
        assessment_started: 0,
        assessment_completed: 0,
        checkout_started: 0,
        checkout_completed: 0,
        paid_verified: 0,
      },
    });
    const bySource = r.breakdowns.filter((row: { dimension: string }) => row.dimension === 'source');
    expect(bySource.map((row: { key: string; journeys: number }) => [row.key, row.journeys])).toEqual([
      ['direct', 1], ['email', 1], ['organic', 1], ['referral', 1], ['unknown', 1],
    ]);
    expect(r.activity.page_views).toBe(5);
    expect(r.activity.cta_clicks).toBe(1);
    expect(r.activity.sessions).toBe(5);
    expect(r.activity.by_landing).toEqual([{ key: 'gut-reset', page_views: 1, cta_clicks: 1, sessions: 1 }]);
    expect(r.coverage).toEqual({
      purchases_started_in_period: 1,
      purchases_linked_to_journey: 0,
      unmatched_checkout_links: 1,
      unmatched_assessment_links: 0,
    });
    expect(r.excluded_probe_events).toBe(1);
    expect(JSON.stringify(r)).not.toMatch(/cs_test_|sess-abc|[0-9a-f]{8}-[0-9a-f]{4}-4/);

    const late = await report('2026-11-16', '2026-12-07');
    expect(late.cohort.journeys).toBe(2);
    expect(late.cohort.mature).toBe(0);
    expect(late.cohort.immature).toBe(2);
    expect(late.cohort.immature_outcomes_so_far.checkout_completed).toBe(1);
    expect(late.cohort.mature_outcomes.checkout_completed).toBe(0);
    expect(late.completion_activity.checkout_completed).toBe(2);
    expect(late.completion_activity.by_first_source).toEqual([
      { key: 'organic', checkout_completed: 1 },
      { key: 'paid', checkout_completed: 1 },
    ]);

    const landing = await report(PERIOD.from, PERIOD.to, { landing: 'gut-reset' });
    expect(landing.cohort.journeys).toBe(1);
    expect(landing.cohort.mature_outcomes.paid_verified).toBe(1);
    const cash = await db.query(
      `SELECT count(*)::int AS n, coalesce(sum(amount_cents),0)::int AS cents
       FROM public.commercial_amount_facts
       WHERE kind = 'charge' AND checkout_session_id = 'cs_test_journeyone001'`,
    );
    expect(cash.rows[0]).toEqual({ n: 1, cents: 4900 });
    await db.query(
      `INSERT INTO public.commercial_amount_facts VALUES
         ('ch_1', 'ch_1', 'cs_test_other_session', 'charge', 4900, 'usd', '2026-11-20T15:05:00Z', 'stripe_amount_ledger')
       ON CONFLICT (id) DO NOTHING`,
    );
    const stillOnce = await db.query(
      `SELECT count(*)::int AS n, coalesce(sum(amount_cents),0)::int AS cents, max(checkout_session_id) AS session
       FROM public.commercial_amount_facts WHERE id = 'ch_1'`,
    );
    expect(stillOnce.rows[0]).toEqual({ n: 1, cents: 4900, session: 'cs_test_journeyone001' });
    const otherOffer = await report(PERIOD.from, PERIOD.to, { offer: 'fd-other' });
    expect(otherOffer.cohort.mature_outcomes.checkout_started).toBe(0);
  });

  test('a reused or pre-journey assessment session is never credited to a later journey', async () => {
    await db.query(`INSERT INTO public.assessment_sessions VALUES
      ('sess-reused0001', 'completed', '2026-10-10T15:02:00Z', '2026-10-10T15:30:00Z'),
      ('sess-oldsess001', 'completed', '2026-09-01T15:00:00Z', '2026-10-11T16:10:00Z')`);
    const first = uuid();
    await record({ journey: first, session: uuid(), type: 'assessment_link', route: 'assessment', assessmentSessionId: 'sess-reused0001' });
    await backdate(first, '2026-10-10T15:00:00Z');
    const relinked = uuid();
    await record({ journey: relinked, session: uuid(), type: 'assessment_link', route: 'assessment', assessmentSessionId: 'sess-reused0001' });
    await backdate(relinked, '2026-10-11T15:00:00Z');
    const preJourney = uuid();
    await record({ journey: preJourney, session: uuid(), type: 'assessment_link', route: 'assessment', assessmentSessionId: 'sess-oldsess001' });
    await backdate(preJourney, '2026-10-11T16:00:00Z');

    const r = await report('2026-10-10', '2026-10-12');
    expect(r.cohort.journeys).toBe(3);
    expect(r.cohort.mature_outcomes.assessment_started).toBe(1);
    expect(r.cohort.mature_outcomes.assessment_completed).toBe(1);
  });

  test('an offer filter uses the offer landing cohort, and filtered completion activity counts linked completions only', async () => {
    const onOffer = uuid();
    await record({ journey: onOffer, session: uuid(), route: 'start', landing: 'gut-reset', source: 'organic' });
    expect(await linkCheckout(onOffer, 'cs_test_offercohort01')).toBe('linked');
    await backdate(onOffer, '2026-10-20T15:00:00Z');
    const elsewhere = uuid();
    await record({ journey: elsewhere, session: uuid(), source: 'email' });
    expect(await linkCheckout(elsewhere, 'cs_test_offeroutside1')).toBe('linked');
    await backdate(elsewhere, '2026-10-20T16:00:00Z');
    await db.query(
      `INSERT INTO public.stripe_offer_instances (offer_key, status, stripe_checkout_session_id, created_at) VALUES
       ('fd-program', 'pending', 'cs_test_offercohort01', '2026-10-21T15:00:00Z'),
       ('fd-program', 'pending', 'cs_test_offeroutside1', '2026-10-21T16:00:00Z'),
       ('fd-program', 'pending', 'cs_test_offerunlinked', '2026-10-21T17:00:00Z')`,
    );
    await db.query(
      `INSERT INTO public.checkout_events (event_type, stripe_checkout_session_id, created_at) VALUES
       ('checkout_completed', 'cs_test_offercohort01', '2026-10-21T15:05:00Z'),
       ('checkout_completed', 'cs_test_offeroutside1', '2026-10-21T16:05:00Z'),
       ('checkout_completed', 'cs_test_offerunlinked', '2026-10-21T17:05:00Z')`,
    );
    await db.query(`
      UPDATE public.marketing_journey_links l SET linked_at = o.created_at
      FROM public.stripe_offer_instances o
      WHERE l.link_kind = 'checkout' AND l.ref_digest = sha256(convert_to(o.stripe_checkout_session_id, 'UTF8'))`);

    const all = await report('2026-10-20', '2026-10-22');
    expect(all.cohort.journeys).toBe(2);
    expect(all.offer_scope).toBeNull();
    expect(all.completion_activity).toMatchObject({ scope: 'all', checkout_completed: 3, linked: 2, unlinked: 1 });

    const offer = await report('2026-10-20', '2026-10-22', { offer: 'fd-program' });
    expect(offer.cohort.journeys).toBe(1);
    expect(offer.cohort.mature_outcomes.checkout_completed).toBe(1);
    expect(offer.offer_scope).toEqual({ cohort_basis: 'first_landing_offer', mature_checkout_completed_outside_cohort: 1 });

    const email = await report('2026-10-20', '2026-10-22', { source: 'email' });
    expect(email.completion_activity).toMatchObject({ scope: 'linked_matching_filters', checkout_completed: 1, linked: 1, unlinked: null });
    expect(email.completion_activity.by_first_source).toEqual([{ key: 'email', checkout_completed: 1 }]);
  });

  test('a future as-of is clamped to now, so immature cohorts never enter rates', async () => {
    const r = await report('2026-11-16', '2026-12-07', { asOf: '2027-06-01T00:00:00Z' });
    expect(r.cohort.immature).toBeGreaterThanOrEqual(1);
    expect(r.cohort.immature_outcomes_so_far.checkout_completed).toBe(1);
  });

  test('the report refuses an unbounded period', async () => {
    await expect(report('2024-01-01', '2026-12-07')).rejects.toThrow(/bounded period/);
  });

  test('a 30-day report over 20k journeys and 80k events stays bounded and uses the time indexes', async () => {
    await db.query(`
      INSERT INTO public.marketing_journeys (journey_id, started_at, first_route_key, first_source, first_channel, first_referrer_category, traffic_class)
      SELECT gen_random_uuid(), timestamptz '2026-06-01T12:00:00Z' + (g % 120) * interval '1 day', 'home',
             (ARRAY['organic','direct','email','social','unknown'])[1 + g % 5], 'web', 'none', 'visitor'
      FROM generate_series(1, 20000) g`);
    await db.query(`
      INSERT INTO public.marketing_events (event_id, journey_id, session_id, event_type, route_key, source, channel, referrer_category, traffic_class, received_at)
      SELECT gen_random_uuid(), j.journey_id, gen_random_uuid(), 'page_view', 'home', j.first_source, 'web', 'none', 'visitor',
             j.started_at + (k * interval '2 hours')
      FROM public.marketing_journeys j CROSS JOIN generate_series(0, 3) k
      WHERE j.started_at >= '2026-06-01' AND j.started_at < '2026-10-01'`);
    await db.query(`
      INSERT INTO public.marketing_journey_links (journey_id, link_kind, ref_digest, linked_at)
      SELECT j.journey_id, 'checkout', sha256(convert_to('cs_test_volume' || row_number() OVER (), 'UTF8')), j.started_at
      FROM public.marketing_journeys j WHERE j.started_at >= '2026-06-01' AND j.started_at < '2026-10-01' AND random() < 0.05`);
    await db.query('ANALYZE public.marketing_journeys; ANALYZE public.marketing_events; ANALYZE public.marketing_journey_links');

    const started = Date.now();
    const r = await report('2026-07-01', '2026-07-30');
    const elapsed = Date.now() - started;
    expect(r.cohort.journeys).toBeGreaterThan(4000);
    expect(elapsed).toBeLessThan(5000);

    const plan = await db.query(`EXPLAIN (FORMAT JSON) SELECT count(*) FROM public.marketing_events e
      WHERE e.received_at >= '2026-07-01' AND e.received_at < '2026-07-31' AND e.traffic_class = 'visitor'`);
    const planText = JSON.stringify(plan.rows[0]['QUERY PLAN']);
    expect(planText).toMatch(/marketing_events_received_idx/);
    const journeyPlan = await db.query(`EXPLAIN (FORMAT JSON) SELECT count(*) FROM public.marketing_journeys j
      WHERE j.started_at >= '2026-07-01' AND j.started_at < '2026-07-31'`);
    expect(JSON.stringify(journeyPlan.rows[0]['QUERY PLAN'])).toMatch(/marketing_journeys_started_idx/);
    console.log(`marketing report over 30 days: ${elapsed} ms, ${r.cohort.journeys} journeys, ${r.activity.page_views} page views`);
  });

  test('purge rolls old raw rows into day-level counts and deletes them', async () => {
    const old = uuid();
    await record({ journey: old, session: uuid(), source: 'organic' });
    await db.query("UPDATE public.marketing_journeys SET started_at = now() - interval '120 days' WHERE journey_id = $1", [old]);
    await db.query("UPDATE public.marketing_events SET received_at = now() - interval '120 days' WHERE journey_id = $1", [old]);
    await expect(db.query('SELECT public.purge_marketing_raw(30)')).rejects.toThrow(/retention/);
    const result = await db.query('SELECT public.purge_marketing_raw(90) AS r');
    expect(result.rows[0].r.deleted_journeys).toBeGreaterThanOrEqual(1);
    const left = await db.query('SELECT count(*)::int AS n FROM public.marketing_journeys WHERE journey_id = $1', [old]);
    expect(left.rows[0].n).toBe(0);
    const rolled = await db.query('SELECT sum(journeys)::int AS n FROM public.marketing_cohort_rollups');
    expect(rolled.rows[0].n).toBeGreaterThanOrEqual(1);

    const purged = await report('2026-07-01', '2026-07-30');
    expect(purged.history).toMatchObject({ cohort_complete: false, activity_complete: false });
    expect(purged.history.raw_retained_from_day).toBe(result.rows[0].r.cutoff_day);
    const retained = await report('2026-10-20', '2026-10-22');
    expect(retained.history).toMatchObject({ cohort_complete: true, activity_complete: true });
    expect(retained.cohort.journeys).toBe(2);
  });

  test('the reconciliation drops a replayed eventless journey and keeps concurrent legitimate writes', async () => {
    await applySqlFile(db, RECONCILE);
    const call = `SELECT public.record_marketing_event($1,$2,$3,'page_view','home',NULL,NULL,'direct','web',NULL,'none','visitor',NULL,$4) AS r`;
    const present = async (ids: string[]) => {
      const result = await db.query(
        `SELECT j.journey_id::text AS journey_id, count(e.event_id)::int AS events
         FROM public.marketing_journeys j
         LEFT JOIN public.marketing_events e ON e.journey_id = j.journey_id
         WHERE j.journey_id = ANY($1::uuid[])
         GROUP BY j.journey_id`,
        [ids],
      );
      return result.rows;
    };

    const event = uuid();
    const original = uuid();
    const replay = uuid();
    const session = uuid();
    const stored = await db.query(call, [event, original, session, true]);
    const duplicate = await db.query(call, [event, replay, session, true]);
    expect(stored.rows[0].r.status).toBe('stored');
    expect(stored.rows[0].r.journey_discarded ?? false).toBe(false);
    expect(duplicate.rows[0].r).toMatchObject({ status: 'duplicate', journey_discarded: true });
    expect(await present([original, replay])).toEqual([{ journey_id: original, events: 1 }]);

    const again = await db.query(call, [event, original, session, false]);
    expect(again.rows[0].r).toMatchObject({ status: 'duplicate' });
    expect(again.rows[0].r.journey_discarded ?? null).toBeNull();
    expect(await present([original])).toEqual([{ journey_id: original, events: 1 }]);

    const left = await cluster.connect();
    const right = await cluster.connect();
    try {
      await left.query('SET ROLE service_role');
      await right.query('SET ROLE service_role');
      const shared = uuid();
      const firstJourney = uuid();
      const secondJourney = uuid();
      const raced = await Promise.all([
        left.query(call, [shared, firstJourney, uuid(), true]),
        right.query(call, [shared, secondJourney, uuid(), true]),
      ]);
      const statuses = raced.map((result) => result.rows[0].r.status).sort();
      expect(statuses).toEqual(['duplicate', 'stored']);
      const rows = await present([firstJourney, secondJourney]);
      expect(rows).toHaveLength(1);
      expect(rows[0].events).toBe(1);

      const journey = uuid();
      const paired = await Promise.all([
        left.query(call, [uuid(), journey, uuid(), true]),
        right.query(call, [uuid(), journey, uuid(), true]),
      ]);
      expect(paired.map((result) => result.rows[0].r.status).sort()).toEqual(['stored', 'stored']);
      expect(await present([journey])).toEqual([{ journey_id: journey, events: 2 }]);
    } finally {
      await left.end();
      await right.end();
    }

    const kept = uuid();
    const keptEvent = uuid();
    expect((await db.query(call, [keptEvent, kept, uuid(), true])).rows[0].r.status).toBe('stored');
    await applySqlFile(db, RECONCILE_ROLLBACK);
    const regressed = uuid();
    await db.query(call, [keptEvent, regressed, uuid(), true]);
    expect((await present([kept, regressed])).sort((a, b) => a.journey_id.localeCompare(b.journey_id))).toEqual(
      [
        { journey_id: kept, events: 1 },
        { journey_id: regressed, events: 0 },
      ].sort((a, b) => a.journey_id.localeCompare(b.journey_id)),
    );
    await applySqlFile(db, RECONCILE);
    await db.query('DELETE FROM public.marketing_journeys WHERE journey_id = $1', [regressed]);
  });

  test('captured cents stay outside the unchanged 30-day acquired-customer count', async () => {
    await expect(asRole('commercial_runtime', () => db.query(
      `SELECT public.marketing_measured_report('2026-08-01'::date, '2026-08-01'::date, NULL, NULL, NULL, NULL, NULL, 31, '2026-12-07T18:00:00Z'::timestamptz)`,
    ))).rejects.toThrow(/window must be 1 to 30/);

    const start = '2026-08-01T12:00:00Z';
    async function payer(session: string, when: string, cents: number, source: string): Promise<void> {
      const journey = uuid();
      await record({ journey, session: uuid(), source });
      expect(await linkCheckout(journey, session)).toBe('linked');
      await backdate(journey, start);
      await db.query(
        `INSERT INTO public.stripe_offer_instances (offer_key, status, stripe_checkout_session_id, created_at)
         VALUES ('fd-program', 'active', $1, $2)`,
        [session, start],
      );
      await db.query(
        `INSERT INTO public.checkout_events (event_type, stripe_checkout_session_id, created_at)
         VALUES ('checkout_completed', $1, $2)`,
        [session, start],
      );
      await db.query(
        `INSERT INTO public.commercial_amount_facts
         VALUES ($1, $1, $2, 'charge', $3, 'usd', $4, 'stripe_amount_ledger')`,
        [`ch_${session}`, session, cents, when],
      );
    }

    await payer('cs_test_covinside0001', '2026-08-30T12:00:00Z', 4900, 'organic');
    await payer('cs_test_covinside0002', '2026-08-10T12:00:00Z', 2500, 'email');
    await payer('cs_test_covboundary01', '2026-08-31T12:00:00Z', 4900, 'direct');
    await payer('cs_test_covoutside001', '2026-09-01T12:00:00Z', 4900, 'organic');
    await db.query(
      `INSERT INTO public.commercial_amount_facts
       VALUES ('ch_cov_same_session', 'ch_cov_same_session', 'cs_test_covinside0001', 'charge', 100, 'usd', '2026-08-20T12:00:00Z', 'stripe_amount_ledger')`,
    );
    await db.query(
      `INSERT INTO public.commercial_amount_facts
       VALUES ('ch_cs_test_covinside0001', 'ch_cs_test_covinside0001', 'cs_test_covother00001', 'charge', 1, 'usd', '2026-08-10T12:00:00Z', 'stripe_amount_ledger')
       ON CONFLICT (id) DO NOTHING`,
    );
    await db.query(
      `INSERT INTO public.stripe_offer_instances (offer_key, status, stripe_checkout_session_id, created_at)
       VALUES ('fd-program', 'active', 'cs_test_covnoconsent', $1)`,
      [start],
    );
    await db.query(
      `INSERT INTO public.commercial_amount_facts
       VALUES ('ch_cov_noconsent', 'ch_cov_noconsent', 'cs_test_covnoconsent', 'charge', 4900, 'usd', '2026-08-20T12:00:00Z', 'stripe_amount_ledger')`,
    );
    await db.query(
      `INSERT INTO public.commercial_amount_facts
       VALUES ('ch_cov_renewal', 'ch_cov_renewal', NULL, 'charge', 4900, 'usd', '2026-09-15T12:00:00Z', 'stripe_amount_ledger')`,
    );

    const measured = await report('2026-08-01', '2026-08-01');
    expect(measured.cohort.journeys).toBe(4);
    expect(measured.cohort.mature_outcomes.paid_verified).toBe(2);
    expect(JSON.stringify(measured)).not.toMatch(/cs_test_cov|ch_cov/);
    const kept = await db.query(
      `SELECT amount_cents, checkout_session_id FROM public.commercial_amount_facts WHERE id = 'ch_cs_test_covinside0001'`,
    );
    expect(kept.rows[0]).toEqual({ amount_cents: 4900, checkout_session_id: 'cs_test_covinside0001' });
    const cash = await db.query(
      `SELECT
         coalesce(sum(amount_cents) FILTER (WHERE checkout_session_id IS NOT NULL), 0)::int AS linked_cents,
         coalesce(sum(amount_cents) FILTER (WHERE checkout_session_id IS NULL), 0)::int AS renewal_cents,
         count(DISTINCT checkout_session_id)::int AS linked_checkouts
       FROM public.commercial_amount_facts
       WHERE id = ANY($1::text[])`,
      [[
        'ch_cs_test_covinside0001', 'ch_cs_test_covinside0002', 'ch_cs_test_covboundary01', 'ch_cs_test_covoutside001',
        'ch_cov_same_session', 'ch_cov_noconsent', 'ch_cov_renewal',
      ]],
    );
    expect(cash.rows[0]).toEqual({ linked_cents: 22200, renewal_cents: 4900, linked_checkouts: 5 });
  });

  test('013 classifies new cash, leaves legacy rows unknown, and does not report a person count', async () => {
    const before = await db.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'commercial_amount_facts' AND column_name = 'payment_role'`,
    );
    expect(before.rows).toHaveLength(0);
    await db.query("SELECT set_config('commercial.expected_project_ref', 'tssvlflebugqhtogqdfs', false)");
    expect(await applyExpectingRefusal(ROLE)).toMatch(/refuses production/);
    expect(await applyExpectingRefusal(ROLE_ROLLBACK)).toMatch(/refuses production/);
    await db.query("SELECT set_config('commercial.expected_project_ref', 'ymdhsvuaixiwhlioiree', false)");
    expect(await applyExpectingRefusal(ROLE)).toMatch(/unexpected project ref/);
    await db.query("SELECT set_config('commercial.expected_project_ref', 'disposable_local', false)");
    await applySqlFile(db, ROLE);
    await applySqlFile(db, ROLE);
    const legacy = await db.query(`SELECT payment_role FROM public.commercial_amount_facts WHERE id = 'ch_cov_renewal'`);
    expect(legacy.rows[0].payment_role).toBeNull();
    await db.query(
      `INSERT INTO public.commercial_amount_facts
       (id, stripe_object_id, checkout_session_id, kind, amount_cents, currency, occurred_at, source, payment_role)
       VALUES ('ch_role_initial', 'ch_role_initial', 'cs_test_roleinitial', 'charge', 12999, 'usd', '2026-08-02T12:00:00Z', 'stripe_amount_ledger', 'subscription_initial')`,
    );
    await db.query(
      `INSERT INTO public.commercial_amount_facts
       (id, stripe_object_id, checkout_session_id, kind, amount_cents, currency, occurred_at, source, payment_role)
       VALUES ('ch_role_renewal', 'ch_role_renewal', NULL, 'charge', 12999, 'usd', '2027-08-02T12:00:00Z', 'stripe_amount_ledger', 'subscription_renewal')`,
    );
    await expect(db.query(
      `INSERT INTO public.commercial_amount_facts
       (id, stripe_object_id, checkout_session_id, kind, amount_cents, currency, occurred_at, source, payment_role)
       VALUES ('ch_role_bad', 'ch_role_bad', 'cs_test_rolebad', 'charge', 100, 'usd', '2026-08-02T12:00:00Z', 'stripe_amount_ledger', 'subscription_renewal')`,
    )).rejects.toThrow(/payment_role/);
    await db.query('GRANT SELECT ON public.commercial_amount_facts TO commercial_runtime');
    await db.query('SET ROLE anon');
    await expect(db.query('SELECT public.commercial_observed_cash_summary()')).rejects.toThrow(/permission denied/);
    await db.query('RESET ROLE');
    await db.query('SET ROLE authenticated');
    await expect(db.query('SELECT public.commercial_observed_cash_summary()')).rejects.toThrow(/permission denied/);
    await db.query('RESET ROLE');
    await db.query('SET ROLE commercial_runtime');
    const summary = await db.query('SELECT public.commercial_observed_cash_summary() AS report');
    await db.query('RESET ROLE');
    const cash = summary.rows[0].report;
    expect(cash.distinct_paying_persons).toBe('unavailable');
    expect(cash.trial_to_paid_outside_acquisition_window).toBe('unavailable');
    expect(cash.not_total_business_revenue).toBe(true);
    expect(cash.subscription_initial_cents).toBe(12999);
    expect(cash.subscription_renewal_cents).toBe(12999);
    expect(cash.unknown_legacy_cents).toBeGreaterThan(0);
    expect(JSON.stringify(cash)).not.toMatch(/ch_|cs_test/);
    const paid = await report('2026-08-01', '2026-08-01');
    expect(paid.cohort.mature_outcomes.paid_verified).toBe(2);
    await applySqlFile(db, ROLE_ROLLBACK);
    const kept = await db.query(
      `SELECT amount_cents, checkout_session_id FROM public.commercial_amount_facts WHERE id = 'ch_role_initial'`,
    );
    expect(kept.rows[0]).toEqual({ amount_cents: 12999, checkout_session_id: 'cs_test_roleinitial' });
    const dropped = await db.query(
      `SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'commercial_amount_facts' AND column_name = 'payment_role'`,
    );
    expect(dropped.rows).toHaveLength(0);
    await applySqlFile(db, ROLE);
    const restored = await db.query(`SELECT payment_role FROM public.commercial_amount_facts WHERE id = 'ch_cov_renewal'`);
    expect(restored.rows[0].payment_role).toBeNull();
  });
});
