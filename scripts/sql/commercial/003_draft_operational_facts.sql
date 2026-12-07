-- Draft operational facts that the server adapter round-trips.
-- DO NOT RUN AGAINST HOSTED SUPABASE OR ANY PRODUCTION DATABASE.
-- Apply after 001. These tables do not store Stripe price ids, payouts, or cost amounts.
-- Renewal rows are optional. An empty table means the renewal rate is unavailable.
-- Affiliate Payout remains the owner of qualification, the ledger, and payout.

BEGIN;

CREATE TABLE IF NOT EXISTS public.commercial_customers (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  person_status TEXT NOT NULL,
  entitlement_keys TEXT NOT NULL,
  offer_instance_status TEXT,
  acquisition_source TEXT NOT NULL
);

COMMENT ON TABLE public.commercial_customers IS
  'Synthetic or stored customer facts. No email, phone, or health fields.';

CREATE TABLE IF NOT EXISTS public.commercial_subscription_counts (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'ended', 'canceled')),
  count INTEGER NOT NULL CHECK (count >= 0),
  source TEXT NOT NULL CHECK (source = 'synthetic_stripe_offer_instances')
);

CREATE TABLE IF NOT EXISTS public.commercial_cost_lines (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('processing', 'delivery', 'trial', 'commission_liability', 'overhead')),
  amount_cents INTEGER,
  source TEXT NOT NULL CHECK (source = 'not_stored'),
  note TEXT NOT NULL,
  CONSTRAINT commercial_costs_not_stored CHECK (amount_cents IS NULL)
);

CREATE TABLE IF NOT EXISTS public.commercial_renewal_facts (
  id TEXT PRIMARY KEY,
  offer_key TEXT NOT NULL,
  term_started_at TIMESTAMPTZ NOT NULL,
  renewed BOOLEAN NOT NULL,
  source TEXT NOT NULL CHECK (source = 'stored_renewal_fact')
);

COMMENT ON TABLE public.commercial_renewal_facts IS
  'Stored renewal observations only. Do not derive a renewal rate from list prices or from an empty table.';

ALTER TABLE public.commercial_customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_subscription_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_cost_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.commercial_renewal_facts ENABLE ROW LEVEL SECURITY;

COMMIT;
