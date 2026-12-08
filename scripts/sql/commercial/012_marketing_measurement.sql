-- Consented first-party marketing measurement (staging).
-- Refuses production project tssvlflebugqhtogqdfs.
-- The operator must set commercial.expected_project_ref in this session to
-- kifelefcrypszqmelokc or disposable_local before running this file.
-- Additive only: creates six marketing_* tables, their functions and grants.
-- It does not alter checkout_events, assessment_sessions, stripe_offer_instances,
-- commercial_amount_facts, start_pages, or any 001-011 object.
--
-- Stored per event: server receive time, random journey and session ids,
-- an allowlisted route category, a published landing slug, an allowlisted CTA key,
-- an acquisition source/channel category, an allowlisted campaign key and a
-- referrer category. Never stored: raw URL, query, referrer, UTM text, IP,
-- user agent, user id, email, person id, assessment answers or scores.
-- Checkout and assessment links store sha256 digests, never the raw ids.
--
-- Rollback: 012_marketing_measurement_rollback.sql.

BEGIN;

DO $guard$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
  required text;
BEGIN
  IF expected IS NULL OR btrim(expected) = '' THEN
    RAISE EXCEPTION '012 requires commercial.expected_project_ref';
  END IF;
  IF expected = 'tssvlflebugqhtogqdfs' THEN
    RAISE EXCEPTION '012 refuses production project tssvlflebugqhtogqdfs';
  END IF;
  IF expected NOT IN ('kifelefcrypszqmelokc', 'disposable_local') THEN
    RAISE EXCEPTION '012 refuses unexpected project ref %', expected;
  END IF;
  IF expected = 'kifelefcrypszqmelokc' AND current_database() <> 'postgres' THEN
    RAISE EXCEPTION '012 refuses a staging database other than postgres';
  END IF;
  FOREACH required IN ARRAY ARRAY[
    'public.checkout_events',
    'public.assessment_sessions',
    'public.stripe_offer_instances',
    'public.commercial_amount_facts',
    'public.start_pages'
  ]
  LOOP
    IF to_regclass(required) IS NULL THEN
      RAISE EXCEPTION '012 requires % to exist; it does not create source tables', required;
    END IF;
  END LOOP;
  FOREACH required IN ARRAY ARRAY['commercial_runtime', 'service_role', 'anon', 'authenticated']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = required) THEN
      RAISE EXCEPTION '012 requires role %', required;
    END IF;
  END LOOP;
END
$guard$;

