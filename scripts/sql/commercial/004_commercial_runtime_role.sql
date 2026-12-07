-- Least-privilege runtime role for the commercial store.
-- Apply only after the staging or authorized identity proof.
-- This file sets no credential and drops no table.
-- The role does not own the tables and does not bypass row level security.
-- scripts/sql/commercial/099_rollback_draft.sql is not part of this role.

BEGIN;

DO $body$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'commercial_runtime') THEN
    CREATE ROLE commercial_runtime
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS
      NOREPLICATION;
  ELSE
    ALTER ROLE commercial_runtime
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOBYPASSRLS
      NOREPLICATION;
  END IF;
END
$body$;

REVOKE ALL ON DATABASE postgres FROM commercial_runtime;
GRANT CONNECT ON DATABASE postgres TO commercial_runtime;
REVOKE CREATE ON SCHEMA public FROM commercial_runtime;
GRANT USAGE ON SCHEMA public TO commercial_runtime;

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
BEGIN
  FOREACH commercial_table IN ARRAY commercial_tables LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM commercial_runtime', commercial_table);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO commercial_runtime', commercial_table);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', commercial_table);
    EXECUTE format('DROP POLICY IF EXISTS commercial_runtime_all ON public.%I', commercial_table);
    EXECUTE format(
      'CREATE POLICY commercial_runtime_all ON public.%I FOR ALL TO commercial_runtime USING (true) WITH CHECK (true)',
      commercial_table
    );
  END LOOP;
END
$body$;

COMMIT;
