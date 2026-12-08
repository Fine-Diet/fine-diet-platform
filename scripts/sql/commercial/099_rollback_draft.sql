-- Rolls back the draft commercial tables only.
-- DO NOT RUN AGAINST HOSTED SUPABASE OR ANY PRODUCTION DATABASE.
-- Does not touch public.offers, public.price_options, Stripe, or the historical workbook.

BEGIN;

-- Drop order matches COMMERCIAL_TABLES. The emptiness probe and LOCK TABLE
-- use this same sequence so a concurrent local rollback cannot deadlock.
DROP TABLE IF EXISTS public.commercial_renewal_facts;
DROP TABLE IF EXISTS public.commercial_cost_lines;
DROP TABLE IF EXISTS public.commercial_subscription_counts;
DROP TABLE IF EXISTS public.commercial_customers;
DROP TABLE IF EXISTS public.commercial_audit;
DROP TABLE IF EXISTS public.commercial_automation_specs;
DROP TABLE IF EXISTS public.commercial_resources;
DROP TABLE IF EXISTS public.commercial_signoffs;
DROP TABLE IF EXISTS public.commercial_agreements;
DROP TABLE IF EXISTS public.commercial_partners;
DROP TABLE IF EXISTS public.commercial_assessment_observations;
DROP TABLE IF EXISTS public.commercial_landings;
DROP TABLE IF EXISTS public.commercial_page_views;
DROP TABLE IF EXISTS public.commercial_amount_facts;
DROP TABLE IF EXISTS public.commercial_checkout_facts;
DROP TABLE IF EXISTS public.commercial_kpi_targets;
DROP TABLE IF EXISTS public.commercial_price_versions;
DROP TABLE IF EXISTS public.commercial_offers;

DROP FUNCTION IF EXISTS public.commercial_audit_immutable();
DROP FUNCTION IF EXISTS public.commercial_offer_price_presence(text);
DROP FUNCTION IF EXISTS public.commercial_package_keys_ok(text[]);

COMMIT;
