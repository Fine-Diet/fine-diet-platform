-- ============================================================================
-- Campaign Builder V1 — staging CMS/audit package   *** NO-APPLY ***
--
-- Target (after a distinct Strategy execution gate only):
--   Fine Diet Staging Supabase `kifelefcrypszqmelokc`
--
-- Do NOT apply to production `tssvlflebugqhtogqdfs`.
-- Do NOT apply from this feature-branch review.
-- Do NOT copy production rows, auth users, or audit history.
--
-- This file extracts only the CMS/audit objects Campaign Builder needs.
-- It does not apply scripts/createResultsPackCMS.sql, which also creates
-- results-pack tables, enums, triggers, and unrelated policies.
--
-- Production parity sources:
--   scripts/sql/createSiteContentTable.sql
--   scripts/createResultsPackCMS.sql  (content_audit_log + audit RLS only)
--
-- Confirmed production facts used here:
--   content_audit_log.entity_id is UUID NOT NULL
--   Campaign Builder writes the real site_content.id into entity_id
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ── 1) site_content (production column set + hardened RLS) ───────────────────
CREATE TABLE IF NOT EXISTS public.site_content (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  key        TEXT NOT NULL,
  data       JSONB NOT NULL,
  status     TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'published')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by UUID,
  CONSTRAINT unique_site_content_key_status UNIQUE (key, status)
);

COMMENT ON TABLE public.site_content IS
  'Shared CMS content (CMS keys x draft/published). Writes are service-role-only; public reads published rows only.';

ALTER TABLE public.site_content ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_content FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS anon_read_published ON public.site_content;
CREATE POLICY anon_read_published
  ON public.site_content
  FOR SELECT
  TO public
  USING (status = 'published');

DROP POLICY IF EXISTS service_role_manage_site_content ON public.site_content;
CREATE POLICY service_role_manage_site_content
  ON public.site_content
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS authenticated_full_access_site_content ON public.site_content;

-- Production currently grants ALL to anon/authenticated/service_role.
-- Hardened RLS makes anon/authenticated writes inert. Mirror that posture
-- so staging QA exercises the same policy set as production.
GRANT ALL ON public.site_content TO anon, authenticated, service_role;

-- ── 2) current_user_role helper required by production audit RLS ─────────────
-- Staging already has public.profiles. Create the helper only when absent.
-- If the function already exists, the apply gate must confirm its body matches
-- production before creating audit policies that call it.
DO $$
BEGIN
  IF to_regprocedure('public.current_user_role()') IS NULL THEN
    EXECUTE $fn$
      CREATE FUNCTION public.current_user_role()
      RETURNS TEXT
      LANGUAGE SQL
      STABLE
      AS $body$
        SELECT COALESCE((SELECT role FROM public.profiles WHERE id = auth.uid()), 'user');
      $body$;
    $fn$;
  END IF;
END $$;

-- ── 3) content_audit_log (production NOT NULL entity_id) ─────────────────────
CREATE TABLE IF NOT EXISTS public.content_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_content_audit_log_entity
  ON public.content_audit_log(entity_type, entity_id, created_at DESC);

ALTER TABLE public.content_audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "audit_insert_editor_admin" ON public.content_audit_log;
CREATE POLICY "audit_insert_editor_admin"
  ON public.content_audit_log
  FOR INSERT
  WITH CHECK (public.current_user_role() IN ('editor', 'admin'));

DROP POLICY IF EXISTS "audit_select_admin" ON public.content_audit_log;
CREATE POLICY "audit_select_admin"
  ON public.content_audit_log
  FOR SELECT
  USING (public.current_user_role() = 'admin');

-- Campaign Builder writes and compensating deletes go through supabaseAdmin
-- (service role), which bypasses RLS. Do not add anon/authenticated write
-- policies. Production has no audit DELETE policy; service-role rollback
-- deletes remain possible because the service role bypasses RLS.

COMMIT;

-- ============================================================================
-- VERIFICATION (read-only catalog checks; run only after an authorized apply)
-- ============================================================================
-- site_content policies (expect exactly 2):
--   anon_read_published, service_role_manage_site_content
--
-- SELECT policyname, roles, cmd, qual, with_check
-- FROM pg_policies
-- WHERE schemaname = 'public' AND tablename = 'site_content'
-- ORDER BY policyname;
--
-- SELECT relrowsecurity, relforcerowsecurity
-- FROM pg_class WHERE oid = 'public.site_content'::regclass;
-- -- expect t / t
--
-- content_audit_log.entity_id (expect is_nullable = NO, data_type = uuid):
-- SELECT column_name, data_type, is_nullable
-- FROM information_schema.columns
-- WHERE table_schema = 'public'
--   AND table_name = 'content_audit_log'
--   AND column_name = 'entity_id';
--
-- content_audit_log policies (expect audit_insert_editor_admin, audit_select_admin):
-- SELECT policyname, roles, cmd
-- FROM pg_policies
-- WHERE schemaname = 'public' AND tablename = 'content_audit_log'
-- ORDER BY policyname;
--
-- Confirm no production CMS keys were copied:
-- SELECT count(*) FROM public.site_content;
-- -- expect 0 before synthetic QA inserts
-- ============================================================================
