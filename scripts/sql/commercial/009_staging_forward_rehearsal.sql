-- Staging rehearsal of the forward commercial migration.
-- Refuses production project tssvlflebugqhtogqdfs.
-- The operator must set commercial.expected_project_ref to kifelefcrypszqmelokc
-- or disposable_local. Staging must be database postgres.
-- Re-applies additive columns, append-only audit triggers, and the runtime
-- insert/select grant. It does not DELETE, TRUNCATE, or DROP commercial tables.
-- Existing prices, costs, audit rows, and KPI versions stay.
-- 007_production_business_completion.sql is not this file and is not applied here.
-- 099_rollback_draft.sql is not the rollback.

BEGIN;

DO $guard$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
BEGIN
  IF expected IS NULL OR btrim(expected) = '' THEN
    RAISE EXCEPTION '009 requires commercial.expected_project_ref';
  END IF;
  IF expected = 'tssvlflebugqhtogqdfs' THEN
    RAISE EXCEPTION '009 refuses production project tssvlflebugqhtogqdfs';
  END IF;
  IF expected NOT IN ('kifelefcrypszqmelokc', 'disposable_local') THEN
    RAISE EXCEPTION '009 refuses unexpected project ref %', expected;
  END IF;
  IF expected = 'kifelefcrypszqmelokc' AND current_database() <> 'postgres' THEN
    RAISE EXCEPTION '009 refuses a staging database other than postgres';
  END IF;
END
$guard$;

ALTER TABLE public.commercial_price_versions
  ADD COLUMN IF NOT EXISTS billing_shape TEXT NOT NULL DEFAULT 'recurring';

ALTER TABLE public.commercial_price_versions
  ADD COLUMN IF NOT EXISTS package_keys TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.commercial_kpi_targets
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE public.commercial_cost_lines
  ADD COLUMN IF NOT EXISTS entered_by TEXT;

ALTER TABLE public.commercial_cost_lines
  ADD COLUMN IF NOT EXISTS effective_on DATE;

ALTER TABLE public.commercial_partners
  ADD COLUMN IF NOT EXISTS assigned_offer_key TEXT;

CREATE OR REPLACE FUNCTION public.commercial_audit_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $fn$
BEGIN
  RAISE EXCEPTION 'commercial_audit is append-only';
END;
$fn$;

DROP TRIGGER IF EXISTS commercial_audit_no_update ON public.commercial_audit;
CREATE TRIGGER commercial_audit_no_update
  BEFORE UPDATE OR DELETE ON public.commercial_audit
  FOR EACH ROW
  EXECUTE PROCEDURE public.commercial_audit_immutable();

DROP TRIGGER IF EXISTS commercial_audit_no_truncate ON public.commercial_audit;
CREATE TRIGGER commercial_audit_no_truncate
  BEFORE TRUNCATE ON public.commercial_audit
  FOR EACH STATEMENT
  EXECUTE PROCEDURE public.commercial_audit_immutable();

DO $runtime$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'commercial_runtime') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public.commercial_audit FROM commercial_runtime;
    GRANT SELECT, INSERT ON TABLE public.commercial_audit TO commercial_runtime;
    DROP POLICY IF EXISTS commercial_runtime_all ON public.commercial_audit;
    DROP POLICY IF EXISTS commercial_runtime_read ON public.commercial_audit;
    DROP POLICY IF EXISTS commercial_runtime_append ON public.commercial_audit;
    CREATE POLICY commercial_runtime_read ON public.commercial_audit
      FOR SELECT TO commercial_runtime USING (true);
    CREATE POLICY commercial_runtime_append ON public.commercial_audit
      FOR INSERT TO commercial_runtime WITH CHECK (true);
  END IF;
END
$runtime$;

COMMIT;
