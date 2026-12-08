-- Staging read grant for missing-transaction reconciliation.
-- commercial_runtime may read stripe_checkout_session_id on the two source
-- tables so the existing measured report can count a completed checkout with
-- no purchase and a purchase with no completed checkout.
-- It does not grant a person identifier, an email, event metadata, or any write privilege.
-- Refuses production project tssvlflebugqhtogqdfs.
-- 007_production_business_completion.sql carries the same column for a later
-- production authorization. This file is not that migration and is not 099.

BEGIN;

SELECT set_config('commercial.expected_project_ref', 'kifelefcrypszqmelokc', true);

DO $guard$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
BEGIN
  IF expected IS NULL OR btrim(expected) = '' THEN
    RAISE EXCEPTION '011 requires commercial.expected_project_ref';
  END IF;
  IF expected = 'tssvlflebugqhtogqdfs' THEN
    RAISE EXCEPTION '011 refuses production project tssvlflebugqhtogqdfs';
  END IF;
  IF expected <> 'kifelefcrypszqmelokc' THEN
    RAISE EXCEPTION '011 refuses unexpected project ref %', expected;
  END IF;
  IF current_database() <> 'postgres' THEN
    RAISE EXCEPTION '011 refuses a staging database other than postgres';
  END IF;
END
$guard$;

GRANT SELECT (stripe_checkout_session_id) ON public.checkout_events TO commercial_runtime;
GRANT SELECT (stripe_checkout_session_id) ON public.stripe_offer_instances TO commercial_runtime;

COMMIT;
