-- ============================================================================
-- Campaign Builder V1 — staging CMS/audit rollback   *** NO-APPLY ***
--
-- Use only after an authorized staging apply, and only on
-- Fine Diet Staging `kifelefcrypszqmelokc`.
-- Never run against production `tssvlflebugqhtogqdfs`.
--
-- Default rollback deletes only the enumerated synthetic QA keys and the
-- audit rows owned by the same QA execution. Unexpected campaign records,
-- published rows, or ownership ambiguity are stop conditions.
--
-- Table drops are separately approved conditional operations. They are not
-- part of this default rollback.
--
-- Do not drop public.profiles or public.current_user_role().
-- ============================================================================

BEGIN;

DO $$
DECLARE
  qa_run_id CONSTANT TEXT := 'cb-v1-staging-qa';
  qa_editor_email CONSTANT TEXT := 'campaign-builder-qa-editor@staging.invalid';
  qa_admin_email CONSTANT TEXT := 'campaign-builder-qa-admin@staging.invalid';
  qa_slugs CONSTANT TEXT[] := ARRAY[
    'qa-campaign-alpha',
    'qa-campaign-beta',
    'qa-campaign-gamma',
    'qa-campaign-delta'
  ];
  expected_keys TEXT[];
  unexpected_keys TEXT[];
  editor_id UUID;
  admin_id UUID;
  owned_content_ids UUID[];
  owned_audit_ids UUID[];
  unowned_content_count INTEGER;
  ambiguous_audit_count INTEGER;
  leftover_campaign_count INTEGER;
BEGIN
  SELECT COALESCE(array_agg(key ORDER BY key), ARRAY[]::TEXT[])
  INTO expected_keys
  FROM (
    SELECT 'campaign:landing:' || slug AS key FROM unnest(qa_slugs) AS slug
    UNION ALL
    SELECT 'composition:campaign:' || slug FROM unnest(qa_slugs) AS slug
    UNION ALL
    SELECT 'campaign:emails:' || slug FROM unnest(qa_slugs) AS slug
  ) keys;

  SELECT u.id
  INTO editor_id
  FROM auth.users u
  JOIN public.profiles p ON p.id = u.id
  WHERE u.email = qa_editor_email
    AND p.role = 'editor';

  SELECT u.id
  INTO admin_id
  FROM auth.users u
  JOIN public.profiles p ON p.id = u.id
  WHERE u.email = qa_admin_email
    AND p.role = 'admin';

  IF editor_id IS NULL OR admin_id IS NULL THEN
    RAISE EXCEPTION
      'STOP: synthetic QA editor/admin were not found with the expected staging emails and roles';
  END IF;

  SELECT COALESCE(array_agg(sc.key ORDER BY sc.key), ARRAY[]::TEXT[])
  INTO unexpected_keys
  FROM public.site_content sc
  WHERE (
      sc.key LIKE 'campaign:landing:%'
      OR sc.key LIKE 'composition:campaign:%'
      OR sc.key LIKE 'campaign:emails:%'
    )
    AND NOT (sc.key = ANY (expected_keys));

  IF unexpected_keys IS NOT NULL AND array_length(unexpected_keys, 1) IS NOT NULL THEN
    RAISE EXCEPTION
      'STOP: unexpected campaign keys are present and will not be deleted: %',
      unexpected_keys;
  END IF;

  SELECT COUNT(*)
  INTO unowned_content_count
  FROM public.site_content sc
  WHERE sc.key = ANY (expected_keys)
    AND (
      sc.status IS DISTINCT FROM 'draft'
      OR (
        sc.key LIKE 'campaign:landing:%'
        AND (
          sc.data ->> 'landingSlug' IS DISTINCT FROM replace(sc.key, 'campaign:landing:', '')
          OR COALESCE(sc.data ->> 'notes', '') NOT LIKE '%' || qa_run_id || '%'
        )
      )
    );

  IF unowned_content_count > 0 THEN
    RAISE EXCEPTION
      'STOP: enumerated QA keys exist without draft status or the % ownership marker',
      qa_run_id;
  END IF;

  SELECT COUNT(*)
  INTO unowned_content_count
  FROM public.site_content child
  WHERE child.key = ANY (expected_keys)
    AND (
      child.key LIKE 'composition:campaign:%'
      OR child.key LIKE 'campaign:emails:%'
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.site_content landing
      WHERE landing.key = 'campaign:landing:' || replace(replace(child.key, 'composition:campaign:', ''), 'campaign:emails:', '')
        AND landing.status = 'draft'
        AND COALESCE(landing.data ->> 'notes', '') LIKE '%' || qa_run_id || '%'
    );

  IF unowned_content_count > 0 THEN
    RAISE EXCEPTION
      'STOP: composition or email QA rows exist without an owned landing marker';
  END IF;

  SELECT COALESCE(array_agg(sc.id ORDER BY sc.key), ARRAY[]::UUID[])
  INTO owned_content_ids
  FROM public.site_content sc
  WHERE sc.key = ANY (expected_keys)
    AND sc.status = 'draft';

  SELECT COUNT(*)
  INTO ambiguous_audit_count
  FROM public.content_audit_log audit
  WHERE (
      audit.metadata ->> 'key' = ANY (expected_keys)
      OR audit.entity_id = ANY (owned_content_ids)
    )
    AND (
      audit.actor_id IS NULL
      OR audit.actor_id NOT IN (editor_id, admin_id)
      OR audit.entity_id IS NULL
      OR NOT (audit.entity_id = ANY (owned_content_ids))
      OR COALESCE(audit.metadata ->> 'key', '') <> ALL (expected_keys)
      OR audit.action NOT LIKE 'campaign.%'
    );

  IF ambiguous_audit_count > 0 THEN
    RAISE EXCEPTION
      'STOP: audit rows for the QA keys are missing ownership, actor, or entity_id matches';
  END IF;

  SELECT COALESCE(array_agg(audit.id ORDER BY audit.created_at, audit.id), ARRAY[]::UUID[])
  INTO owned_audit_ids
  FROM public.content_audit_log audit
  WHERE audit.entity_id = ANY (owned_content_ids)
    AND audit.metadata ->> 'key' = ANY (expected_keys)
    AND audit.actor_id IN (editor_id, admin_id)
    AND audit.action LIKE 'campaign.%';

  DELETE FROM public.content_audit_log
  WHERE id = ANY (owned_audit_ids);

  DELETE FROM public.site_content
  WHERE id = ANY (owned_content_ids)
    AND key = ANY (expected_keys)
    AND status = 'draft';

  SELECT COUNT(*)
  INTO leftover_campaign_count
  FROM public.site_content
  WHERE key = ANY (expected_keys);

  IF leftover_campaign_count > 0 THEN
    RAISE EXCEPTION
      'STOP: enumerated QA keys remain after owned-row cleanup';
  END IF;
