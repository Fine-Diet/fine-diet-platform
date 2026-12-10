-- Additive campaign expenditure from scoped native reports. The operator sets
-- commercial.expected_project_ref in the independently verified SQL session.
BEGIN;

DO $guard$
DECLARE
  expected text := current_setting('commercial.expected_project_ref', true);
BEGIN
  IF expected IS NULL OR expected NOT IN ('disposable_local', 'tssvlflebugqhtogqdfs') THEN
    RAISE EXCEPTION '015 requires the reviewed production or disposable local target';
  END IF;
  IF expected = 'tssvlflebugqhtogqdfs' AND (
      current_database() <> 'postgres'
      OR to_regclass('supabase_migrations.schema_migrations') IS NULL
      OR to_regprocedure('public.commercial_observed_cash_summary(date,date,timestamptz)') IS NULL
      OR to_regprocedure('public.marketing_measured_report(date,date,text,text,text,text,text,integer,timestamptz)') IS NULL
  ) THEN
    RAISE EXCEPTION '015 requires the verified B3 production baseline';
  END IF;
END
$guard$;

CREATE TABLE IF NOT EXISTS public.commercial_ad_spend_imports (
  platform text NOT NULL CHECK (platform IN ('google', 'meta')),
  account_id text NOT NULL CHECK (
    (platform = 'google' AND account_id ~ '^[0-9]{10}$' AND account_id <> '8060419635')
    OR (platform = 'meta' AND account_id = '533815471008019')
  ),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  exported_at timestamptz NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now(),
  imported_by uuid NOT NULL,
  report_from date NOT NULL,
  report_to date NOT NULL,
  row_count integer NOT NULL CHECK (row_count BETWEEN 1 AND 2000),
  CHECK (report_from <= report_to AND report_to < (exported_at AT TIME ZONE 'America/Chicago')::date),
  PRIMARY KEY (platform, account_id, sha256, exported_at)
);

CREATE TABLE IF NOT EXISTS public.commercial_ad_spend_daily (
  platform text NOT NULL,
  account_id text NOT NULL,
  campaign_id text NOT NULL CHECK (campaign_id ~ '^[0-9]{1,24}$'),
  campaign_key text NOT NULL CHECK (campaign_key ~ '^[a-z0-9][a-z0-9_-]{0,63}$' AND campaign_key NOT IN ('none', 'unregistered')),
  day date NOT NULL,
  source_timezone text NOT NULL DEFAULT 'America/Chicago' CHECK (source_timezone = 'America/Chicago'),
  currency text NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  cost_cents bigint NOT NULL CHECK (cost_cents BETWEEN 0 AND 1000000000000),
  impressions integer NOT NULL CHECK (impressions >= 0),
  clicks integer NOT NULL CHECK (clicks >= 0),
  click_metric text NOT NULL CHECK ((platform = 'google' AND click_metric = 'Clicks') OR (platform = 'meta' AND click_metric = 'Link clicks')),
  report_sha256 text NOT NULL,
  reported_at timestamptz NOT NULL,
  CHECK (day < (reported_at AT TIME ZONE source_timezone)::date),
  PRIMARY KEY (platform, account_id, campaign_id, day),
  FOREIGN KEY (platform, account_id, report_sha256, reported_at)
    REFERENCES public.commercial_ad_spend_imports(platform, account_id, sha256, exported_at)
);

CREATE INDEX IF NOT EXISTS commercial_ad_spend_daily_period ON public.commercial_ad_spend_daily (day);
CREATE INDEX IF NOT EXISTS commercial_ad_spend_daily_report ON public.commercial_ad_spend_daily (platform, account_id, report_sha256, reported_at);
CREATE INDEX IF NOT EXISTS commercial_ad_spend_imports_latest ON public.commercial_ad_spend_imports (imported_at DESC);

ALTER TABLE public.commercial_ad_spend_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_ad_spend_imports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commercial_ad_spend_daily, public.commercial_ad_spend_imports FROM PUBLIC, anon, authenticated, service_role, commercial_runtime;
GRANT SELECT, INSERT ON public.commercial_ad_spend_daily, public.commercial_ad_spend_imports TO commercial_runtime;
GRANT UPDATE (cost_cents, impressions, clicks, report_sha256, reported_at) ON public.commercial_ad_spend_daily TO commercial_runtime;

DROP POLICY IF EXISTS commercial_ad_spend_daily_read ON public.commercial_ad_spend_daily;
CREATE POLICY commercial_ad_spend_daily_read ON public.commercial_ad_spend_daily FOR SELECT TO commercial_runtime USING (true);
DROP POLICY IF EXISTS commercial_ad_spend_daily_insert ON public.commercial_ad_spend_daily;
CREATE POLICY commercial_ad_spend_daily_insert ON public.commercial_ad_spend_daily FOR INSERT TO commercial_runtime WITH CHECK (true);
DROP POLICY IF EXISTS commercial_ad_spend_daily_update ON public.commercial_ad_spend_daily;
CREATE POLICY commercial_ad_spend_daily_update ON public.commercial_ad_spend_daily FOR UPDATE TO commercial_runtime USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS commercial_ad_spend_imports_read ON public.commercial_ad_spend_imports;
CREATE POLICY commercial_ad_spend_imports_read ON public.commercial_ad_spend_imports FOR SELECT TO commercial_runtime USING (true);
DROP POLICY IF EXISTS commercial_ad_spend_imports_insert ON public.commercial_ad_spend_imports;
CREATE POLICY commercial_ad_spend_imports_insert ON public.commercial_ad_spend_imports FOR INSERT TO commercial_runtime WITH CHECK (true);

COMMIT;
