-- Synthetic fixture for a disposable local database.
-- DO NOT RUN AGAINST HOSTED SUPABASE OR ANY PRODUCTION DATABASE.
-- These rows are invented. They do not activate Nutrition OS prices.
-- There is no write to the billing offers table or to price_options.

BEGIN;

INSERT INTO public.commercial_offers (
  id, offer_key, name, category, acceptance, deployment,
  channel_available, waitlist_only, live_activation_authorized, created_at
) VALUES (
  'offer-nutrition-os',
  'nutrition-os',
  'Nutrition OS',
  'Nutrition OS',
  'accepted',
  'not_deployed',
  FALSE,
  FALSE,
  FALSE,
  '2026-12-06T15:00:00Z'
);

INSERT INTO public.commercial_price_versions (
  id, offer_id, version, name, interval, term_months, amount_cents, trial_days,
  currency, classification, includes_baseline, baseline_during_trial,
  stripe_price_id, activation_authorized, created_at
) VALUES
  (
    'price-nos-annual-v1', 'offer-nutrition-os', 1, 'Annual prepaid', 'annual', 12,
    7999, 14, 'usd', 'standard', TRUE, FALSE, NULL, FALSE, '2026-12-06T15:00:00Z'
  ),
  (
    'price-nos-quarterly-v1', 'offer-nutrition-os', 1, 'Quarterly prepaid', 'quarterly', 3,
    2999, 14, 'usd', 'standard', TRUE, FALSE, NULL, FALSE, '2026-12-06T15:00:00Z'
  ),
  (
    'price-nos-monthly-held', 'offer-nutrition-os', 1, 'Monthly held', 'monthly_held', 1,
    999, 14, 'usd', 'held', TRUE, FALSE, NULL, FALSE, '2026-12-06T15:00:00Z'
  );

INSERT INTO public.commercial_partners (
  id, display_name, kind, partnership, onboarding, auth_user_id
) VALUES
  ('partner-northwind', 'Northwind Nutrition (synthetic)', 'organization', 'affiliate', 'onboarding', NULL),
  ('partner-harbor', 'Harbor Studio (synthetic)', 'organization', 'non_commission', 'approved', 'auth_synthetic_harbor');

INSERT INTO public.commercial_agreements (
  id, partner_id, title, version, status, body, created_at
) VALUES (
  'agr-nw-v1',
  'partner-northwind',
  'Nutrition OS affiliate terms',
  1,
  'draft',
  'Synthetic draft. Not a sent contract.',
  '2026-12-06T15:30:00Z'
);

INSERT INTO public.commercial_automation_specs (id, key, label, status, delivery, idempotency_key)
VALUES
  ('auto-application_received', 'application_received', 'Application received', 'not_sent', 'disabled_this_milestone', 'application_received'),
  ('auto-payout_notice', 'payout_notice', 'Payout notice', 'not_sent', 'disabled_this_milestone', 'payout_notice');

COMMIT;
