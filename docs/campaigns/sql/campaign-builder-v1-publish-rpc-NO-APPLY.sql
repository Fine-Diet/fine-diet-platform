-- ============================================================================
-- Campaign Builder V1 — publish/unpublish RPC   *** NO-APPLY ***
--
-- Target (after a distinct Strategy execution gate only):
--   Fine Diet Staging Supabase `kifelefcrypszqmelokc`
--
-- Do NOT apply to production `tssvlflebugqhtogqdfs`.
-- Do NOT apply from this feature-branch review.
-- Do NOT apply as part of the already-completed staging CMS schema gate.
--
-- This file creates service-role-only transactional functions. It does not
-- insert campaign rows, publish a campaign, or change site_content schema.
--
-- Security:
--   SECURITY INVOKER
--   SET search_path = public
--   REVOKE ALL FROM PUBLIC, anon, authenticated
--   GRANT EXECUTE TO service_role only
--
-- Apply-method notes:
--   Hosted apply_migration already wraps the query in a transaction.
--   This file therefore contains no BEGIN/COMMIT and no dollar-quoted DO block.
--   Function bodies use $function$ quoting only.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.publish_campaign_landing(
  p_landing_slug text,
  p_expected_landing_updated_at timestamptz,
  p_expected_composition_updated_at timestamptz,
  p_expected_landing jsonb,
  p_expected_composition jsonb,
  p_actor_id uuid,
  p_approval_note text,
  p_approved_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $function$
DECLARE
  v_slug text := lower(btrim(p_landing_slug));
  v_landing_key text;
  v_composition_key text;
  v_landing public.site_content%ROWTYPE;
  v_composition public.site_content%ROWTYPE;
  v_publication_id uuid := gen_random_uuid();
  v_now timestamptz := clock_timestamp();
  v_published_landing jsonb;
  v_published_composition jsonb;
  v_published_landing_id uuid;
  v_published_composition_id uuid;
  v_published_landing_updated_at timestamptz;
  v_published_composition_updated_at timestamptz;
BEGIN
  IF v_slug IS NULL OR v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'invalid landing slug' USING ERRCODE = '22023';
  END IF;
  IF p_actor_id IS NULL OR p_approved_at IS NULL THEN
    RAISE EXCEPTION 'admin approval metadata is required' USING ERRCODE = '22023';
  END IF;
  IF p_expected_landing_updated_at IS NULL OR p_expected_composition_updated_at IS NULL THEN
    RAISE EXCEPTION 'draft version tokens are required' USING ERRCODE = '22023';
  END IF;
  IF p_expected_landing IS NULL OR p_expected_composition IS NULL THEN
    RAISE EXCEPTION 'validated draft snapshots are required' USING ERRCODE = '22023';
  END IF;

  v_landing_key := 'campaign:landing:' || v_slug;
  v_composition_key := 'composition:campaign:' || v_slug;

  SELECT * INTO v_landing
  FROM public.site_content
  WHERE key = v_landing_key AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'draft landing not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_composition
  FROM public.site_content
  WHERE key = v_composition_key AND status = 'draft'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'draft composition not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_landing.updated_at IS DISTINCT FROM p_expected_landing_updated_at
     OR v_composition.updated_at IS DISTINCT FROM p_expected_composition_updated_at THEN
    RAISE EXCEPTION 'draft version conflict' USING ERRCODE = '40001';
  END IF;

  -- Bind the commit to the exact locked JSON, not a stale pre-read copy.
  IF v_landing.data IS DISTINCT FROM p_expected_landing
     OR v_composition.data IS DISTINCT FROM p_expected_composition THEN
    RAISE EXCEPTION 'locked draft JSON does not match the validated snapshot' USING ERRCODE = '40001';
  END IF;

  IF jsonb_typeof(v_landing.data) <> 'object'
     OR coalesce(v_landing.data->>'landingSlug', '') <> v_slug
     OR coalesce(v_landing.data->>'assessmentSlug', '') = ''
     OR coalesce(v_landing.data->>'title', '') = '' THEN
    RAISE EXCEPTION 'locked landing JSON failed structural validation' USING ERRCODE = '22023';
  END IF;

  IF jsonb_typeof(v_composition.data) <> 'object'
     OR coalesce(v_composition.data->>'key', '') <> v_composition_key
     OR jsonb_typeof(v_composition.data->'modules') <> 'array' THEN
    RAISE EXCEPTION 'locked composition JSON failed structural validation' USING ERRCODE = '22023';
  END IF;

  -- Only the rendering contract belongs in the snapshot. Approval details,
  -- actor and version tokens are retained by the transactional audit below.
  v_published_landing := jsonb_build_object(
    'landingSlug', v_slug,
    'assessmentSlug', v_landing.data->>'assessmentSlug',
    'title', v_landing.data->>'title',
    'destinationMode', coalesce(v_landing.data->>'destinationMode', 'first-question'),
    'status', 'published',
    'publicationId', v_publication_id,
    'publishedAt', v_now
  );

  v_published_composition := jsonb_build_object(
    'key', v_composition_key,
    'version', coalesce(v_composition.data->'version', '1'::jsonb),
    'modules', v_composition.data->'modules',
    'publicationId', v_publication_id,
    'publishedAt', v_now
  );

  INSERT INTO public.site_content (key, status, data, updated_at, updated_by)
  VALUES (v_landing_key, 'published', v_published_landing, v_now, NULL)
  ON CONFLICT (key, status) DO UPDATE
    SET data = EXCLUDED.data,
        updated_at = EXCLUDED.updated_at,
        updated_by = EXCLUDED.updated_by
  RETURNING id, updated_at INTO v_published_landing_id, v_published_landing_updated_at;

  INSERT INTO public.site_content (key, status, data, updated_at, updated_by)
  VALUES (v_composition_key, 'published', v_published_composition, v_now, NULL)
  ON CONFLICT (key, status) DO UPDATE
    SET data = EXCLUDED.data,
        updated_at = EXCLUDED.updated_at,
        updated_by = EXCLUDED.updated_by
  RETURNING id, updated_at INTO v_published_composition_id, v_published_composition_updated_at;

  INSERT INTO public.content_audit_log (actor_id, action, entity_type, entity_id, metadata)
  VALUES (
    p_actor_id,
    'campaign.landing.publish',
    'site_content',
    v_published_landing_id,
    jsonb_build_object(
      'key', v_landing_key,
      'landingSlug', v_slug,
      'publicationId', v_publication_id,
      'approvedAt', p_approved_at,
      'approvedLandingUpdatedAt', v_landing.updated_at,
      'approvedCompositionUpdatedAt', v_composition.updated_at,
      'approvalNote', nullif(btrim(coalesce(p_approval_note, '')), ''),
      'compositionEntityId', v_published_composition_id
    )
  );

  INSERT INTO public.content_audit_log (actor_id, action, entity_type, entity_id, metadata)
  VALUES (
    p_actor_id,
    'campaign.composition.publish',
    'site_content',
    v_published_composition_id,
    jsonb_build_object(
      'key', v_composition_key,
      'landingSlug', v_slug,
      'publicationId', v_publication_id,
      'approvedAt', p_approved_at
    )
  );

  RETURN jsonb_build_object(
    'publicationId', v_publication_id,
    'landingSlug', v_slug,
    'publishedLandingId', v_published_landing_id,
    'publishedCompositionId', v_published_composition_id,
    'publishedLandingUpdatedAt', v_published_landing_updated_at,
    'publishedCompositionUpdatedAt', v_published_composition_updated_at
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.unpublish_campaign_landing(
  p_landing_slug text,
  p_expected_published_landing_updated_at timestamptz,
  p_expected_published_composition_updated_at timestamptz,
  p_actor_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $function$
DECLARE
  v_slug text := lower(btrim(p_landing_slug));
  v_landing_key text;
  v_composition_key text;
  v_landing public.site_content%ROWTYPE;
  v_composition public.site_content%ROWTYPE;
  v_publication_id text;
BEGIN
  IF v_slug IS NULL OR v_slug !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' THEN
    RAISE EXCEPTION 'invalid landing slug' USING ERRCODE = '22023';
  END IF;
  IF p_actor_id IS NULL THEN
    RAISE EXCEPTION 'admin actor is required' USING ERRCODE = '22023';
  END IF;
  IF p_expected_published_landing_updated_at IS NULL
     OR p_expected_published_composition_updated_at IS NULL THEN
    RAISE EXCEPTION 'published version tokens are required' USING ERRCODE = '22023';
  END IF;

  v_landing_key := 'campaign:landing:' || v_slug;
  v_composition_key := 'composition:campaign:' || v_slug;

  SELECT * INTO v_landing
  FROM public.site_content
  WHERE key = v_landing_key AND status = 'published'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'published landing not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_composition
  FROM public.site_content
  WHERE key = v_composition_key AND status = 'published'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'published composition not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_landing.updated_at IS DISTINCT FROM p_expected_published_landing_updated_at
     OR v_composition.updated_at IS DISTINCT FROM p_expected_published_composition_updated_at THEN
    RAISE EXCEPTION 'published version conflict' USING ERRCODE = '40001';
  END IF;

  v_publication_id := v_landing.data->>'publicationId';
  IF v_publication_id IS NULL
     OR v_publication_id IS DISTINCT FROM v_composition.data->>'publicationId' THEN
    RAISE EXCEPTION 'published pair is mismatched' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.content_audit_log (actor_id, action, entity_type, entity_id, metadata)
  VALUES (
    p_actor_id,
    'campaign.landing.unpublish',
    'site_content',
    v_landing.id,
    jsonb_build_object(
      'key', v_landing_key,
      'landingSlug', v_slug,
      'publicationId', v_publication_id,
      'publishedCompositionId', v_composition.id
    )
  );

  INSERT INTO public.content_audit_log (actor_id, action, entity_type, entity_id, metadata)
  VALUES (
    p_actor_id,
    'campaign.composition.unpublish',
    'site_content',
    v_composition.id,
    jsonb_build_object(
      'key', v_composition_key,
      'landingSlug', v_slug,
      'publicationId', v_publication_id
    )
  );

  DELETE FROM public.site_content
  WHERE id = v_landing.id AND status = 'published';

  DELETE FROM public.site_content
  WHERE id = v_composition.id AND status = 'published';

  RETURN jsonb_build_object(
    'landingSlug', v_slug,
    'publicationId', v_publication_id,
    'unpublishedLandingId', v_landing.id,
    'unpublishedCompositionId', v_composition.id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.publish_campaign_landing(text, timestamptz, timestamptz, jsonb, jsonb, uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unpublish_campaign_landing(text, timestamptz, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_campaign_landing(text, timestamptz, timestamptz, jsonb, jsonb, uuid, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.unpublish_campaign_landing(text, timestamptz, timestamptz, uuid) TO service_role;

-- ============================================================================
-- VERIFICATION (read-only catalog checks; run only after an authorized apply)
-- ============================================================================
-- SELECT p.proname, p.prosecdef, p.proconfig
-- FROM pg_proc p
-- JOIN pg_namespace n ON n.oid = p.pronamespace
-- WHERE n.nspname = 'public'
--   AND p.proname IN ('publish_campaign_landing', 'unpublish_campaign_landing');
-- -- expect prosecdef = false (SECURITY INVOKER) and search_path=public
--
-- SELECT grantee, privilege_type
-- FROM information_schema.routine_privileges
-- WHERE routine_schema = 'public'
--   AND routine_name IN ('publish_campaign_landing', 'unpublish_campaign_landing');
-- -- expect service_role EXECUTE only; no PUBLIC/anon/authenticated
-- ============================================================================
