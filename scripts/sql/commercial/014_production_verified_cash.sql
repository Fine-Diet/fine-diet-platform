-- Additive production verified cash and reporting.
BEGIN;

-- Set commercial.expected_project_ref on a connection independently verified
-- against the production project. The production-only migration records below
-- also rule out the existing staging and disposable databases.
DO $guard$
BEGIN
  IF current_setting('commercial.expected_project_ref', true) IS DISTINCT FROM 'tssvlflebugqhtogqdfs'
     OR current_database() <> 'postgres'
     OR to_regclass('supabase_migrations.schema_migrations') IS NULL THEN
    RAISE EXCEPTION '014 requires an explicitly verified Fine Diet production connection';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
    WHERE version = '20261208214227' AND name = '013_marketing_measurement_production'
  ) OR NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations
    WHERE version = '20261208214243' AND name = '013_reconcile_duplicate_event_journey_production'
  ) THEN
    RAISE EXCEPTION '014 requires the production marketing migration baseline';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid = 'public.commercial_amount_facts'::regclass AND relrowsecurity
  ) OR NOT has_table_privilege('commercial_runtime', 'public.commercial_amount_facts', 'SELECT')
    OR NOT has_table_privilege('commercial_runtime', 'public.commercial_amount_facts', 'INSERT')
    OR NOT has_table_privilege('commercial_runtime', 'public.commercial_amount_facts', 'UPDATE')
    OR has_table_privilege('service_role', 'public.commercial_amount_facts', 'INSERT') THEN
    RAISE EXCEPTION '014 requires the existing restricted ledger permissions and RLS';
  END IF;
END
$guard$;

DO $baseline$
BEGIN
  IF md5((SELECT prosrc FROM pg_proc WHERE oid = 'public.marketing_journey_outcomes(timestamptz,timestamptz,integer,timestamptz,text)'::regprocedure))
       NOT IN ('56b9f7d1e87732fc9ea72b57ab9485a1', 'd6b5ffa5e6760996e1fd757420292383')
     OR md5((SELECT prosrc FROM pg_proc WHERE oid = 'public.marketing_measured_report(date,date,text,text,text,text,text,integer,timestamptz)'::regprocedure))
       <> '08f75d00432d5a18fc869d095c27bb68' THEN
    RAISE EXCEPTION '014 requires the reviewed production reporting functions';
  END IF;
END
$baseline$;

ALTER TABLE public.commercial_amount_facts
  ADD COLUMN IF NOT EXISTS payment_role TEXT;

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'commercial_amount_facts_payment_role_check'
      AND conrelid = 'public.commercial_amount_facts'::regclass
  ) THEN
    ALTER TABLE public.commercial_amount_facts
      ADD CONSTRAINT commercial_amount_facts_payment_role_check
      CHECK (
        payment_role IS NULL
        OR (
          kind = 'charge'
          AND source = 'stripe_amount_ledger'
          AND (
            (
              payment_role IN ('checkout_payment', 'subscription_initial', 'subscription_first_after_trial')
              AND checkout_session_id IS NOT NULL
            )
            OR (payment_role = 'subscription_renewal' AND checkout_session_id IS NULL)
          )
        )
      );
  END IF;
END
$constraint$;

COMMENT ON COLUMN public.commercial_amount_facts.payment_role IS
  'Null means unknown legacy cash. First roles require the original checkout. Renewal cash has no checkout session and is not a second acquisition.';

