SET TIME ZONE 'America/Chicago';
INSERT INTO public.marketing_journeys (journey_id, started_at, first_route_key, first_source, first_channel, first_referrer_category, traffic_class)
SELECT md5(n::text)::uuid, '2025-02-20 15:00Z', 'home', 'direct', 'web', 'none', 'visitor'
FROM generate_series(1, 5) AS g(n);
INSERT INTO public.marketing_journey_links
SELECT md5(n::text)::uuid, 'checkout', sha256(convert_to('cs_fixture_' || n, 'UTF8')), '2025-02-20 15:00Z'
FROM generate_series(1, 5) AS g(n);
INSERT INTO public.stripe_offer_instances
SELECT gen_random_uuid(), 'offer_fixture', 'active', 'cs_fixture_' || n, '2025-02-20 15:00:10Z'
FROM generate_series(1, 5) AS g(n);

SET ROLE commercial_runtime;
INSERT INTO public.commercial_amount_facts VALUES
  ('ch_inside', 'ch_inside', 'cs_fixture_1', 'charge', 100, 'usd', '2025-03-22 14:59:59Z', 'stripe_amount_ledger', 'checkout_payment'),
  ('ch_boundary', 'ch_boundary', 'cs_fixture_2', 'charge', 200, 'usd', '2025-03-22 15:00:00Z', 'stripe_amount_ledger', 'subscription_initial'),
  ('ch_outside', 'ch_outside', 'cs_fixture_3', 'charge', 300, 'usd', '2025-03-22 15:00:01Z', 'stripe_amount_ledger', 'subscription_initial'),
  ('ch_unknown', 'ch_unknown', 'cs_fixture_4', 'charge', 400, 'usd', '2025-03-01 15:00Z', 'stripe_amount_ledger', NULL),
  ('ch_before_checkout', 'ch_before_checkout', 'cs_fixture_5', 'charge', 500, 'usd', '2025-02-20 15:00:05Z', 'stripe_amount_ledger', 'subscription_initial'),
  ('ch_trial', 'ch_trial', 'cs_fixture_6', 'charge', 600, 'usd', '2025-03-25 15:00Z', 'stripe_amount_ledger', 'subscription_first_after_trial'),
  ('ch_renewal', 'ch_renewal', NULL, 'charge', 700, 'usd', '2025-03-29 15:00Z', 'stripe_amount_ledger', 'subscription_renewal'),
  ('ch_future', 'ch_future', NULL, 'charge', 10000, 'usd', '2025-04-02 15:00Z', 'stripe_amount_ledger', 'subscription_renewal');
DO $verify$
DECLARE
  mature jsonb := public.marketing_measured_report('2025-02-20','2025-02-20',null,null,null,null,null,30,'2025-03-30 00:00Z');
  immature jsonb := public.marketing_measured_report('2025-02-20','2025-02-20',null,null,null,null,null,30,'2025-03-22 14:59:59.5Z');
  cash jsonb := public.commercial_observed_cash_summary('2025-02-20','2025-04-02','2025-03-31 00:00Z');
  empty_cash jsonb := public.commercial_observed_cash_summary('2025-01-01','2025-01-02','2025-03-31 00:00Z');
BEGIN
  IF mature #>> '{cohort,mature}' IS DISTINCT FROM '5'
     OR mature #>> '{cohort,mature_outcomes,paid_verified}' IS DISTINCT FROM '1'
     OR immature #>> '{cohort,mature}' IS DISTINCT FROM '0'
     OR immature #>> '{cohort,immature_outcomes_so_far,paid_verified}' IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'Expected elapsed 720-hour half-open boundary through DST, classified first payment and valid chronology';
  END IF;
  IF cash->>'gross_captured_cents' IS DISTINCT FROM '3700'
     OR cash->>'first_payment_cents' IS DISTINCT FROM '1100'
     OR cash->>'first_after_trial_cents' IS DISTINCT FROM '600'
     OR cash->>'renewal_cents' IS DISTINCT FROM '700'
     OR cash->>'unclassified_cents' IS DISTINCT FROM '1300'
     OR cash->>'consent_linked_cents' IS DISTINCT FROM '1500'
     OR cash->>'unlinked_cents' IS DISTINCT FROM '2200'
     OR cash->>'first_payment_checkouts' IS DISTINCT FROM '5'
     OR cash::text ~ 'ch_fixture|cs_fixture|journey_id'
     OR empty_cash->>'available' IS DISTINCT FROM 'false'
     OR empty_cash->>'gross_captured_cents' IS NOT NULL THEN
    RAISE EXCEPTION 'Incorrect aggregate, identifier exposure or empty report coverage';
  END IF;
  IF has_table_privilege('service_role','public.commercial_amount_facts','INSERT')
     OR has_function_privilege('service_role','public.commercial_observed_cash_summary(date,date,timestamptz)','EXECUTE')
     OR has_function_privilege('authenticated','public.commercial_observed_cash_summary(date,date,timestamptz)','EXECUTE')
     OR has_function_privilege('anon','public.commercial_observed_cash_summary(date,date,timestamptz)','EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected reporting or ledger privilege';
  END IF;
  BEGIN
    INSERT INTO public.commercial_amount_facts VALUES ('ch_invalid','ch_invalid','cs_fixture_1','charge',100,'usd','2025-03-22 15:00Z','stripe_amount_ledger','subscription_renewal');
    RAISE EXCEPTION 'Charge role constraint failed open';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.commercial_amount_facts SELECT * FROM public.commercial_amount_facts WHERE id='ch_inside';
    RAISE EXCEPTION 'Duplicate charge accepted';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
END
$verify$;
RESET ROLE;
