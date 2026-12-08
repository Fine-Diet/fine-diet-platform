-- Separately reviewed production migration. Do not apply it from staging.
-- This file is not 006, not 008, and not 099_rollback_draft.sql.
-- It preserves existing commercial rows. It does not DELETE, TRUNCATE, or DROP
-- commercial tables. It does not activate a Stripe price, send a message, or pay anyone.
-- The operator must set commercial.expected_project_ref to tssvlflebugqhtogqdfs
-- and current_database() must be postgres. Any other ref, including staging
-- kifelefcrypszqmelokc, is refused.
-- The rollback, if a later authorized production step needs one, is
-- 007_production_rollback.sql. 099 is not the rollback.

BEGIN;

DO $guard$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
BEGIN
  IF expected IS NULL OR btrim(expected) = '' THEN
    RAISE EXCEPTION '007 requires commercial.expected_project_ref';
  END IF;
  IF expected = 'kifelefcrypszqmelokc' OR expected = 'disposable_local' THEN
    RAISE EXCEPTION '007 refuses staging and disposable project ref %', expected;
  END IF;
  IF expected <> 'tssvlflebugqhtogqdfs' THEN
    RAISE EXCEPTION '007 refuses unexpected project ref %', expected;
  END IF;
  IF current_database() <> 'postgres' THEN
    RAISE EXCEPTION '007 refuses a production database other than postgres';
  END IF;
END
$guard$;

ALTER TABLE public.commercial_price_versions
  ADD COLUMN IF NOT EXISTS billing_shape TEXT NOT NULL DEFAULT 'recurring';

ALTER TABLE public.commercial_price_versions
  ADD COLUMN IF NOT EXISTS package_keys TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.commercial_price_versions
  DROP CONSTRAINT IF EXISTS commercial_price_versions_interval_check;

ALTER TABLE public.commercial_price_versions
  DROP CONSTRAINT IF EXISTS commercial_prices_term;

ALTER TABLE public.commercial_price_versions
  DROP CONSTRAINT IF EXISTS commercial_prices_package_keys;

ALTER TABLE public.commercial_price_versions
  DROP CONSTRAINT IF EXISTS commercial_price_versions_billing_shape_check;

ALTER TABLE public.commercial_price_versions
  ADD CONSTRAINT commercial_price_versions_interval_check CHECK (
    interval IN ('annual', 'quarterly', 'monthly_held', 'one_time', 'package')
  );

ALTER TABLE public.commercial_price_versions
  ADD CONSTRAINT commercial_price_versions_billing_shape_check CHECK (
    billing_shape IN ('recurring', 'one_time', 'package')
  );

ALTER TABLE public.commercial_price_versions
  ADD CONSTRAINT commercial_prices_term CHECK (
    (billing_shape = 'recurring' AND interval = 'annual' AND term_months = 12 AND classification = 'standard')
    OR (billing_shape = 'recurring' AND interval = 'quarterly' AND term_months = 3 AND classification = 'standard')
    OR (billing_shape = 'recurring' AND interval = 'monthly_held' AND term_months = 1 AND classification = 'held')
    OR (billing_shape = 'one_time' AND interval = 'one_time' AND term_months = 0 AND classification = 'standard')
    OR (billing_shape = 'package' AND interval = 'package' AND term_months = 0 AND classification = 'standard')
  );