CREATE OR REPLACE FUNCTION public.marketing_journey_outcomes(
  p_lo TIMESTAMPTZ,
  p_hi TIMESTAMPTZ,
  p_window_days INTEGER,
  p_as_of TIMESTAMPTZ,
  p_offer_key TEXT
)
RETURNS TABLE (
  journey_id UUID,
  started_at TIMESTAMPTZ,
  cohort_day DATE,
  first_source TEXT,
  first_channel TEXT,
  first_campaign_key TEXT,
  first_landing_key TEXT,
  first_offer_key TEXT,
  mature BOOLEAN,
  sessions INTEGER,
  distinct_sources INTEGER,
  assessment_started BOOLEAN,
  assessment_completed BOOLEAN,
  checkout_started BOOLEAN,
  checkout_completed BOOLEAN,
  paid_verified BOOLEAN
)
LANGUAGE sql
STABLE
SET search_path = pg_catalog, pg_temp
AS $fn$
  WITH cohort AS (
    SELECT j.*,
           j.started_at + make_interval(hours => 24 * p_window_days) AS window_end,
           LEAST(j.started_at + make_interval(hours => 24 * p_window_days), p_as_of) AS horizon
    FROM public.marketing_journeys j
    WHERE j.traffic_class = 'visitor'
      AND j.started_at >= p_lo
      AND j.started_at < p_hi
      AND j.started_at <= p_as_of
  ),
  -- A source row counts for the earliest visitor journey that linked it, so a
  -- reused assessment session id or a relinked checkout is never counted twice.
  links AS (
    SELECT l.journey_id, l.link_kind, l.ref_digest
    FROM public.marketing_journey_links l
    JOIN cohort c ON c.journey_id = l.journey_id
    WHERE l.linked_at < c.horizon
      AND NOT EXISTS (
        SELECT 1 FROM public.marketing_journey_links prior
        JOIN public.marketing_journeys pj ON pj.journey_id = prior.journey_id AND pj.traffic_class = 'visitor'
        WHERE prior.link_kind = l.link_kind
          AND prior.ref_digest = l.ref_digest
          AND (prior.linked_at, prior.journey_id) < (l.linked_at, l.journey_id)
      )
  ),
  asmt AS (
    SELECT sha256(convert_to(s.session_id::text, 'UTF8')) AS d, s.started_at, s.status, s.updated_at
    FROM public.assessment_sessions s
    WHERE s.started_at >= p_lo - interval '1 day'
      AND s.started_at < p_hi + make_interval(hours => 24 * p_window_days)
  ),
  purchase AS (
    SELECT sha256(convert_to(o.stripe_checkout_session_id, 'UTF8')) AS d, min(o.created_at) AS created_at
    FROM public.stripe_offer_instances o
    WHERE o.stripe_checkout_session_id IS NOT NULL
      AND o.created_at >= p_lo
      AND o.created_at < p_hi + make_interval(hours => 24 * p_window_days)
      AND (p_offer_key IS NULL OR o.offer_key = p_offer_key)
    GROUP BY 1
  ),
  completed AS (
    SELECT sha256(convert_to(ce.stripe_checkout_session_id, 'UTF8')) AS d, min(ce.created_at) AS completed_at
    FROM public.checkout_events ce
    WHERE ce.event_type = 'checkout_completed'
      AND ce.stripe_checkout_session_id IS NOT NULL
      AND ce.created_at >= p_lo
      AND ce.created_at < p_hi + make_interval(hours => 24 * p_window_days)
    GROUP BY 1
  ),
  paid AS (
    SELECT sha256(convert_to(f.checkout_session_id, 'UTF8')) AS d, min(f.occurred_at) AS paid_at
    FROM public.commercial_amount_facts f
    WHERE f.kind = 'charge'
      AND f.source = 'stripe_amount_ledger'
      AND f.payment_role IN ('checkout_payment', 'subscription_initial', 'subscription_first_after_trial')
      AND f.amount_cents > 0
      AND f.checkout_session_id IS NOT NULL
      AND f.occurred_at >= p_lo
      AND f.occurred_at < p_hi + make_interval(hours => 24 * p_window_days)
    GROUP BY 1
  ),
  touch AS (
    SELECT e.journey_id,
           count(DISTINCT e.session_id)::integer AS sessions,
           count(DISTINCT e.source)::integer AS distinct_sources
    FROM public.marketing_events e
    JOIN cohort c ON c.journey_id = e.journey_id
    WHERE e.received_at < c.horizon
    GROUP BY e.journey_id
  )
  SELECT
    c.journey_id,
    c.started_at,
    (c.started_at AT TIME ZONE 'America/Chicago')::date,
    c.first_source,
    c.first_channel,
    c.first_campaign_key,
    c.first_landing_key,
    c.first_offer_key,
    c.window_end <= p_as_of,
    COALESCE(t.sessions, 0),
    COALESCE(t.distinct_sources, 0),
    -- assessment_sessions keeps its first started_at when a session id is
    -- reused, so a session counts only if it started inside this journey
    -- (5 minutes covers the page view and session write racing at first touch).
    EXISTS (SELECT 1 FROM links l JOIN asmt a ON a.d = l.ref_digest
            WHERE l.journey_id = c.journey_id AND l.link_kind = 'assessment'
              AND a.started_at >= c.started_at - interval '5 minutes' AND a.started_at < c.horizon),
    EXISTS (SELECT 1 FROM links l JOIN asmt a ON a.d = l.ref_digest
            WHERE l.journey_id = c.journey_id AND l.link_kind = 'assessment'
              AND a.started_at >= c.started_at - interval '5 minutes' AND a.started_at < c.horizon
              AND a.status = 'completed' AND a.updated_at < c.horizon),
    EXISTS (SELECT 1 FROM links l JOIN purchase p ON p.d = l.ref_digest
            WHERE l.journey_id = c.journey_id AND l.link_kind = 'checkout' AND p.created_at < c.horizon),
    EXISTS (SELECT 1 FROM links l JOIN purchase p ON p.d = l.ref_digest JOIN completed k ON k.d = l.ref_digest
            WHERE l.journey_id = c.journey_id AND l.link_kind = 'checkout' AND k.completed_at < c.horizon),
    EXISTS (SELECT 1 FROM links l JOIN purchase p ON p.d = l.ref_digest JOIN paid y ON y.d = l.ref_digest
            WHERE l.journey_id = c.journey_id AND l.link_kind = 'checkout' AND y.paid_at >= p.created_at AND y.paid_at < c.horizon)
  FROM cohort c
  LEFT JOIN touch t ON t.journey_id = c.journey_id
