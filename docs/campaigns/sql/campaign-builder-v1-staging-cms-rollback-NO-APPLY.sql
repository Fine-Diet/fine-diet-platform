-- ============================================================================
-- Campaign Builder V1 — staging CMS/audit rollback   *** NO-APPLY ***
--
-- Use only after an authorized staging apply, and only on
-- Fine Diet Staging `kifelefcrypszqmelokc`.
-- Never run against production `tssvlflebugqhtogqdfs`.
--
-- Drop tables only when they contain Campaign Builder synthetic data created
-- for this exercise. If later staging work reused the tables, stop and review.
-- Do not drop public.profiles or public.current_user_role(); staging already
-- depends on profiles, and other staging objects may use the helper.
-- ============================================================================

BEGIN;

-- Synthetic Campaign Builder keys only. Safe to re-run.
DELETE FROM public.content_audit_log
WHERE metadata ->> 'key' LIKE 'campaign:%'
   OR metadata ->> 'key' LIKE 'composition:campaign:%';

DELETE FROM public.site_content
WHERE key LIKE 'campaign:landing:%'
   OR key LIKE 'composition:campaign:%'
   OR key LIKE 'campaign:emails:%';

-- Full object rollback, only if the tables were created for this exercise
-- and contain no later staging reuse:
--
-- DROP POLICY IF EXISTS "audit_select_admin" ON public.content_audit_log;
-- DROP POLICY IF EXISTS "audit_insert_editor_admin" ON public.content_audit_log;
-- DROP TABLE IF EXISTS public.content_audit_log;
--
-- DROP POLICY IF EXISTS service_role_manage_site_content ON public.site_content;
-- DROP POLICY IF EXISTS anon_read_published ON public.site_content;
-- DROP POLICY IF EXISTS authenticated_full_access_site_content ON public.site_content;
-- DROP TABLE IF EXISTS public.site_content;

COMMIT;
