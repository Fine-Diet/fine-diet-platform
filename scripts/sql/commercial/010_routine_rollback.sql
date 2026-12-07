-- Routine production rollback.
-- This is the rollback to use after 007_production_business_completion.sql.
-- 007_production_rollback.sql is not the routine rollback. 099_rollback_draft.sql
-- is not the rollback either.
-- This file does not DELETE, TRUNCATE, DROP, or update commercial rows.
-- Audit rows, KPI version history, and commercial records stay.
-- It does not restore UPDATE or DELETE on commercial_audit. The application
-- writer already inserts into that table and locks it in ROW EXCLUSIVE mode,
-- so returning to the previous application SHA does not require a wider grant.
-- The operator sets commercial.expected_project_ref to tssvlflebugqhtogqdfs
-- for production, or to kifelefcrypszqmelokc for a staging rehearsal.
-- current_database() must be postgres. A failed check changes nothing.

BEGIN;

DO $guard$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
  audit_rows bigint;
  kpi_versions bigint;
  commercial_rows bigint;
BEGIN
  IF expected IS NULL OR btrim(expected) = '' THEN
    RAISE EXCEPTION '010 requires commercial.expected_project_ref';
  END IF;
  IF expected = 'disposable_local' THEN
    RAISE EXCEPTION '010 refuses a disposable database. Nothing was changed.';
  END IF;
  IF expected NOT IN ('tssvlflebugqhtogqdfs', 'kifelefcrypszqmelokc') THEN
    RAISE EXCEPTION '010 refuses unexpected project ref %', expected;
  END IF;
  IF current_database() <> 'postgres' THEN
    RAISE EXCEPTION '010 refuses a database other than postgres. Nothing was changed.';
  END IF;
  IF to_regclass('public.commercial_audit') IS NULL
    OR to_regclass('public.commercial_offers') IS NULL
    OR to_regclass('public.commercial_kpi_targets') IS NULL THEN
    RAISE EXCEPTION '010 did not find the commercial records to keep. Nothing was changed.';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commercial_kpi_targets'
      AND column_name = 'version'
  ) THEN
    RAISE EXCEPTION '010 did not find KPI version history. Nothing was changed.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'commercial_audit_no_update'
      AND tgrelid = 'public.commercial_audit'::regclass
  ) THEN
    RAISE EXCEPTION '010 did not find the append-only audit trigger. Nothing was changed.';
  END IF;

  SELECT count(*) INTO audit_rows FROM public.commercial_audit;
  SELECT count(*) INTO kpi_versions FROM public.commercial_kpi_targets;
  SELECT count(*) INTO commercial_rows FROM public.commercial_offers;
  RAISE NOTICE '010 routine rollback keeps % audit rows, % KPI versions, and % commercial offers. No rows were deleted.',
    audit_rows, kpi_versions, commercial_rows;
END
$guard$;

COMMIT;
