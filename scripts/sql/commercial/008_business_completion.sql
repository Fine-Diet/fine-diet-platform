-- Staging completion columns only.
-- Refuses production project tssvlflebugqhtogqdfs.
-- The operator must set commercial.expected_project_ref in this session
-- to kifelefcrypszqmelokc or disposable_local before running this file.
-- Adds nullable period and assignment columns. It does not delete rows,
-- change audit privileges, activate prices, or write CMS checkout tables.
-- 099_rollback_draft.sql is not the rollback for a hosted database.
-- 007_production_business_completion.sql is not this file and is not applied here.

BEGIN;

DO $guard$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
BEGIN
  IF expected IS NULL OR btrim(expected) = '' THEN
    RAISE EXCEPTION '008 requires commercial.expected_project_ref';
  END IF;
  IF expected = 'tssvlflebugqhtogqdfs' THEN
    RAISE EXCEPTION '008 refuses production project tssvlflebugqhtogqdfs';
  END IF;
  IF expected NOT IN ('kifelefcrypszqmelokc', 'disposable_local') THEN
    RAISE EXCEPTION '008 refuses unexpected project ref %', expected;
  END IF;
  IF expected = 'kifelefcrypszqmelokc' AND current_database() <> 'postgres' THEN
    RAISE EXCEPTION '008 refuses a staging database other than postgres';
  END IF;
END
$guard$;

ALTER TABLE public.commercial_cost_lines
  ADD COLUMN IF NOT EXISTS effective_on DATE;

ALTER TABLE public.commercial_partners
  ADD COLUMN IF NOT EXISTS assigned_offer_key TEXT;

COMMENT ON COLUMN public.commercial_cost_lines.effective_on IS
  'America/Chicago calendar day for period matching. A null day is excluded from a filtered period and is not a zero.';

COMMENT ON COLUMN public.commercial_partners.assigned_offer_key IS
  'Internal offer assignment. Null until recorded. This does not activate a price, send a message, or create a payout.';

COMMIT;
