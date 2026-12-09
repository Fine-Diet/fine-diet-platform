-- Rollback for 013_commercial_payment_role.sql.
-- Staging project kifelefcrypszqmelokc, or disposable_local, in this same session.
-- Refuses production project tssvlflebugqhtogqdfs.
-- Drops the role column, its check, and the aggregate function.
-- Charge rows, amounts, checkout sessions, and every other column stay.

BEGIN;

DO $guard$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
BEGIN
  IF expected IS NULL OR btrim(expected) = '' THEN
    RAISE EXCEPTION '013 rollback requires commercial.expected_project_ref';
  END IF;
  IF expected = 'tssvlflebugqhtogqdfs' THEN
    RAISE EXCEPTION '013 rollback refuses production project tssvlflebugqhtogqdfs';
  END IF;
  IF expected NOT IN ('kifelefcrypszqmelokc', 'disposable_local') THEN
    RAISE EXCEPTION '013 rollback refuses unexpected project ref %', expected;
  END IF;
  IF expected = 'kifelefcrypszqmelokc' AND current_database() <> 'postgres' THEN
    RAISE EXCEPTION '013 rollback refuses a staging database other than postgres';
  END IF;
  IF to_regclass('public.commercial_amount_facts') IS NULL THEN
    RAISE EXCEPTION '013 rollback requires public.commercial_amount_facts';
  END IF;
END
$guard$;

DROP FUNCTION IF EXISTS public.commercial_observed_cash_summary();

ALTER TABLE public.commercial_amount_facts
  DROP CONSTRAINT IF EXISTS commercial_amount_facts_payment_role_check;

ALTER TABLE public.commercial_amount_facts
  DROP COLUMN IF EXISTS payment_role;

COMMIT;
