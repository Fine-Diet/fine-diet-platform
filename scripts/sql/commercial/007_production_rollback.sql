-- This file is not the routine production rollback.
-- Use scripts/sql/commercial/010_routine_rollback.sql for a routine rollback.
-- That routine file keeps audit rows, KPI version history, and commercial records.
-- This file can drop the KPI version column and restore UPDATE and DELETE on
-- commercial_audit. Do not run it as the way back from a normal release.
--
-- Data-preserving rollback for 007_production_business_completion.sql.
-- This file is not 099_rollback_draft.sql. It does not drop commercial tables
-- and it does not delete commercial rows.
-- It runs only when commercial.expected_project_ref is tssvlflebugqhtogqdfs
-- and current_database() is postgres.
-- If a stored price uses one_time or package, a billing shape other than
-- recurring, a governed cost, a practitioner replacement cost, a dated cost,
-- or a partner assignment, the transaction raises and changes nothing.
-- Otherwise it restores the pre-007 checks and audit privileges and drops
-- only the columns and functions 007 added. Existing commercial rows stay.

BEGIN;

DO $guard$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
BEGIN
  IF expected IS NULL OR btrim(expected) = '' THEN
    RAISE EXCEPTION '007 rollback requires commercial.expected_project_ref';
  END IF;
  IF expected = 'kifelefcrypszqmelokc' OR expected = 'disposable_local' THEN
    RAISE EXCEPTION '007 rollback refuses staging and disposable project ref %', expected;
  END IF;
  IF expected <> 'tssvlflebugqhtogqdfs' THEN
    RAISE EXCEPTION '007 rollback refuses unexpected project ref %', expected;
  END IF;
  IF current_database() <> 'postgres' THEN
    RAISE EXCEPTION '007 rollback refuses a database other than postgres';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'commercial_price_versions'
      AND column_name = 'billing_shape'
  ) THEN
    RAISE EXCEPTION '007 rollback found no billing_shape column. 007 was not applied. Nothing was changed.';
  END IF;
END
$guard$;

DO $preserve$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.commercial_price_versions
    WHERE interval IN ('one_time', 'package')
      OR billing_shape IS DISTINCT FROM 'recurring'
  ) THEN
    RAISE EXCEPTION '007 rollback refuses flexible prices. No rows were deleted.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.commercial_cost_lines
    WHERE kind = 'practitioner_replacement'
      OR source = 'governed_input'
  ) THEN
    RAISE EXCEPTION '007 rollback refuses governed or practitioner replacement costs. No rows were deleted.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.commercial_cost_lines WHERE effective_on IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM public.commercial_partners WHERE assigned_offer_key IS NOT NULL
  ) THEN
    RAISE EXCEPTION '007 rollback refuses dated costs or partner assignments. No rows were deleted.';
  END IF;
END
$preserve$;

DROP TRIGGER IF EXISTS commercial_audit_no_update ON public.commercial_audit;
DROP TRIGGER IF EXISTS commercial_audit_no_truncate ON public.commercial_audit;
DROP FUNCTION IF EXISTS public.commercial_audit_immutable();

DO $runtime$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'commercial_runtime') THEN
    GRANT UPDATE, DELETE ON TABLE public.commercial_audit TO commercial_runtime;
    DROP POLICY IF EXISTS commercial_runtime_read ON public.commercial_audit;
    DROP POLICY IF EXISTS commercial_runtime_append ON public.commercial_audit;
    DROP POLICY IF EXISTS commercial_runtime_all ON public.commercial_audit;
    CREATE POLICY commercial_runtime_all ON public.commercial_audit
      FOR ALL TO commercial_runtime USING (true) WITH CHECK (true);
  END IF;
END
$runtime$;

DO $catalog$
DECLARE
  catalog_table text;
BEGIN
  FOREACH catalog_table IN ARRAY ARRAY[
    'offers',
    'price_options',
    'offer_entitlements',
    'start_pages',
    'checkout_events',
    'assessment_sessions',
    'stripe_offer_instances',
    'people_events',
    'person_entitlements',
    'waitlist'
  ]
  LOOP
    IF to_regclass(format('public.%I', catalog_table)) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS commercial_runtime_catalog_read ON public.%I', catalog_table);
    END IF;
  END LOOP;
  DROP FUNCTION IF EXISTS public.commercial_offer_price_presence(text);
END
$catalog$;

ALTER TABLE public.commercial_price_versions
  DROP CONSTRAINT IF EXISTS commercial_prices_package_keys;

ALTER TABLE public.commercial_price_versions
  DROP CONSTRAINT IF EXISTS commercial_prices_term;

ALTER TABLE public.commercial_price_versions
  DROP CONSTRAINT IF EXISTS commercial_price_versions_billing_shape_check;

ALTER TABLE public.commercial_price_versions
  DROP CONSTRAINT IF EXISTS commercial_price_versions_interval_check;

DROP FUNCTION IF EXISTS public.commercial_package_keys_ok(text[]);

ALTER TABLE public.commercial_price_versions
  DROP COLUMN IF EXISTS package_keys;

ALTER TABLE public.commercial_price_versions
  DROP COLUMN IF EXISTS billing_shape;

ALTER TABLE public.commercial_price_versions
  ADD CONSTRAINT commercial_price_versions_interval_check CHECK (
    interval IN ('annual', 'quarterly', 'monthly_held')
  );

ALTER TABLE public.commercial_price_versions
  ADD CONSTRAINT commercial_prices_term CHECK (
    (interval = 'annual' AND term_months = 12 AND classification = 'standard')
    OR (interval = 'quarterly' AND term_months = 3 AND classification = 'standard')
    OR (interval = 'monthly_held' AND term_months = 1 AND classification = 'held')
  );

ALTER TABLE public.commercial_cost_lines
  DROP CONSTRAINT IF EXISTS commercial_costs_not_stored;

ALTER TABLE public.commercial_cost_lines
  DROP CONSTRAINT IF EXISTS commercial_cost_lines_source_check;

ALTER TABLE public.commercial_cost_lines
  DROP CONSTRAINT IF EXISTS commercial_cost_lines_kind_check;

ALTER TABLE public.commercial_cost_lines
  ADD CONSTRAINT commercial_cost_lines_kind_check CHECK (
    kind IN ('processing', 'delivery', 'trial', 'commission_liability', 'overhead')
  );

ALTER TABLE public.commercial_cost_lines
  ADD CONSTRAINT commercial_cost_lines_source_check CHECK (source = 'not_stored');

ALTER TABLE public.commercial_cost_lines
  ADD CONSTRAINT commercial_costs_not_stored CHECK (amount_cents IS NULL);

ALTER TABLE public.commercial_cost_lines
  DROP COLUMN IF EXISTS entered_by;

ALTER TABLE public.commercial_cost_lines
  DROP COLUMN IF EXISTS effective_on;

ALTER TABLE public.commercial_partners
  DROP COLUMN IF EXISTS assigned_offer_key;

ALTER TABLE public.commercial_kpi_targets
  DROP CONSTRAINT IF EXISTS commercial_kpi_targets_version_check;

ALTER TABLE public.commercial_kpi_targets
  DROP COLUMN IF EXISTS version;

COMMIT;
