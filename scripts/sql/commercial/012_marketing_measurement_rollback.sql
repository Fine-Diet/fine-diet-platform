-- Rollback for 012_marketing_measurement.sql (staging or disposable only).
-- Refuses production project tssvlflebugqhtogqdfs.
-- Drops only the marketing_* objects 012 created. Raw marketing rows and
-- rollups are deleted with them; no source table is touched.

BEGIN;

DO $guard$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
BEGIN
  IF expected IS NULL OR btrim(expected) = '' THEN
    RAISE EXCEPTION '012 rollback requires commercial.expected_project_ref';
  END IF;
  IF expected = 'tssvlflebugqhtogqdfs' THEN
    RAISE EXCEPTION '012 rollback refuses production project tssvlflebugqhtogqdfs';
  END IF;
  IF expected NOT IN ('kifelefcrypszqmelokc', 'disposable_local') THEN
    RAISE EXCEPTION '012 rollback refuses unexpected project ref %', expected;
  END IF;
  IF expected = 'kifelefcrypszqmelokc' AND current_database() <> 'postgres' THEN
    RAISE EXCEPTION '012 rollback refuses a staging database other than postgres';
  END IF;
END
$guard$;

DROP FUNCTION IF EXISTS public.purge_marketing_raw(INTEGER);
DROP FUNCTION IF EXISTS public.marketing_measured_report(DATE, DATE, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.marketing_journey_outcomes(TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, TIMESTAMPTZ, TEXT);
DROP FUNCTION IF EXISTS public.record_marketing_checkout_link(UUID, TEXT);
DROP FUNCTION IF EXISTS public.record_marketing_event(UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN);

DROP TABLE IF EXISTS public.marketing_measurement_state;
DROP TABLE IF EXISTS public.marketing_cohort_rollups;
DROP TABLE IF EXISTS public.marketing_daily_rollups;
DROP TABLE IF EXISTS public.marketing_journey_links;
DROP TABLE IF EXISTS public.marketing_events;
DROP TABLE IF EXISTS public.marketing_journeys;

COMMIT;