CREATE OR REPLACE FUNCTION public.commercial_package_keys_ok(keys text[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $fn$
  SELECT keys IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM unnest(keys) AS package_key
      WHERE package_key !~ '^(entitlement|offer):[a-z0-9][a-z0-9_-]{0,80}$'
    )
$fn$;

ALTER TABLE public.commercial_price_versions
  ADD CONSTRAINT commercial_prices_package_keys CHECK (
    public.commercial_package_keys_ok(package_keys)
    AND (
      (billing_shape = 'package' AND cardinality(package_keys) > 0)
      OR (billing_shape <> 'package' AND cardinality(package_keys) = 0)
    )
  );

ALTER TABLE public.commercial_kpi_targets
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE public.commercial_kpi_targets
  DROP CONSTRAINT IF EXISTS commercial_kpi_targets_version_check;

ALTER TABLE public.commercial_kpi_targets
  ADD CONSTRAINT commercial_kpi_targets_version_check CHECK (version >= 1);

ALTER TABLE public.commercial_cost_lines
  ADD COLUMN IF NOT EXISTS entered_by TEXT;

ALTER TABLE public.commercial_cost_lines
  ADD COLUMN IF NOT EXISTS effective_on DATE;

ALTER TABLE public.commercial_partners
  ADD COLUMN IF NOT EXISTS assigned_offer_key TEXT;

ALTER TABLE public.commercial_cost_lines
  DROP CONSTRAINT IF EXISTS commercial_cost_lines_kind_check;

ALTER TABLE public.commercial_cost_lines
  DROP CONSTRAINT IF EXISTS commercial_cost_lines_source_check;

ALTER TABLE public.commercial_cost_lines
  DROP CONSTRAINT IF EXISTS commercial_costs_not_stored;

ALTER TABLE public.commercial_cost_lines
  ADD CONSTRAINT commercial_cost_lines_kind_check CHECK (
    kind IN (
      'processing',
      'delivery',
      'trial',
      'commission_liability',
      'overhead',
      'practitioner_replacement'
    )
  );

ALTER TABLE public.commercial_cost_lines
  ADD CONSTRAINT commercial_cost_lines_source_check CHECK (
    source IN ('not_stored', 'governed_input')
  );

ALTER TABLE public.commercial_cost_lines
  ADD CONSTRAINT commercial_costs_not_stored CHECK (
    (source = 'not_stored' AND amount_cents IS NULL AND entered_by IS NULL)
    OR (
      source = 'governed_input'
      AND amount_cents IS NOT NULL
      AND amount_cents >= 0
      AND length(btrim(note)) > 0
      AND entered_by IS NOT NULL
      AND kind <> 'commission_liability'
    )
  );

COMMENT ON TABLE public.commercial_cost_lines IS
  'Missing costs stay null. A governed input is an entered amount with a note and an actor. Practitioner replacement is a contribution input. Contribution is not company operating margin. Commission liability is not entered here.';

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

DO $catalog$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
  catalog_table text;
BEGIN
  IF expected <> 'tssvlflebugqhtogqdfs' THEN
    RAISE EXCEPTION '007 catalog grants refuse project ref %', expected;
  END IF;
  IF to_regclass('public.offers') IS NULL THEN
    RAISE NOTICE '007 skipped CMS grants because public.offers is not installed on this database';
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'commercial_runtime') THEN
    RAISE EXCEPTION '007 production grants require commercial_runtime';
  END IF;

  EXECUTE $fn$
    CREATE OR REPLACE FUNCTION public.commercial_offer_price_presence(target_offer_key text)
    RETURNS TABLE (has_stripe_price boolean, has_phase_prices boolean)
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = public
    AS $body$
      SELECT
        (stripe_price_id IS NOT NULL AND length(btrim(stripe_price_id)) > 0),
        (stripe_phase_price_ids IS NOT NULL AND cardinality(stripe_phase_price_ids) > 0)
      FROM public.offers
      WHERE offers.offer_key = target_offer_key
    $body$
  $fn$;

  REVOKE ALL ON FUNCTION public.commercial_offer_price_presence(text) FROM PUBLIC;
  GRANT EXECUTE ON FUNCTION public.commercial_offer_price_presence(text) TO commercial_runtime;

  IF to_regclass('public.price_options') IS NULL
    OR to_regclass('public.offer_entitlements') IS NULL
    OR to_regclass('public.start_pages') IS NULL
    OR to_regclass('public.checkout_events') IS NULL
    OR to_regclass('public.assessment_sessions') IS NULL
    OR to_regclass('public.stripe_offer_instances') IS NULL
    OR to_regclass('public.people_events') IS NULL
    OR to_regclass('public.person_entitlements') IS NULL THEN
    RAISE EXCEPTION '007 production grants require the canonical CMS tables';
  END IF;

  REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE
    public.offers,
    public.price_options,
    public.offer_entitlements,
    public.start_pages,
    public.checkout_events,
    public.assessment_sessions,
    public.stripe_offer_instances,
    public.people_events,
    public.person_entitlements
  FROM commercial_runtime;

  GRANT SELECT (offer_key, name, is_active, billing_model, trial_period_days)
    ON public.offers TO commercial_runtime;
  GRANT SELECT (price_option_key, offer_key, name, billing_model, is_active, sort_order, trial_period_days)
    ON public.price_options TO commercial_runtime;
  GRANT SELECT (offer_key, entitlement_key, duration_days, is_active)
    ON public.offer_entitlements TO commercial_runtime;
  GRANT SELECT (slug, route_path, status, primary_offer_key, price_option_keys)
    ON public.start_pages TO commercial_runtime;
  GRANT SELECT (event_type, offer_key, placement, source, utm_source, utm_medium, utm_campaign, created_at, stripe_checkout_session_id)
    ON public.checkout_events TO commercial_runtime;
  GRANT SELECT (status, assessment_type, assessment_version, last_question_index, started_at)
    ON public.assessment_sessions TO commercial_runtime;
  GRANT SELECT (offer_key, price_option_key, status, created_at, stripe_checkout_session_id)
    ON public.stripe_offer_instances TO commercial_runtime;
  GRANT SELECT (event_type, created_at)
    ON public.people_events TO commercial_runtime;
  GRANT SELECT (entitlement_key, is_active, starts_at, ends_at)
    ON public.person_entitlements TO commercial_runtime;

  FOREACH catalog_table IN ARRAY ARRAY[
    'offers',
    'price_options',
    'offer_entitlements',
    'start_pages',
    'checkout_events',
    'assessment_sessions',
    'stripe_offer_instances',
    'people_events',
    'person_entitlements'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS commercial_runtime_catalog_read ON public.%I', catalog_table);
    EXECUTE format(
      'CREATE POLICY commercial_runtime_catalog_read ON public.%I FOR SELECT TO commercial_runtime USING (true)',
      catalog_table
    );
  END LOOP;

  IF to_regclass('public.waitlist') IS NULL THEN
    RAISE NOTICE '007 skipped waitlist grants because public.waitlist is not installed';
  ELSE
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.waitlist FROM commercial_runtime;
    GRANT SELECT (source, created_at) ON public.waitlist TO commercial_runtime;
    EXECUTE 'DROP POLICY IF EXISTS commercial_runtime_catalog_read ON public.waitlist';
    EXECUTE 'CREATE POLICY commercial_runtime_catalog_read ON public.waitlist FOR SELECT TO commercial_runtime USING (true)';
  END IF;
END
$catalog$;

COMMIT;