CREATE TABLE IF NOT EXISTS public.marketing_journeys (
  journey_id UUID PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  first_route_key TEXT NOT NULL CHECK (first_route_key IN ('home', 'start', 'assessment', 'programs', 'shop', 'other_public')),
  first_landing_key TEXT CHECK (first_landing_key IS NULL OR first_landing_key ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  first_offer_key TEXT CHECK (first_offer_key IS NULL OR length(first_offer_key) <= 120),
  first_source TEXT NOT NULL CHECK (first_source IN ('organic', 'direct', 'email', 'social', 'affiliate', 'referral', 'paid', 'unknown')),
  first_channel TEXT NOT NULL CHECK (first_channel IN ('web', 'native', 'ai_agent', 'unknown')),
  first_campaign_key TEXT CHECK (first_campaign_key IS NULL OR first_campaign_key ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  first_referrer_category TEXT NOT NULL CHECK (first_referrer_category IN ('none', 'internal', 'search', 'social', 'email', 'ai_agent', 'other')),
  traffic_class TEXT NOT NULL CHECK (traffic_class IN ('visitor', 'probe'))
);

CREATE TABLE IF NOT EXISTS public.marketing_events (
  event_id UUID PRIMARY KEY,
  journey_id UUID NOT NULL REFERENCES public.marketing_journeys (journey_id) ON DELETE CASCADE,
  session_id UUID NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('page_view', 'cta_click', 'assessment_link')),
  route_key TEXT NOT NULL CHECK (route_key IN ('home', 'start', 'assessment', 'programs', 'shop', 'other_public')),
  landing_key TEXT CHECK (landing_key IS NULL OR landing_key ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  cta_key TEXT CHECK (cta_key IS NULL OR cta_key IN ('start_trial', 'start_assessment', 'checkout', 'join_waitlist', 'newsletter', 'learn_more')),
  source TEXT NOT NULL CHECK (source IN ('organic', 'direct', 'email', 'social', 'affiliate', 'referral', 'paid', 'unknown')),
  channel TEXT NOT NULL CHECK (channel IN ('web', 'native', 'ai_agent', 'unknown')),
  campaign_key TEXT CHECK (campaign_key IS NULL OR campaign_key ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  referrer_category TEXT NOT NULL CHECK (referrer_category IN ('none', 'internal', 'search', 'social', 'email', 'ai_agent', 'other')),
  traffic_class TEXT NOT NULL CHECK (traffic_class IN ('visitor', 'probe')),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((event_type = 'cta_click') = (cta_key IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS public.marketing_journey_links (
  journey_id UUID NOT NULL REFERENCES public.marketing_journeys (journey_id) ON DELETE CASCADE,
  link_kind TEXT NOT NULL CHECK (link_kind IN ('assessment', 'checkout')),
  ref_digest BYTEA NOT NULL CHECK (octet_length(ref_digest) = 32),
  linked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (journey_id, link_kind, ref_digest)
);

CREATE TABLE IF NOT EXISTS public.marketing_daily_rollups (
  day DATE NOT NULL,
  event_type TEXT NOT NULL,
  route_key TEXT NOT NULL,
  landing_key TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,
  channel TEXT NOT NULL,
  events INTEGER NOT NULL CHECK (events >= 0),
  sessions INTEGER NOT NULL CHECK (sessions >= 0),
  PRIMARY KEY (day, event_type, route_key, landing_key, source, channel)
);

CREATE TABLE IF NOT EXISTS public.marketing_cohort_rollups (
  cohort_day DATE NOT NULL,
  first_source TEXT NOT NULL,
  first_channel TEXT NOT NULL,
  first_landing_key TEXT NOT NULL DEFAULT '',
  window_days INTEGER NOT NULL,
  journeys INTEGER NOT NULL CHECK (journeys >= 0),
  assessment_started INTEGER NOT NULL,
  assessment_completed INTEGER NOT NULL,
  checkout_started INTEGER NOT NULL,
  checkout_completed INTEGER NOT NULL,
  paid_verified INTEGER NOT NULL,
  PRIMARY KEY (cohort_day, first_source, first_channel, first_landing_key, window_days)
);

-- Raw rows before raw_retained_from have been purged into the rollups. The
-- report uses it to mark affected periods unavailable instead of empty.
CREATE TABLE IF NOT EXISTS public.marketing_measurement_state (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  raw_retained_from TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS marketing_journeys_started_idx ON public.marketing_journeys (started_at);
CREATE INDEX IF NOT EXISTS marketing_events_received_idx ON public.marketing_events (received_at);
CREATE INDEX IF NOT EXISTS marketing_events_journey_idx ON public.marketing_events (journey_id, received_at);
CREATE INDEX IF NOT EXISTS marketing_events_session_idx ON public.marketing_events (session_id, received_at);
CREATE INDEX IF NOT EXISTS marketing_links_digest_idx ON public.marketing_journey_links (link_kind, ref_digest);

ALTER TABLE public.marketing_journeys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_journey_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_daily_rollups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_cohort_rollups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_measurement_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.marketing_journeys,
  public.marketing_events,
  public.marketing_journey_links,
  public.marketing_daily_rollups,
  public.marketing_cohort_rollups,
  public.marketing_measurement_state
FROM PUBLIC, anon, authenticated, service_role, commercial_runtime;

-- Writer. Called by the server route through the service role after consent,
-- origin, payload, bot, preview and admin checks. Returns a status, never rows.
CREATE OR REPLACE FUNCTION public.record_marketing_event(
  p_event_id UUID,
  p_journey_id UUID,
  p_session_id UUID,
  p_event_type TEXT,
  p_route_key TEXT,
  p_landing_key TEXT,
  p_cta_key TEXT,
  p_source TEXT,
  p_channel TEXT,
  p_campaign_key TEXT,
  p_referrer_category TEXT,
  p_traffic_class TEXT,
  p_assessment_session_id TEXT DEFAULT NULL,
  p_create_journey BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  journey_started TIMESTAMPTZ;
  landing TEXT;
  offer TEXT;
  session_source TEXT;
  session_channel TEXT;
  session_campaign TEXT;
  session_referrer TEXT;
  inserted INTEGER;
BEGIN
  IF p_event_id IS NULL OR p_journey_id IS NULL OR p_session_id IS NULL THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;
  IF p_event_type = 'assessment_link'
     AND (p_assessment_session_id IS NULL
          OR p_assessment_session_id !~ '^[A-Za-z0-9_-]{8,100}$'
          OR p_assessment_session_id LIKE 'fd-preview-%') THEN
    RETURN jsonb_build_object('status', 'invalid');
  END IF;

  IF p_landing_key IS NOT NULL THEN
    SELECT sp.slug, sp.primary_offer_key INTO landing, offer
    FROM public.start_pages sp
    WHERE sp.slug = p_landing_key AND sp.status = 'published';
  END IF;

  SELECT j.started_at INTO journey_started
  FROM public.marketing_journeys j
  WHERE j.journey_id = p_journey_id;

  -- Only a journey id the server has just minted (under its new-journey caps)
  -- may create a row; an unknown id from a cookie is refused, never adopted.
  IF journey_started IS NULL AND p_create_journey IS NOT TRUE THEN
    RETURN jsonb_build_object('status', 'unknown_journey');
  END IF;

  IF journey_started IS NOT NULL AND journey_started <= now() - interval '30 days' THEN
    RETURN jsonb_build_object('status', 'journey_expired');
  END IF;

  IF (SELECT count(*) FROM public.marketing_events e
      WHERE e.journey_id = p_journey_id AND e.received_at > now() - interval '1 day') >= 300 THEN
    RETURN jsonb_build_object('status', 'volume_limited');
  END IF;

  SELECT e.source, e.channel, e.campaign_key, e.referrer_category
    INTO session_source, session_channel, session_campaign, session_referrer
  FROM public.marketing_events e
  WHERE e.session_id = p_session_id AND e.journey_id = p_journey_id
  ORDER BY e.received_at
  LIMIT 1;

  IF session_source IS NULL THEN
    session_source := p_source;
    session_channel := p_channel;
    session_campaign := p_campaign_key;
    session_referrer := p_referrer_category;
  END IF;

  INSERT INTO public.marketing_journeys (
    journey_id, first_route_key, first_landing_key, first_offer_key,
    first_source, first_channel, first_campaign_key, first_referrer_category, traffic_class
  ) VALUES (
    p_journey_id, p_route_key, landing, offer,
    session_source, session_channel, session_campaign, session_referrer, p_traffic_class
  )
  ON CONFLICT (journey_id) DO NOTHING;

  SELECT j.started_at INTO journey_started
  FROM public.marketing_journeys j
  WHERE j.journey_id = p_journey_id;

  INSERT INTO public.marketing_events (
    event_id, journey_id, session_id, event_type, route_key, landing_key, cta_key,
    source, channel, campaign_key, referrer_category, traffic_class
  ) VALUES (
    p_event_id, p_journey_id, p_session_id, p_event_type, p_route_key, landing, p_cta_key,
    session_source, session_channel, session_campaign, session_referrer, p_traffic_class
  )
  ON CONFLICT (event_id) DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;

  IF inserted = 1 AND p_event_type = 'assessment_link' THEN
    INSERT INTO public.marketing_journey_links (journey_id, link_kind, ref_digest)
    VALUES (p_journey_id, 'assessment', sha256(convert_to(p_assessment_session_id, 'UTF8')))
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'status', CASE WHEN inserted = 1 THEN 'stored' ELSE 'duplicate' END,
    'journey_started_at', journey_started
  );
END
$fn$;

-- Checkout link. Called by the authenticated checkout route after Stripe
-- returns a session id. Stores only the digest of that id.
CREATE OR REPLACE FUNCTION public.record_marketing_checkout_link(
  p_journey_id UUID,
  p_checkout_session_id TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  journey_started TIMESTAMPTZ;
  inserted INTEGER;
BEGIN
  IF p_journey_id IS NULL OR p_checkout_session_id IS NULL
     OR p_checkout_session_id !~ '^cs_(test|live)_[A-Za-z0-9]{8,200}$' THEN
    RETURN 'invalid';
  END IF;
  SELECT j.started_at INTO journey_started
  FROM public.marketing_journeys j
  WHERE j.journey_id = p_journey_id AND j.traffic_class = 'visitor';
  IF journey_started IS NULL THEN
    RETURN 'no_journey';
  END IF;
  IF journey_started <= now() - interval '30 days' THEN
    RETURN 'journey_expired';
  END IF;
  INSERT INTO public.marketing_journey_links (journey_id, link_kind, ref_digest)
  VALUES (p_journey_id, 'checkout', sha256(convert_to(p_checkout_session_id, 'UTF8')))
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN CASE WHEN inserted = 1 THEN 'linked' ELSE 'duplicate' END;
END
$fn$;

-- Per-journey first-touch outcomes. Internal: no role other than the owner
-- may execute it; the report and the purge call it.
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
           j.started_at + make_interval(days => p_window_days) AS window_end,
           LEAST(j.started_at + make_interval(days => p_window_days), p_as_of) AS horizon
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
      AND s.started_at < p_hi + make_interval(days => p_window_days)
  ),
  purchase AS (
    SELECT sha256(convert_to(o.stripe_checkout_session_id, 'UTF8')) AS d, min(o.created_at) AS created_at
    FROM public.stripe_offer_instances o
    WHERE o.stripe_checkout_session_id IS NOT NULL
      AND o.created_at >= p_lo
      AND o.created_at < p_hi + make_interval(days => p_window_days)
      AND (p_offer_key IS NULL OR o.offer_key = p_offer_key)
    GROUP BY 1
  ),
  completed AS (
    SELECT sha256(convert_to(ce.stripe_checkout_session_id, 'UTF8')) AS d, min(ce.created_at) AS completed_at
    FROM public.checkout_events ce
    WHERE ce.event_type = 'checkout_completed'
      AND ce.stripe_checkout_session_id IS NOT NULL
      AND ce.created_at >= p_lo
      AND ce.created_at < p_hi + make_interval(days => p_window_days)
    GROUP BY 1
  ),
  paid AS (
    SELECT sha256(convert_to(f.checkout_session_id, 'UTF8')) AS d, min(f.occurred_at) AS paid_at
    FROM public.commercial_amount_facts f
    WHERE f.kind = 'charge'
      AND f.amount_cents > 0
      AND f.checkout_session_id IS NOT NULL
      AND f.occurred_at >= p_lo
      AND f.occurred_at < p_hi + make_interval(days => p_window_days)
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
            WHERE l.journey_id = c.journey_id AND l.link_kind = 'checkout' AND y.paid_at < c.horizon)
  FROM cohort c
  LEFT JOIN touch t ON t.journey_id = c.journey_id
$fn$;

-- Aggregate-only report for commercial_runtime. Returns counts, never rows,
-- journey ids, digests or timestamps finer than a day.
CREATE OR REPLACE FUNCTION public.marketing_measured_report(
  p_from DATE,
  p_to DATE,
  p_source TEXT DEFAULT NULL,
  p_channel TEXT DEFAULT NULL,
  p_campaign_key TEXT DEFAULT NULL,
  p_landing_key TEXT DEFAULT NULL,
  p_offer_key TEXT DEFAULT NULL,
  p_window_days INTEGER DEFAULT 30,
  p_as_of TIMESTAMPTZ DEFAULT now()
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  lo TIMESTAMPTZ;
  hi TIMESTAMPTZ;
  as_of TIMESTAMPTZ := LEAST(COALESCE(p_as_of, now()), now());
  dimension_filtered BOOLEAN := p_source IS NOT NULL OR p_channel IS NOT NULL OR p_campaign_key IS NOT NULL OR p_landing_key IS NOT NULL;
  retained_from TIMESTAMPTZ;
  result JSONB;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from OR p_to - p_from > 400 THEN
    RAISE EXCEPTION 'marketing_measured_report requires a bounded period of at most 400 days';
  END IF;
  IF p_window_days IS NULL OR p_window_days < 1 OR p_window_days > 30 THEN
    RAISE EXCEPTION 'marketing_measured_report window must be 1 to 30 days';
  END IF;
  lo := (p_from::timestamp AT TIME ZONE 'America/Chicago');
  hi := ((p_to + 1)::timestamp AT TIME ZONE 'America/Chicago');

  SELECT s.raw_retained_from INTO retained_from FROM public.marketing_measurement_state s WHERE s.id = 1;

  -- With an offer filter the cohort is the journeys whose first landing page
  -- promotes that offer, and checkout milestones count that offer only.
  WITH filtered AS (
    SELECT o.*
    FROM public.marketing_journey_outcomes(lo, hi, p_window_days, as_of, p_offer_key) o
    WHERE (p_source IS NULL OR o.first_source = p_source)
      AND (p_channel IS NULL OR o.first_channel = p_channel)
      AND (p_campaign_key IS NULL OR o.first_campaign_key = p_campaign_key)
      AND (p_landing_key IS NULL OR o.first_landing_key = p_landing_key)
  ),
  outcomes AS (
    SELECT * FROM filtered WHERE p_offer_key IS NULL OR first_offer_key = p_offer_key
  ),
  activity AS (
    SELECT e.*
    FROM public.marketing_events e
    WHERE e.received_at >= lo AND e.received_at < hi AND e.received_at <= as_of
      AND e.traffic_class = 'visitor'
      AND (p_source IS NULL OR e.source = p_source)
      AND (p_channel IS NULL OR e.channel = p_channel)
      AND (p_campaign_key IS NULL OR e.campaign_key = p_campaign_key)
      AND (p_landing_key IS NULL OR e.landing_key = p_landing_key)
  ),
  linked_purchase AS (
    SELECT sha256(convert_to(o.stripe_checkout_session_id, 'UTF8')) AS d
    FROM public.stripe_offer_instances o
    WHERE o.stripe_checkout_session_id IS NOT NULL
      AND o.created_at >= lo AND o.created_at < hi AND o.created_at <= as_of
      AND (p_offer_key IS NULL OR o.offer_key = p_offer_key)
    GROUP BY 1
  ),
  completion_activity AS (
    SELECT sha256(convert_to(ce.stripe_checkout_session_id, 'UTF8')) AS d
    FROM public.checkout_events ce
    WHERE ce.event_type = 'checkout_completed'
      AND ce.stripe_checkout_session_id IS NOT NULL
      AND ce.created_at >= lo AND ce.created_at < hi AND ce.created_at <= as_of
      AND (p_offer_key IS NULL OR EXISTS (
        SELECT 1 FROM public.stripe_offer_instances o
        WHERE o.stripe_checkout_session_id = ce.stripe_checkout_session_id AND o.offer_key = p_offer_key))
    GROUP BY 1
  ),
  -- Each completion is attributed to the earliest visitor journey that linked
  -- it. With a dimension filter only linked completions can be placed, so the
  -- unlinked count is reported only for the unfiltered view.
  completion_source AS (
    SELECT ca.d, fj.first_source, fj.first_channel, fj.first_campaign_key, fj.first_landing_key, fj.journey_id IS NOT NULL AS linked
    FROM completion_activity ca
    LEFT JOIN LATERAL (
      SELECT j.journey_id, j.first_source, j.first_channel, j.first_campaign_key, j.first_landing_key
      FROM public.marketing_journey_links l
      JOIN public.marketing_journeys j ON j.journey_id = l.journey_id AND j.traffic_class = 'visitor'
      WHERE l.link_kind = 'checkout' AND l.ref_digest = ca.d
      ORDER BY l.linked_at, l.journey_id
      LIMIT 1
    ) fj ON true
  ),
  completion_scoped AS (
    SELECT * FROM completion_source
    WHERE NOT dimension_filtered
       OR (linked
           AND (p_source IS NULL OR first_source = p_source)
           AND (p_channel IS NULL OR first_channel = p_channel)
           AND (p_campaign_key IS NULL OR first_campaign_key = p_campaign_key)
           AND (p_landing_key IS NULL OR first_landing_key = p_landing_key))
  ),
  dims AS (
    SELECT 'source' AS dimension, first_source AS key, * FROM outcomes
    UNION ALL SELECT 'channel', first_channel, * FROM outcomes
    UNION ALL SELECT 'campaign', COALESCE(first_campaign_key, 'none'), * FROM outcomes
    UNION ALL SELECT 'landing', COALESCE(first_landing_key, 'none'), * FROM outcomes
  )
  SELECT jsonb_build_object(
    'available', true,
    'window_days', p_window_days,
    'as_of_day', (as_of AT TIME ZONE 'America/Chicago')::date,
    'measurement_start_day', (SELECT (min(j.started_at) AT TIME ZONE 'America/Chicago')::date FROM public.marketing_journeys j WHERE j.traffic_class = 'visitor'),
    'fresh_at_day', (SELECT (max(e.received_at) AT TIME ZONE 'America/Chicago')::date FROM public.marketing_events e WHERE e.traffic_class = 'visitor'),
    'activity', jsonb_build_object(
      'page_views', (SELECT count(*) FROM activity WHERE event_type = 'page_view'),
      'cta_clicks', (SELECT count(*) FROM activity WHERE event_type = 'cta_click'),
      'sessions', (SELECT count(DISTINCT session_id) FROM activity WHERE event_type IN ('page_view', 'cta_click')),
      'journeys', (SELECT count(DISTINCT journey_id) FROM activity WHERE event_type IN ('page_view', 'cta_click')),
      'by_route', COALESCE((SELECT jsonb_agg(r ORDER BY r->>'key') FROM (
         SELECT jsonb_build_object('key', route_key,
           'page_views', count(*) FILTER (WHERE event_type = 'page_view'),
           'sessions', count(DISTINCT session_id)) AS r
         FROM activity WHERE event_type = 'page_view' GROUP BY route_key) x), '[]'::jsonb),
      'by_landing', COALESCE((SELECT jsonb_agg(r ORDER BY r->>'key') FROM (
         SELECT jsonb_build_object('key', landing_key,
           'page_views', count(*) FILTER (WHERE event_type = 'page_view'),
           'cta_clicks', count(*) FILTER (WHERE event_type = 'cta_click'),
           'sessions', count(DISTINCT session_id)) AS r
         FROM activity WHERE landing_key IS NOT NULL AND event_type IN ('page_view', 'cta_click') GROUP BY landing_key) x), '[]'::jsonb),
      'by_cta', COALESCE((SELECT jsonb_agg(r ORDER BY r->>'key') FROM (
         SELECT jsonb_build_object('key', cta_key, 'clicks', count(*), 'sessions', count(DISTINCT session_id)) AS r
         FROM activity WHERE event_type = 'cta_click' GROUP BY cta_key) x), '[]'::jsonb),
      'by_source', COALESCE((SELECT jsonb_agg(r ORDER BY r->>'key') FROM (
         SELECT jsonb_build_object('key', source,
           'page_views', count(*) FILTER (WHERE event_type = 'page_view'),
           'sessions', count(DISTINCT session_id)) AS r
         FROM activity WHERE event_type IN ('page_view', 'cta_click') GROUP BY source) x), '[]'::jsonb),
      'by_day', COALESCE((SELECT jsonb_agg(r ORDER BY r->>'day') FROM (
         SELECT jsonb_build_object('day', (received_at AT TIME ZONE 'America/Chicago')::date,
           'page_views', count(*) FILTER (WHERE event_type = 'page_view'),
           'sessions', count(DISTINCT session_id)) AS r
         FROM activity WHERE event_type IN ('page_view', 'cta_click')
         GROUP BY (received_at AT TIME ZONE 'America/Chicago')::date) x), '[]'::jsonb)
    ),
    'cohort', (SELECT jsonb_build_object(
      'journeys', count(*),
      'mature', count(*) FILTER (WHERE mature),
      'immature', count(*) FILTER (WHERE NOT mature),
      'returning', count(*) FILTER (WHERE sessions > 1),
      'assisted', count(*) FILTER (WHERE distinct_sources > 1),
      'mature_outcomes', jsonb_build_object(
        'assessment_started', count(*) FILTER (WHERE mature AND assessment_started),
        'assessment_completed', count(*) FILTER (WHERE mature AND assessment_completed),
        'checkout_started', count(*) FILTER (WHERE mature AND checkout_started),
        'checkout_completed', count(*) FILTER (WHERE mature AND checkout_completed),
        'paid_verified', count(*) FILTER (WHERE mature AND paid_verified),
        'checkout_completed_direct', count(*) FILTER (WHERE mature AND checkout_completed AND distinct_sources <= 1),
        'checkout_completed_assisted', count(*) FILTER (WHERE mature AND checkout_completed AND distinct_sources > 1)),
      'immature_outcomes_so_far', jsonb_build_object(
        'assessment_started', count(*) FILTER (WHERE NOT mature AND assessment_started),
        'assessment_completed', count(*) FILTER (WHERE NOT mature AND assessment_completed),
        'checkout_started', count(*) FILTER (WHERE NOT mature AND checkout_started),
        'checkout_completed', count(*) FILTER (WHERE NOT mature AND checkout_completed),
        'paid_verified', count(*) FILTER (WHERE NOT mature AND paid_verified)))
      FROM outcomes),
    'breakdowns', COALESCE((SELECT jsonb_agg(r ORDER BY r->>'dimension', r->>'key') FROM (
      SELECT jsonb_build_object(
        'dimension', dimension, 'key', key,
        'journeys', count(*),
        'mature', count(*) FILTER (WHERE mature),
        'assessment_started', count(*) FILTER (WHERE mature AND assessment_started),
        'assessment_completed', count(*) FILTER (WHERE mature AND assessment_completed),
        'checkout_started', count(*) FILTER (WHERE mature AND checkout_started),
        'checkout_completed', count(*) FILTER (WHERE mature AND checkout_completed),
        'paid_verified', count(*) FILTER (WHERE mature AND paid_verified)) AS r
      FROM dims GROUP BY dimension, key) x), '[]'::jsonb),
    'cohort_by_day', COALESCE((SELECT jsonb_agg(r ORDER BY r->>'day') FROM (
      SELECT jsonb_build_object('day', cohort_day,
        'journeys', count(*),
        'mature', count(*) FILTER (WHERE mature),
        'checkout_completed', count(*) FILTER (WHERE mature AND checkout_completed),
        'assessment_completed', count(*) FILTER (WHERE mature AND assessment_completed)) AS r
      FROM outcomes GROUP BY cohort_day) x), '[]'::jsonb),
    'coverage', jsonb_build_object(
      'purchases_started_in_period', (SELECT count(*) FROM linked_purchase),
      'purchases_linked_to_journey', (SELECT count(*) FROM linked_purchase lp
         WHERE EXISTS (SELECT 1 FROM public.marketing_journey_links l
                       JOIN public.marketing_journeys j ON j.journey_id = l.journey_id AND j.traffic_class = 'visitor'
                       WHERE l.link_kind = 'checkout' AND l.ref_digest = lp.d)),
      'unmatched_checkout_links', (SELECT count(*) FROM public.marketing_journey_links l
         JOIN public.marketing_journeys j ON j.journey_id = l.journey_id AND j.traffic_class = 'visitor'
         WHERE l.link_kind = 'checkout' AND l.linked_at >= lo AND l.linked_at < hi
           AND NOT EXISTS (SELECT 1 FROM public.stripe_offer_instances o
                           WHERE o.stripe_checkout_session_id IS NOT NULL
                             AND o.created_at >= l.linked_at - interval '1 day'
                             AND o.created_at < l.linked_at + interval '1 day'
                             AND sha256(convert_to(o.stripe_checkout_session_id, 'UTF8')) = l.ref_digest)),
      'unmatched_assessment_links', (SELECT count(*) FROM public.marketing_journey_links l
         JOIN public.marketing_journeys j ON j.journey_id = l.journey_id AND j.traffic_class = 'visitor'
         WHERE l.link_kind = 'assessment' AND l.linked_at >= lo AND l.linked_at < hi
           AND NOT EXISTS (SELECT 1 FROM public.assessment_sessions s
                           WHERE s.started_at >= l.linked_at - interval '1 day'
                             AND s.started_at < l.linked_at + interval '1 day'
                             AND sha256(convert_to(s.session_id::text, 'UTF8')) = l.ref_digest))
    ),
    'completion_activity', jsonb_build_object(
      'scope', CASE WHEN dimension_filtered THEN 'linked_matching_filters' ELSE 'all' END,
      'checkout_completed', (SELECT count(*) FROM completion_scoped),
      'linked', (SELECT count(*) FROM completion_scoped WHERE linked),
      'unlinked', CASE WHEN dimension_filtered THEN NULL ELSE (SELECT count(*) FROM completion_scoped WHERE NOT linked) END,
      'by_first_source', COALESCE((SELECT jsonb_agg(r ORDER BY r->>'key') FROM (
         SELECT jsonb_build_object('key', COALESCE(first_source, 'unlinked'), 'checkout_completed', count(*)) AS r
         FROM completion_scoped GROUP BY COALESCE(first_source, 'unlinked')) x), '[]'::jsonb)
    ),
    'offer_scope', CASE WHEN p_offer_key IS NULL THEN NULL ELSE jsonb_build_object(
      'cohort_basis', 'first_landing_offer',
      'mature_checkout_completed_outside_cohort', (SELECT count(*) FROM filtered
         WHERE mature AND checkout_completed AND first_offer_key IS DISTINCT FROM p_offer_key)
    ) END,
    'history', jsonb_build_object(
      'raw_retained_from_day', (retained_from AT TIME ZONE 'America/Chicago')::date,
      'cohort_complete', retained_from IS NULL OR lo >= retained_from,
      'activity_complete', retained_from IS NULL OR lo >= retained_from + interval '30 days'
    ),
    'excluded_probe_events', (SELECT count(*) FROM public.marketing_events e
       WHERE e.traffic_class = 'probe' AND e.received_at >= lo AND e.received_at < hi)
  ) INTO result;

  RETURN result;
END
$fn$;

-- Retention: rolls raw rows older than p_retention_days into day-level counts,
-- then deletes them. Not scheduled by this migration.
CREATE OR REPLACE FUNCTION public.purge_marketing_raw(p_retention_days INTEGER DEFAULT 90)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  cutoff TIMESTAMPTZ;
  rolled_days INTEGER;
  rolled_cohorts INTEGER;
  deleted_events INTEGER;
  deleted_journeys INTEGER;
BEGIN
  IF p_retention_days IS NULL OR p_retention_days < 31 THEN
    RAISE EXCEPTION 'purge_marketing_raw retention must exceed the 30 day attribution window';
  END IF;
  cutoff := (((now() AT TIME ZONE 'America/Chicago')::date - p_retention_days)::timestamp AT TIME ZONE 'America/Chicago');

  INSERT INTO public.marketing_daily_rollups (day, event_type, route_key, landing_key, source, channel, events, sessions)
  SELECT (e.received_at AT TIME ZONE 'America/Chicago')::date, e.event_type, e.route_key, COALESCE(e.landing_key, ''),
         e.source, e.channel, count(*), count(DISTINCT e.session_id)
  FROM public.marketing_events e
  JOIN public.marketing_journeys j ON j.journey_id = e.journey_id
  WHERE (e.received_at < cutoff OR j.started_at < cutoff) AND e.traffic_class = 'visitor'
  GROUP BY 1, 2, 3, 4, 5, 6
  ON CONFLICT (day, event_type, route_key, landing_key, source, channel)
  DO UPDATE SET events = public.marketing_daily_rollups.events + EXCLUDED.events,
                sessions = public.marketing_daily_rollups.sessions + EXCLUDED.sessions;
  GET DIAGNOSTICS rolled_days = ROW_COUNT;

  INSERT INTO public.marketing_cohort_rollups (
    cohort_day, first_source, first_channel, first_landing_key, window_days, journeys,
    assessment_started, assessment_completed, checkout_started, checkout_completed, paid_verified)
  SELECT o.cohort_day, o.first_source, o.first_channel, COALESCE(o.first_landing_key, ''), 30, count(*),
         count(*) FILTER (WHERE o.assessment_started), count(*) FILTER (WHERE o.assessment_completed),
         count(*) FILTER (WHERE o.checkout_started), count(*) FILTER (WHERE o.checkout_completed),
         count(*) FILTER (WHERE o.paid_verified)
  FROM public.marketing_journey_outcomes('-infinity'::timestamptz, cutoff, 30, now(), NULL) o
  GROUP BY 1, 2, 3, 4
  ON CONFLICT (cohort_day, first_source, first_channel, first_landing_key, window_days)
  DO UPDATE SET journeys = public.marketing_cohort_rollups.journeys + EXCLUDED.journeys,
                assessment_started = public.marketing_cohort_rollups.assessment_started + EXCLUDED.assessment_started,
                assessment_completed = public.marketing_cohort_rollups.assessment_completed + EXCLUDED.assessment_completed,
                checkout_started = public.marketing_cohort_rollups.checkout_started + EXCLUDED.checkout_started,
                checkout_completed = public.marketing_cohort_rollups.checkout_completed + EXCLUDED.checkout_completed,
                paid_verified = public.marketing_cohort_rollups.paid_verified + EXCLUDED.paid_verified;
  GET DIAGNOSTICS rolled_cohorts = ROW_COUNT;

  DELETE FROM public.marketing_events e
  WHERE e.received_at < cutoff
     OR e.journey_id IN (SELECT j.journey_id FROM public.marketing_journeys j WHERE j.started_at < cutoff);
  GET DIAGNOSTICS deleted_events = ROW_COUNT;
  DELETE FROM public.marketing_journeys j WHERE j.started_at < cutoff;
  GET DIAGNOSTICS deleted_journeys = ROW_COUNT;

  INSERT INTO public.marketing_measurement_state (id, raw_retained_from) VALUES (1, cutoff)
  ON CONFLICT (id) DO UPDATE
  SET raw_retained_from = GREATEST(public.marketing_measurement_state.raw_retained_from, EXCLUDED.raw_retained_from);

  RETURN jsonb_build_object(
    'cutoff_day', (cutoff AT TIME ZONE 'America/Chicago')::date,
    'rolled_day_rows', rolled_days,
    'rolled_cohort_rows', rolled_cohorts,
    'deleted_events', deleted_events,
    'deleted_journeys', deleted_journeys
  );
END
$fn$;

REVOKE ALL ON FUNCTION public.record_marketing_event(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role, commercial_runtime;
REVOKE ALL ON FUNCTION public.record_marketing_checkout_link(UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, commercial_runtime;
REVOKE ALL ON FUNCTION public.marketing_journey_outcomes(TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, TIMESTAMPTZ, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, commercial_runtime;
REVOKE ALL ON FUNCTION public.marketing_measured_report(DATE, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, commercial_runtime;
REVOKE ALL ON FUNCTION public.purge_marketing_raw(INTEGER)
  FROM PUBLIC, anon, authenticated, service_role, commercial_runtime;

GRANT EXECUTE ON FUNCTION public.record_marketing_event(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.record_marketing_checkout_link(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.marketing_measured_report(DATE, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ)
  TO commercial_runtime;

COMMIT;
