-- Additive payment role on the existing commercial amount ledger.
-- Staging project kifelefcrypszqmelokc, or disposable_local, in this same session.
-- Refuses production project tssvlflebugqhtogqdfs. This file is not a production migration.
--
-- The operator must set commercial.expected_project_ref before running it.
-- Preconditions: public.commercial_amount_facts already exists with id, kind,
-- source, checkout_session_id and amount_cents, and the four commercial roles exist.
-- It adds one nullable column and one check. Legacy rows stay NULL, which means
-- unknown. It does not classify old rows, grant access, or broaden table RLS.
--
-- A first role requires a checkout session. A renewal cannot have one, so it
-- cannot become a second paid_verified customer in the unchanged 30-day report.
-- The summary below is observed classified gross captured cents. It is not
-- total business revenue. Distinct paying persons and trial-to-paid outside
-- the acquisition window stay unavailable; a zero is not substituted.
--
-- Rollback: 013_commercial_payment_role_rollback.sql.

BEGIN;

DO $guard$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
  required text;
BEGIN
  IF expected IS NULL OR btrim(expected) = '' THEN
    RAISE EXCEPTION '013 requires commercial.expected_project_ref';
  END IF;
  IF expected = 'tssvlflebugqhtogqdfs' THEN
    RAISE EXCEPTION '013 refuses production project tssvlflebugqhtogqdfs';
  END IF;
  IF expected NOT IN ('kifelefcrypszqmelokc', 'disposable_local') THEN
    RAISE EXCEPTION '013 refuses unexpected project ref %', expected;
  END IF;
  IF expected = 'kifelefcrypszqmelokc' AND current_database() <> 'postgres' THEN
    RAISE EXCEPTION '013 refuses a staging database other than postgres';
  END IF;
  IF to_regclass('public.commercial_amount_facts') IS NULL THEN
    RAISE EXCEPTION '013 requires public.commercial_amount_facts; it does not create the ledger';
  END IF;
  FOREACH required IN ARRAY ARRAY['id', 'kind', 'source', 'checkout_session_id', 'amount_cents']
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'commercial_amount_facts' AND column_name = required
    ) THEN
      RAISE EXCEPTION '013 requires commercial_amount_facts.%', required;
    END IF;
  END LOOP;
  FOREACH required IN ARRAY ARRAY['commercial_runtime', 'service_role', 'anon', 'authenticated']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = required) THEN
      RAISE EXCEPTION '013 requires role %', required;
    END IF;
  END LOOP;
END
$guard$;

ALTER TABLE public.commercial_amount_facts
  ADD COLUMN IF NOT EXISTS payment_role TEXT;

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'commercial_amount_facts_payment_role_check'
      AND conrelid = 'public.commercial_amount_facts'::regclass
  ) THEN
    ALTER TABLE public.commercial_amount_facts
      ADD CONSTRAINT commercial_amount_facts_payment_role_check
      CHECK (
        payment_role IS NULL
        OR (
          kind = 'charge'
          AND source = 'stripe_amount_ledger'
          AND (
            (
              payment_role IN ('checkout_payment', 'subscription_initial', 'subscription_first_after_trial')
              AND checkout_session_id IS NOT NULL
            )
            OR (payment_role = 'subscription_renewal' AND checkout_session_id IS NULL)
          )
        )
      );
  END IF;
END
$constraint$;

COMMENT ON COLUMN public.commercial_amount_facts.payment_role IS
  'Null means unknown legacy cash. First roles require the original checkout. Renewal cash has no checkout session and is not a second acquisition.';

CREATE OR REPLACE FUNCTION public.commercial_observed_cash_summary()
RETURNS jsonb
LANGUAGE sql
STABLE
AS $fn$
  SELECT jsonb_build_object(
    'scope', 'observed_classified_gross_captured_cents',
    'not_total_business_revenue', true,
    'currency', 'usd',
    'checkout_payment_cents', COALESCE(SUM(amount_cents) FILTER (
      WHERE kind = 'charge' AND source = 'stripe_amount_ledger' AND payment_role = 'checkout_payment'), 0),
    'subscription_initial_cents', COALESCE(SUM(amount_cents) FILTER (
      WHERE kind = 'charge' AND source = 'stripe_amount_ledger' AND payment_role = 'subscription_initial'), 0),
    'subscription_first_after_trial_cents', COALESCE(SUM(amount_cents) FILTER (
      WHERE kind = 'charge' AND source = 'stripe_amount_ledger' AND payment_role = 'subscription_first_after_trial'), 0),
    'subscription_renewal_cents', COALESCE(SUM(amount_cents) FILTER (
      WHERE kind = 'charge' AND source = 'stripe_amount_ledger' AND payment_role = 'subscription_renewal'), 0),
    'unknown_legacy_cents', COALESCE(SUM(amount_cents) FILTER (
      WHERE kind = 'charge' AND source = 'stripe_amount_ledger' AND payment_role IS NULL), 0),
    'unknown_legacy_rows', COALESCE(COUNT(*) FILTER (
      WHERE kind = 'charge' AND source = 'stripe_amount_ledger' AND payment_role IS NULL), 0),
    'distinct_paying_persons', 'unavailable',
    'distinct_paying_persons_reason', 'a checkout count is not a person count; this ledger has no durable person id',
    'trial_to_paid_outside_acquisition_window', 'unavailable',
    'trial_to_paid_reason', 'needs the unchanged 30-day journey horizon joined to a first-after-trial charge; not reported as zero',
    'paid_verified_cohort', 'unchanged_separate_function',
    'no_backfill', true
  )
  FROM public.commercial_amount_facts;
$fn$;

REVOKE ALL ON FUNCTION public.commercial_observed_cash_summary()
  FROM PUBLIC, anon, authenticated, service_role, commercial_runtime;
GRANT EXECUTE ON FUNCTION public.commercial_observed_cash_summary() TO commercial_runtime;

COMMIT;
