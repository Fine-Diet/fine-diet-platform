-- Draft commercial management schema.
-- DO NOT RUN AGAINST HOSTED SUPABASE OR ANY PRODUCTION DATABASE.
-- This file is a local candidate only. It does not write the billing offers
-- table or price_options, does not create Stripe prices, and does not move money.
-- Affiliate Payout remains the owner of qualification, the ledger, and payout.
-- Apply only to a disposable local database after a separate authorization.

BEGIN;

CREATE TABLE IF NOT EXISTS public.commercial_offers (
  id TEXT PRIMARY KEY,
  offer_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN (
    'Nutrition OS',
    'Integrative Care',
    'Innovative Care',
    'Media & Sponsorships',
    'Affiliate, Commerce & Partnerships'
  )),
  acceptance TEXT NOT NULL CHECK (acceptance IN ('draft', 'under_review', 'accepted', 'rejected')),
  deployment TEXT NOT NULL CHECK (deployment IN ('not_deployed', 'submitted', 'verified_available', 'withdrawn')),
  channel_available BOOLEAN NOT NULL DEFAULT FALSE,
  waitlist_only BOOLEAN NOT NULL DEFAULT FALSE,
  live_activation_authorized BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT commercial_offers_not_activated CHECK (live_activation_authorized = FALSE)
);

CREATE TABLE IF NOT EXISTS public.commercial_price_versions (
  id TEXT PRIMARY KEY,
  offer_id TEXT NOT NULL REFERENCES public.commercial_offers(id),
  version INTEGER NOT NULL CHECK (version >= 1),
  name TEXT NOT NULL,
  interval TEXT NOT NULL CHECK (interval IN ('annual', 'quarterly', 'monthly_held')),
  term_months INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  trial_days INTEGER NOT NULL CHECK (trial_days >= 0),
  currency TEXT NOT NULL DEFAULT 'usd' CHECK (currency = 'usd'),
  classification TEXT NOT NULL CHECK (classification IN ('standard', 'held')),
  includes_baseline BOOLEAN NOT NULL,
  baseline_during_trial BOOLEAN NOT NULL,
  stripe_price_id TEXT,
  activation_authorized BOOLEAN NOT NULL DEFAULT FALSE,
  effective_from TIMESTAMPTZ,
  effective_to TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT commercial_prices_not_activated CHECK (
    stripe_price_id IS NULL AND activation_authorized = FALSE
  ),
  CONSTRAINT commercial_prices_baseline CHECK (
    includes_baseline = TRUE AND baseline_during_trial = FALSE
  ),
  CONSTRAINT commercial_prices_term CHECK (
    (interval = 'annual' AND term_months = 12 AND classification = 'standard')
    OR (interval = 'quarterly' AND term_months = 3 AND classification = 'standard')
    OR (interval = 'monthly_held' AND term_months = 1 AND classification = 'held')
  ),
  UNIQUE (offer_id, interval, version)
);

COMMENT ON TABLE public.commercial_price_versions IS
  'Versioned commercial prices. The full 21-Day Baseline is included in the paid term and excluded from the trial. Quarterly is a 3-month prepaid renewal, not an installment. This draft cannot store a Stripe price id.';

CREATE TABLE IF NOT EXISTS public.commercial_kpi_targets (
  id TEXT PRIMARY KEY,
  offer_id TEXT NOT NULL REFERENCES public.commercial_offers(id),
  label TEXT NOT NULL,
  comparator TEXT NOT NULL CHECK (comparator IN ('between', 'at_least', 'below')),
  low NUMERIC,
  high NUMERIC,
  unit TEXT NOT NULL CHECK (unit IN ('ratio', 'count', 'usd')),
  actual NUMERIC,
  actual_source TEXT
);