$fn$;

CREATE OR REPLACE FUNCTION public.commercial_observed_cash_summary(
  p_from date,
  p_to date,
  p_as_of timestamptz
)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
  WITH captured AS (
    SELECT f.amount_cents, f.payment_role, f.checkout_session_id,
           EXISTS (
             SELECT 1
             FROM public.marketing_journey_links l
             JOIN public.marketing_journeys j ON j.journey_id = l.journey_id
             WHERE l.link_kind = 'checkout'
               AND j.traffic_class = 'visitor'
               AND l.linked_at <= f.occurred_at
               AND j.started_at <= f.occurred_at
               AND l.ref_digest = sha256(convert_to(f.checkout_session_id, 'UTF8'))
           ) AS consent_linked
    FROM public.commercial_amount_facts f
    WHERE p_to - p_from BETWEEN 0 AND 400
      AND f.kind = 'charge' AND f.source = 'stripe_amount_ledger' AND f.amount_cents > 0
      AND f.occurred_at >= (p_from::timestamp AT TIME ZONE 'America/Chicago')
      AND f.occurred_at < ((p_to + 1)::timestamp AT TIME ZONE 'America/Chicago')
      AND f.occurred_at <= LEAST(p_as_of, now())
  )
  SELECT jsonb_build_object(
    'available', count(*) > 0,
    'gross_captured_cents', sum(amount_cents),
    'first_payment_cents', coalesce(sum(amount_cents) FILTER (WHERE payment_role IN ('checkout_payment', 'subscription_initial')), 0),
    'first_after_trial_cents', coalesce(sum(amount_cents) FILTER (WHERE payment_role = 'subscription_first_after_trial'), 0),
    'renewal_cents', coalesce(sum(amount_cents) FILTER (WHERE payment_role = 'subscription_renewal'), 0),
    'unclassified_cents', coalesce(sum(amount_cents) FILTER (WHERE payment_role IS NULL), 0),
    'unclassified_rows', count(*) FILTER (WHERE payment_role IS NULL),
    'first_payment_checkouts', count(DISTINCT checkout_session_id) FILTER (
      WHERE payment_role IN ('checkout_payment', 'subscription_initial', 'subscription_first_after_trial')),
    'consent_linked_cents', coalesce(sum(amount_cents) FILTER (WHERE consent_linked), 0),
    'unlinked_cents', coalesce(sum(amount_cents) FILTER (WHERE NOT consent_linked), 0)
  )
  FROM captured;
$fn$;

REVOKE ALL ON FUNCTION public.commercial_observed_cash_summary(date,date,timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, commercial_runtime;
GRANT EXECUTE ON FUNCTION public.commercial_observed_cash_summary(date,date,timestamptz)
  TO commercial_runtime;

COMMIT;