END $$;

COMMIT;

-- ============================================================================
-- READ-ONLY INVENTORY (run before any authorized rollback)
-- ============================================================================
-- Expected campaign keys are only:
--   campaign:landing:qa-campaign-{alpha,beta,gamma,delta}
--   composition:campaign:qa-campaign-{alpha,beta,gamma,delta}
--   campaign:emails:qa-campaign-{alpha,beta,gamma,delta}
--
-- SELECT key, status, id, data ->> 'landingSlug' AS landing_slug, data ->> 'notes' AS notes
-- FROM public.site_content
-- WHERE key LIKE 'campaign:landing:%'
--    OR key LIKE 'composition:campaign:%'
--    OR key LIKE 'campaign:emails:%'
-- ORDER BY key, status;
--
-- SELECT id, actor_id, action, entity_id, metadata ->> 'key' AS key, created_at
-- FROM public.content_audit_log
-- WHERE metadata ->> 'key' LIKE 'campaign:%'
--    OR metadata ->> 'key' LIKE 'composition:campaign:%'
-- ORDER BY created_at, id;
--
-- Any unexpected key, published row, missing cb-v1-staging-qa marker, or
-- audit actor/entity mismatch is a stop condition. Do not broaden the delete.
-- ============================================================================

-- ============================================================================
-- CONDITIONAL TABLE DROP — separately approved only   *** NO-APPLY ***
-- ============================================================================
-- Drop tables only when ALL of the following are true:
--   1. A distinct Strategy approval names table drop.
--   2. The tables were created for this Campaign Builder exercise.
--   3. After owned QA cleanup, both tables contain zero rows.
--   4. No later staging work reused the tables.
--
-- SELECT count(*) FROM public.site_content;         -- expect 0
-- SELECT count(*) FROM public.content_audit_log;   -- expect 0
--
-- DROP POLICY IF EXISTS "audit_select_admin" ON public.content_audit_log;
-- DROP POLICY IF EXISTS "audit_insert_editor_admin" ON public.content_audit_log;
-- DROP TABLE IF EXISTS public.content_audit_log;
--
-- DROP POLICY IF EXISTS service_role_manage_site_content ON public.site_content;
-- DROP POLICY IF EXISTS anon_read_published ON public.site_content;
-- DROP POLICY IF EXISTS authenticated_full_access_site_content ON public.site_content;
-- DROP TABLE IF EXISTS public.site_content;
-- ============================================================================