CREATE TABLE IF NOT EXISTS public.commercial_checkout_facts (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('checkout_started', 'checkout_completed', 'checkout_failed')),
  occurred_at TIMESTAMPTZ NOT NULL,
  offer_key TEXT,
  price_option_key TEXT,
  acquisition_source TEXT NOT NULL CHECK (acquisition_source IN ('organic', 'direct', 'email', 'social', 'affiliate', 'unknown')),
  access_channel TEXT NOT NULL CHECK (access_channel IN ('web', 'native', 'ai_agent', 'unknown')),
  placement TEXT,
  journey TEXT NOT NULL CHECK (journey IN ('direct', 'assisted', 'unknown'))
);

CREATE TABLE IF NOT EXISTS public.commercial_amount_facts (
  id TEXT PRIMARY KEY,
  stripe_object_id TEXT NOT NULL,
  checkout_session_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('charge', 'refund', 'dispute')),
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  occurred_at TIMESTAMPTZ NOT NULL,
  source TEXT NOT NULL CHECK (source = 'stripe_amount_ledger')
);

COMMENT ON TABLE public.commercial_amount_facts IS
  'Stored amounts only. Do not backfill from presentation prices. Affiliate Payout does not write this table.';

CREATE TABLE IF NOT EXISTS public.commercial_page_views (
  id TEXT PRIMARY KEY,
  route TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  acquisition_source TEXT NOT NULL,
  access_channel TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.commercial_landings (
  id TEXT PRIMARY KEY,
  route TEXT NOT NULL UNIQUE,
  version TEXT NOT NULL,
  classification TEXT NOT NULL,
  publication TEXT NOT NULL CHECK (publication IN ('draft', 'published', 'archived')),
  offer_key TEXT,
  primary_cta TEXT NOT NULL,
  objective TEXT NOT NULL,
  waitlist_only BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS public.commercial_assessment_observations (
  id TEXT PRIMARY KEY,
  occurred_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('completed', 'abandoned')),
  question_index INTEGER,
  version TEXT NOT NULL
);

COMMENT ON TABLE public.commercial_assessment_observations IS
  'Aggregate assessment facts. No answers, scores, avatars, or email addresses.';

CREATE TABLE IF NOT EXISTS public.commercial_partners (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('person', 'organization')),
  partnership TEXT NOT NULL CHECK (partnership IN ('affiliate', 'non_commission')),
  onboarding TEXT NOT NULL CHECK (onboarding IN (
    'invited', 'applied', 'in_review', 'approved', 'onboarding', 'active', 'paused', 'terminated'
  )),
  auth_user_id TEXT
);

CREATE TABLE IF NOT EXISTS public.commercial_agreements (
  id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL REFERENCES public.commercial_partners(id),
  title TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  status TEXT NOT NULL CHECK (status IN ('draft', 'signed', 'superseded')),
  effective_from TIMESTAMPTZ,
  effective_to TIMESTAMPTZ,
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (partner_id, version)
);

CREATE TABLE IF NOT EXISTS public.commercial_signoffs (
  id TEXT PRIMARY KEY,
  agreement_version_id TEXT NOT NULL REFERENCES public.commercial_agreements(id),
  actor_id TEXT NOT NULL,
  signed_at TIMESTAMPTZ NOT NULL,
  document_sha256 TEXT NOT NULL CHECK (document_sha256 ~ '^[a-f0-9]{64}$'),
  method TEXT NOT NULL CHECK (method = 'recorded_acknowledgement'),
  note TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.commercial_resources (
  id TEXT PRIMARY KEY,
  partner_id TEXT NOT NULL REFERENCES public.commercial_partners(id),
  title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('guide', 'link_label'))
);

CREATE TABLE IF NOT EXISTS public.commercial_automation_specs (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status = 'not_sent'),
  delivery TEXT NOT NULL CHECK (delivery = 'disabled_this_milestone'),
  idempotency_key TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS public.commercial_audit (
  id TEXT PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL
);

ALTER TABLE public.commercial_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_price_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_kpi_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_checkout_facts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_amount_facts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_page_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_landings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_assessment_observations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_agreements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_signoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_automation_specs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_audit ENABLE ROW LEVEL SECURITY;

COMMIT;
