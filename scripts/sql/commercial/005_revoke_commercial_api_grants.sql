-- Revoke Supabase API-role grants on the commercial tables.
-- Apply only after 001, 003, and 004, and only on a database that already
-- has these tables. This file does not create tables, copy rows, or set a
-- credential. It does not change commercial_runtime and it does not run
-- 099_rollback_draft.sql.
--
-- Production tssvlflebugqhtogqdfs already had this revocation applied before
-- this file existed. Re-running it is a privilege change only. It does not
-- DELETE, TRUNCATE, or UPDATE commercial_audit or any other commercial row.
--
-- Supabase default privileges grant anon, authenticated, and service_role
-- full rights on tables created in public. Row level security does not cover
-- TRUNCATE. REVOKE ALL removes SELECT, INSERT, UPDATE, DELETE, TRUNCATE,
-- REFERENCES, and TRIGGER. service_role bypasses row level security, so the
-- missing grant is what keeps it from reading or deleting commercial_audit.

BEGIN;

DO $guard$
BEGIN
  IF current_database() <> 'postgres' THEN
    RAISE EXCEPTION 'commercial API revoke refuses a database other than postgres';
  END IF;
END
$guard$;

DO $body$
DECLARE
  commercial_table text;
  commercial_tables text[] := ARRAY[
    'commercial_renewal_facts',
    'commercial_cost_lines',
    'commercial_subscription_counts',
    'commercial_customers',
    'commercial_audit',
    'commercial_automation_specs',
    'commercial_resources',
    'commercial_signoffs',
    'commercial_agreements',
    'commercial_partners',
    'commercial_assessment_observations',
    'commercial_landings',
    'commercial_page_views',
    'commercial_amount_facts',
    'commercial_checkout_facts',
    'commercial_kpi_targets',
    'commercial_price_versions',
    'commercial_offers'
  ];
  remaining integer;
BEGIN
  FOREACH commercial_table IN ARRAY commercial_tables LOOP
    IF to_regclass('public.' || commercial_table) IS NULL THEN
      RAISE EXCEPTION 'commercial API revoke refuses to continue because public.% is absent', commercial_table;
    END IF;
    EXECUTE format(
      'REVOKE ALL ON TABLE public.%I FROM anon, authenticated, service_role, PUBLIC',
      commercial_table
    );
  END LOOP;

  SELECT count(*) INTO remaining
  FROM information_schema.role_table_grants
  WHERE table_schema = 'public'
    AND table_name = ANY (commercial_tables)
    AND grantee IN ('anon', 'authenticated', 'service_role', 'PUBLIC');

  IF remaining <> 0 THEN
    RAISE EXCEPTION 'commercial API roles still hold % grant(s) on commercial tables', remaining;
  END IF;

  SELECT count(*) INTO remaining
  FROM information_schema.role_table_grants
  WHERE table_schema = 'public'
    AND table_name = 'commercial_audit'
    AND grantee IN ('anon', 'authenticated', 'service_role', 'PUBLIC')
    AND privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER');

  IF remaining <> 0 THEN
    RAISE EXCEPTION 'commercial_audit is still granted to an API role';
  END IF;

  SELECT count(DISTINCT privilege_type) INTO remaining
  FROM information_schema.role_table_grants
  WHERE table_schema = 'public'
    AND table_name = 'commercial_audit'
    AND grantee = 'commercial_runtime'
    AND privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE');

  IF remaining <> 4 THEN
    RAISE EXCEPTION 'commercial_runtime lost a required privilege on commercial_audit';
  END IF;

  SELECT count(*) INTO remaining
  FROM information_schema.role_table_grants
  WHERE table_schema = 'public'
    AND table_name = 'commercial_audit'
    AND grantee = 'commercial_runtime'
    AND privilege_type = 'TRUNCATE';

  IF remaining <> 0 THEN
    RAISE EXCEPTION 'commercial_runtime can truncate commercial_audit';
  END IF;
END
$body$;

COMMIT;
