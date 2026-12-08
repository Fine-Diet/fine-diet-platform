-- Rolls back 012_reconcile_duplicate_event_journey.sql only.
-- Restores the record_marketing_event body installed by 012. It does not drop
-- tables and it does not replay 012. The restored body can again leave an
-- eventless journey when a stored event id is replayed onto a new journey.
-- Same session: SELECT set_config('commercial.expected_project_ref','kifelefcrypszqmelokc',false);

BEGIN;

DO $guard$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
BEGIN
  IF expected IS DISTINCT FROM 'kifelefcrypszqmelokc' AND expected IS DISTINCT FROM 'disposable_local' THEN
    RAISE EXCEPTION 'reconciliation rollback refuses project ref %', COALESCE(expected, '');
  END IF;
  IF expected = 'kifelefcrypszqmelokc' AND current_database() <> 'postgres' THEN
    RAISE EXCEPTION 'reconciliation rollback refuses a staging database other than postgres';
  END IF;
END
$guard$;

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

REVOKE ALL ON FUNCTION public.record_marketing_event(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role, commercial_runtime;
GRANT EXECUTE ON FUNCTION public.record_marketing_event(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN)
  TO service_role;

COMMIT;
