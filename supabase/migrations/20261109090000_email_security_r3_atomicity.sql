-- R3 corrections: atomic unsubscribe, transactionally durable consent events,
-- and bounded provider/webhook recovery. Review-only; do not apply to hosted DB
-- without separate authorization.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

DO $preflight$
BEGIN
  IF to_regclass('public.people') IS NULL
     OR to_regclass('public.email_preferences') IS NULL
     OR to_regclass('public.subscriptions') IS NULL
     OR to_regclass('public.people_events') IS NULL
     OR to_regclass('public.webhook_outbox') IS NULL
     OR to_regclass('public.communication_outbox') IS NULL THEN
    RAISE EXCEPTION 'R3 email security migration requires existing People and outbox tables';
  END IF;
  IF to_regrole('anon') IS NULL OR to_regrole('authenticated') IS NULL OR to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'R3 email security migration requires Supabase API roles';
  END IF;
END;
$preflight$;

-- Reuse the existing webhook outbox for the People confirmation notification.
-- Assessment rows remain linked to submissions; generic person events use the
-- nullable submission_id plus person_id and a stable dedupe key.
ALTER TABLE public.webhook_outbox ALTER COLUMN submission_id DROP NOT NULL;
ALTER TABLE public.webhook_outbox
  ADD COLUMN IF NOT EXISTS person_id uuid REFERENCES public.people(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS dedupe_key text,
  ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS webhook_outbox_dedupe_key_unique
  ON public.webhook_outbox(dedupe_key) WHERE dedupe_key IS NOT NULL;

-- The previous table constraint had no claim state. Keep the same status set
-- and add `sending` so the worker can acquire a row with a guarded update.
ALTER TABLE public.webhook_outbox DROP CONSTRAINT IF EXISTS check_webhook_outbox_status;
ALTER TABLE public.webhook_outbox DROP CONSTRAINT IF EXISTS webhook_outbox_status_check;
ALTER TABLE public.webhook_outbox
  ADD CONSTRAINT check_webhook_outbox_status
  CHECK (status IN ('pending', 'sending', 'sent', 'failed'));

ALTER TABLE public.communication_outbox
  ADD COLUMN IF NOT EXISTS provider_first_attempt_at timestamptz;

-- Older deployment SQL constrained people_events to an incomplete event list;
-- align it with the event names already emitted by PeopleService.
DO $event_constraint$
DECLARE
  v_constraint record;
  v_named_constraint_count integer;
  v_event_type_attnum smallint;
  v_normalized_definition text;
  v_allowed text[];
  v_literals text;
BEGIN
  SELECT array_agg(DISTINCT event_type) INTO v_allowed FROM public.people_events;
  v_allowed := COALESCE(v_allowed, ARRAY[]::text[]) || ARRAY[
    'newsletter_signup','waitlist_join','status_change','profile_update','email_sent','sms_sent',
    'unsubscribed','preference_update','email_consent_pending','email_consent_confirmed',
    'fine_print_signup','fine_print_sequence_started','fine_print_email_1_sent',
    'fine_print_email_2_sent','fine_print_email_3_sent','fine_print_sequence_completed',
    'fine_print_editorial_sent','product_update_sent','product_update_send_failed','contact_imported',
    'email_capture','checkout_started','checkout_completed','search_executed','search_zero_results',
    'search_result_selected','search_abandoned','inbound_message','other'
  ];
  SELECT string_agg(quote_literal(value), ',') INTO v_literals
  FROM (SELECT DISTINCT unnest(v_allowed) AS value) allowed;

  -- Replace only the historical single-column event enum checks created by
  -- Fine Diet's schema scripts. Never drop another CHECK merely because its
  -- deparsed expression mentions event_type.
  SELECT count(*) INTO v_named_constraint_count
  FROM pg_constraint
  WHERE conrelid = 'public.people_events'::regclass
    AND contype = 'c'
    AND conname IN ('people_events_event_type_check', 'people_events_type_check');
  IF v_named_constraint_count <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one known people_events event-type CHECK; found %', v_named_constraint_count;
  END IF;

  SELECT attnum INTO v_event_type_attnum
  FROM pg_attribute
  WHERE attrelid = 'public.people_events'::regclass
    AND attname = 'event_type'
    AND NOT attisdropped;
  SELECT conname, conkey, pg_get_constraintdef(oid) AS definition
  INTO v_constraint
  FROM pg_constraint
  WHERE conrelid = 'public.people_events'::regclass
    AND contype = 'c'
    AND conname IN ('people_events_event_type_check', 'people_events_type_check');
  IF v_constraint.conkey IS DISTINCT FROM ARRAY[v_event_type_attnum]::smallint[] THEN
    RAISE EXCEPTION 'Known people_events event-type CHECK must reference only event_type: %', v_constraint.definition;
  END IF;
  v_normalized_definition := regexp_replace(lower(v_constraint.definition), '[[:space:]]|::text(\[\])?', '', 'g');
  IF v_normalized_definition NOT LIKE 'check((event_type=any(array[%])))' THEN
    RAISE EXCEPTION 'Known people_events event-type CHECK has an unexpected definition: %', v_constraint.definition;
  END IF;
  EXECUTE format('ALTER TABLE public.people_events DROP CONSTRAINT %I', v_constraint.conname);
  EXECUTE format('ALTER TABLE public.people_events ADD CONSTRAINT people_events_event_type_check CHECK (event_type IN (%s))', v_literals);
END;
$event_constraint$;

-- Keep outbox access restricted to the trusted backend role. The policies are
-- role-scoped in the migration even where historical setup SQL used an
-- unqualified permissive policy; table grants remain service-role-only.
ALTER TABLE public.webhook_outbox ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_role_manage_webhook_outbox ON public.webhook_outbox;
CREATE POLICY service_role_manage_webhook_outbox ON public.webhook_outbox
  FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.webhook_outbox FROM service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.webhook_outbox TO service_role;
ALTER TABLE public.communication_outbox ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Service role can manage communication_outbox" ON public.communication_outbox;
CREATE POLICY "Service role can manage communication_outbox" ON public.communication_outbox
  FOR ALL TO service_role USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.communication_outbox TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.people, public.email_preferences, public.subscriptions, public.people_events TO service_role;

-- All state transitions use the person row as the first lock. A request that
-- started before an unsubscribe cannot be made fresh merely by waiting on it.
CREATE OR REPLACE FUNCTION public.begin_email_consent(
  p_person_id uuid,
  p_email text,
  p_token_hash text,
  p_pending jsonb
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_email text;
  v_status text;
  v_metadata jsonb;
  v_unsubscribed_at timestamptz;
  v_requested_at timestamptz;
BEGIN
  SELECT email, status, metadata INTO v_email, v_status, v_metadata
  FROM public.people WHERE id = p_person_id FOR UPDATE;
  IF NOT FOUND OR lower(v_email) <> lower(p_email) OR v_status = 'blocked' THEN
    RETURN false;
  END IF;
  IF COALESCE(v_metadata, '{}'::jsonb) ? 'emailSuppression' THEN
    RETURN false;
  END IF;

  SELECT unsubscribe_all_at INTO v_unsubscribed_at
  FROM public.email_preferences WHERE person_id = p_person_id FOR UPDATE;
  IF v_unsubscribed_at IS NOT NULL THEN
    BEGIN
      v_requested_at := (p_pending ->> 'createdAt')::timestamptz;
    EXCEPTION WHEN others THEN
      RETURN false;
    END;
    IF v_requested_at IS NULL OR v_requested_at <= v_unsubscribed_at THEN
      RETURN false;
    END IF;
  END IF;

  UPDATE public.people
  SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
        'emailConsentPending', p_pending,
        'emailConsentPendingTokenHash', p_token_hash
      ),
      updated_at = now()
  WHERE id = p_person_id;
  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.unsubscribe_person_email(
  p_person_id uuid,
  p_email text,
  p_unsubscribed_at timestamptz DEFAULT now()
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_email text;
  v_status text;
BEGIN
  SELECT email, status INTO v_email, v_status
  FROM public.people WHERE id = p_person_id FOR UPDATE;
  IF NOT FOUND OR lower(v_email) <> lower(p_email) THEN
    RETURN false;
  END IF;

  UPDATE public.people
  SET email_marketing_opt_in = false,
      status = CASE WHEN v_status = 'blocked' THEN v_status ELSE 'unsubscribed' END,
      metadata = COALESCE(metadata, '{}'::jsonb)
        - 'emailConsentPending' - 'emailConsentPendingTokenHash'
        - 'emailConsentConfirmedTokenHash' - 'emailConsentConfirmedAt',
      updated_at = p_unsubscribed_at
  WHERE id = p_person_id;

  INSERT INTO public.email_preferences (
    person_id, unsubscribe_all_at, double_opt_in_confirmed_at, updated_at
  ) VALUES (
    p_person_id, p_unsubscribed_at, NULL, p_unsubscribed_at
  )
  ON CONFLICT (person_id) DO UPDATE SET
    unsubscribe_all_at = COALESCE(public.email_preferences.unsubscribe_all_at, EXCLUDED.unsubscribe_all_at),
    double_opt_in_confirmed_at = NULL,
    updated_at = EXCLUDED.updated_at;

  UPDATE public.subscriptions
  SET is_active = false, updated_at = p_unsubscribed_at
  WHERE person_id = p_person_id
    AND subscription_type IN ('email_marketing', 'product_updates');

  INSERT INTO public.people_events (person_id, event_type, source, channel, metadata, created_at)
  VALUES (p_person_id, 'unsubscribed', 'email_link', 'email',
          jsonb_build_object('scope', 'all', 'via', 'unsubscribe_link'), p_unsubscribed_at);
  RETURN true;
END;
$function$;

-- Remove the v2-sized overload before adding atomic confirmation notification
-- arguments; this prevents PostgREST from resolving an ambiguous RPC overload.
DROP FUNCTION IF EXISTS public.confirm_email_consent(uuid, text, text, jsonb, timestamptz);
CREATE FUNCTION public.confirm_email_consent(
  p_person_id uuid,
  p_email text,
  p_token_hash text,
  p_preferences jsonb,
  p_confirmed_at timestamptz DEFAULT now(),
  p_notification_payload jsonb DEFAULT NULL,
  p_webhook_url text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_email text;
  v_status text;
  v_metadata jsonb;
  v_unsubscribed_at timestamptz;
  v_requested_at timestamptz;
  v_product_updates boolean;
  v_nutrition_insights boolean;
  v_program_offers boolean;
  v_early_access boolean;
  v_notification_key text;
BEGIN
  SELECT email, status, metadata INTO v_email, v_status, v_metadata
  FROM public.people WHERE id = p_person_id FOR UPDATE;
  IF NOT FOUND OR lower(v_email) <> lower(p_email) THEN
    RETURN 'invalid';
  END IF;

  v_metadata := COALESCE(v_metadata, '{}'::jsonb);
  IF v_metadata ? 'emailSuppression' THEN
    RETURN 'suppressed';
  END IF;
  IF v_metadata ->> 'emailConsentConfirmedTokenHash' = p_token_hash THEN
    RETURN 'already_confirmed';
  END IF;
  IF v_status = 'blocked' OR v_metadata ->> 'emailConsentPendingTokenHash' IS DISTINCT FROM p_token_hash THEN
    RETURN 'invalid';
  END IF;

  SELECT unsubscribe_all_at INTO v_unsubscribed_at
  FROM public.email_preferences WHERE person_id = p_person_id FOR UPDATE;
  IF v_unsubscribed_at IS NOT NULL THEN
    BEGIN
      v_requested_at := (v_metadata -> 'emailConsentPending' ->> 'createdAt')::timestamptz;
    EXCEPTION WHEN others THEN
      RETURN 'invalid';
    END;
    IF v_requested_at IS NULL OR v_requested_at <= v_unsubscribed_at THEN
      RETURN 'invalid';
    END IF;
  END IF;

  v_product_updates := COALESCE((p_preferences ->> 'productUpdates')::boolean, false);
  v_nutrition_insights := COALESCE((p_preferences ->> 'nutritionInsights')::boolean, false);
  v_program_offers := COALESCE((p_preferences ->> 'programOffers')::boolean, false);
  v_early_access := COALESCE((p_preferences ->> 'earlyAccess')::boolean, false);
  IF NOT (v_product_updates OR v_nutrition_insights OR v_program_offers OR v_early_access) THEN
    RETURN 'invalid';
  END IF;
  IF p_notification_payload IS NOT NULL AND COALESCE(p_webhook_url, '') = '' THEN
    RAISE EXCEPTION 'Confirmation notification requires a webhook URL';
  END IF;

  INSERT INTO public.email_preferences (
    person_id, product_updates, nutrition_insights, program_offers, early_access,
    double_opt_in_confirmed_at, unsubscribe_all_at, updated_at
  ) VALUES (
    p_person_id, v_product_updates, v_nutrition_insights, v_program_offers, v_early_access,
    p_confirmed_at, NULL, p_confirmed_at
  )
  ON CONFLICT (person_id) DO UPDATE SET
    product_updates = EXCLUDED.product_updates,
    nutrition_insights = EXCLUDED.nutrition_insights,
    program_offers = EXCLUDED.program_offers,
    early_access = EXCLUDED.early_access,
    double_opt_in_confirmed_at = EXCLUDED.double_opt_in_confirmed_at,
    unsubscribe_all_at = NULL,
    updated_at = EXCLUDED.updated_at;

  UPDATE public.people
  SET email_marketing_opt_in = true,
      email_opt_in_at = p_confirmed_at,
      status = CASE WHEN v_status = 'unsubscribed' THEN 'marketing_only' ELSE v_status END,
      metadata = (v_metadata - 'emailConsentPending' - 'emailConsentPendingTokenHash')
        || jsonb_build_object(
          'emailConsentConfirmedTokenHash', p_token_hash,
          'emailConsentConfirmedAt', p_confirmed_at
        ),
      updated_at = p_confirmed_at
  WHERE id = p_person_id;

  INSERT INTO public.subscriptions (person_id, subscription_type, program_slug, is_active, updated_at)
  VALUES (p_person_id, 'email_marketing', NULL, true, p_confirmed_at)
  ON CONFLICT DO NOTHING;
  UPDATE public.subscriptions SET is_active = true, updated_at = p_confirmed_at
  WHERE person_id = p_person_id AND subscription_type = 'email_marketing' AND program_slug IS NULL;

  IF v_product_updates THEN
    INSERT INTO public.subscriptions (person_id, subscription_type, program_slug, is_active, updated_at)
    VALUES (p_person_id, 'product_updates', NULL, true, p_confirmed_at)
    ON CONFLICT DO NOTHING;
    UPDATE public.subscriptions SET is_active = true, updated_at = p_confirmed_at
    WHERE person_id = p_person_id AND subscription_type = 'product_updates' AND program_slug IS NULL;
  ELSE
    UPDATE public.subscriptions SET is_active = false, updated_at = p_confirmed_at
    WHERE person_id = p_person_id AND subscription_type = 'product_updates' AND program_slug IS NULL;
  END IF;

  INSERT INTO public.people_events (person_id, event_type, source, channel, metadata, created_at)
  VALUES (p_person_id, 'email_consent_confirmed', 'email_consent_confirmation', 'web',
          jsonb_build_object('topics', p_preferences, 'consentTokenHash', p_token_hash), p_confirmed_at);

  IF p_notification_payload IS NOT NULL THEN
    v_notification_key := 'email-consent-confirmed/' || p_token_hash;
    INSERT INTO public.webhook_outbox (
      submission_id, person_id, target, webhook_url, payload, status, attempts,
      dedupe_key, created_at
    ) VALUES (
      NULL, p_person_id, 'n8n_email_consent_confirmed', p_webhook_url,
      p_notification_payload || jsonb_build_object('deliveryId', v_notification_key),
      'pending', 0, v_notification_key, p_confirmed_at
    ) ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  END IF;

  RETURN 'confirmed';
END;
$function$;

REVOKE ALL ON FUNCTION public.begin_email_consent(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.unsubscribe_person_email(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_email_consent(uuid, text, text, jsonb, timestamptz, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_email_consent(uuid, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.unsubscribe_person_email(uuid, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.confirm_email_consent(uuid, text, text, jsonb, timestamptz, jsonb, text) TO service_role;

COMMIT;
