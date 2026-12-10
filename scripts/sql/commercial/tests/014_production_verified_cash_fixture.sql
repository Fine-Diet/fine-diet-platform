-- Disposable Postgres only. The run harness binds a private Unix socket and no TCP listener.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE ROLE commercial_runtime NOLOGIN;
CREATE TABLE public.start_pages (slug text, route_path text, status text, primary_offer_key text, price_option_keys text[]);
CREATE TABLE public.checkout_events (id uuid, session_id text, event_type text, stripe_checkout_session_id text, created_at timestamptz);
CREATE TABLE public.assessment_sessions (session_id text, status text, started_at timestamptz, updated_at timestamptz);
CREATE TABLE public.stripe_offer_instances (id uuid, offer_key text, status text, stripe_checkout_session_id text, created_at timestamptz);
CREATE TABLE public.commercial_amount_facts (
  id text PRIMARY KEY, stripe_object_id text NOT NULL, checkout_session_id text,
  kind text NOT NULL CHECK (kind IN ('charge', 'refund', 'dispute')), amount_cents integer NOT NULL,
  currency text NOT NULL CHECK (currency = 'usd'), occurred_at timestamptz NOT NULL,
  source text NOT NULL CHECK (source = 'stripe_amount_ledger')
);
ALTER TABLE public.commercial_amount_facts ENABLE ROW LEVEL SECURITY;
CREATE POLICY commercial_runtime_all ON public.commercial_amount_facts FOR ALL TO commercial_runtime USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON public.commercial_amount_facts TO commercial_runtime;
INSERT INTO public.commercial_amount_facts VALUES
  ('ch_legacy', 'ch_legacy', NULL, 'charge', 900, 'usd', '2025-03-10 12:00Z', 'stripe_amount_ledger');
CREATE SCHEMA supabase_migrations;
CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text NOT NULL);
