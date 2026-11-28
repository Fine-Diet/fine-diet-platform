-- Atomic consent and suppression operations for the email acquisition source patch.
-- Review-only source artifact: do not apply without separate hosted DB approval.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

DO $preflight$
BEGIN
  IF to_regclass('public.people') IS NULL
     OR to_regclass('public.email_preferences') IS NULL
     OR to_regclass('public.subscriptions') IS NULL THEN
    RAISE EXCEPTION 'Email security migration requires people, email_preferences, and subscriptions';
  END IF;
  IF to_regrole('anon') IS NULL OR to_regrole('authenticated') IS NULL OR to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'Email security migration requires Supabase API roles';
  END IF;
END;
$preflight$;

-- All metadata writers retain an existing hard suppression, even when they
-- submit a stale whole-object JSON value read before the suppression event.
CREATE OR REPLACE FUNCTION public.preserve_people_email_suppression()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF COALESCE(OLD.metadata, '{}'::jsonb) ? 'emailSuppression'
     AND OLD.metadata -> 'emailSuppression' <> 'null'::jsonb THEN
    NEW.metadata := COALESCE(NEW.metadata, '{}'::jsonb)
      || jsonb_build_object('emailSuppression', OLD.metadata -> 'emailSuppression');
  END IF;
  IF COALESCE(NEW.metadata, '{}'::jsonb) ? 'emailSuppression' THEN
    NEW.email_marketing_opt_in := false;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS people_preserve_email_suppression ON public.people;
CREATE TRIGGER people_preserve_email_suppression
BEFORE UPDATE OF metadata, email_marketing_opt_in ON public.people
FOR EACH ROW EXECUTE FUNCTION public.preserve_people_email_suppression();

-- Atomic JSONB merge and suppression check: if a suppression update wins the
-- row lock first, signup cannot replace it. If signup wins first, suppression
-- is merged afterward and wins.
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
BEGIN
  UPDATE public.people
  SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
        'emailConsentPending', p_pending,
        'emailConsentPendingTokenHash', p_token_hash
      ),
      updated_at = now()
  WHERE id = p_person_id
    AND lower(email) = lower(p_email)
    AND NOT (COALESCE(metadata, '{}'::jsonb) ? 'emailSuppression');
  RETURN FOUND;
END;
$function$;

-- Serialize suppression with confirmation on the people row and update all
-- durable marketing suppression fields in the same transaction.
CREATE OR REPLACE FUNCTION public.apply_email_suppression(
  p_person_id uuid,
  p_reason text,
  p_occurred_at timestamptz DEFAULT now()
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_metadata jsonb;
BEGIN
  IF p_reason NOT IN ('bounced', 'complained', 'suppressed') THEN
    RAISE EXCEPTION 'Invalid email suppression reason';
  END IF;

  SELECT metadata INTO v_metadata
  FROM public.people
  WHERE id = p_person_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.people
  SET metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
        'emailSuppression',
        CASE
          WHEN COALESCE(metadata, '{}'::jsonb) ? 'emailSuppression'
               AND metadata -> 'emailSuppression' <> 'null'::jsonb
            THEN metadata -> 'emailSuppression'
          ELSE jsonb_build_object('reason', p_reason, 'occurredAt', p_occurred_at)
        END
      ),
      email_marketing_opt_in = false,
      updated_at = p_occurred_at
  WHERE id = p_person_id;

  UPDATE public.email_preferences
  SET unsubscribe_all_at = COALESCE(unsubscribe_all_at, p_occurred_at),
      updated_at = p_occurred_at
  WHERE person_id = p_person_id;

  UPDATE public.subscriptions
  SET is_active = false,
      updated_at = p_occurred_at
  WHERE person_id = p_person_id
    AND subscription_type IN ('email_marketing', 'product_updates');

  RETURN true;
END;
$function$;

-- Confirmation is one DB transaction. The people row lock serializes it with
-- suppression and competing confirmations. The confirmed token hash makes an
-- exact retry a no-op, while a partial database failure rolls back everything.
CREATE OR REPLACE FUNCTION public.confirm_email_consent(
  p_person_id uuid,
  p_email text,
  p_token_hash text,
  p_preferences jsonb,
  p_confirmed_at timestamptz DEFAULT now()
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
  v_product_updates boolean;
  v_nutrition_insights boolean;
  v_program_offers boolean;
  v_early_access boolean;
BEGIN
  SELECT email, status, metadata
  INTO v_email, v_status, v_metadata
  FROM public.people
  WHERE id = p_person_id
  FOR UPDATE;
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
  IF v_metadata ->> 'emailConsentPendingTokenHash' IS DISTINCT FROM p_token_hash THEN
    RETURN 'invalid';
  END IF;

  v_product_updates := COALESCE((p_preferences ->> 'productUpdates')::boolean, false);
  v_nutrition_insights := COALESCE((p_preferences ->> 'nutritionInsights')::boolean, false);
  v_program_offers := COALESCE((p_preferences ->> 'programOffers')::boolean, false);
  v_early_access := COALESCE((p_preferences ->> 'earlyAccess')::boolean, false);
  IF NOT (v_product_updates OR v_nutrition_insights OR v_program_offers OR v_early_access) THEN
    RETURN 'invalid';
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

  RETURN 'confirmed';
END;
$function$;

REVOKE ALL ON FUNCTION public.preserve_people_email_suppression() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_email_consent(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_email_suppression(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.confirm_email_consent(uuid, text, text, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_email_consent(uuid, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_email_suppression(uuid, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.confirm_email_consent(uuid, text, text, jsonb, timestamptz) TO service_role;

COMMIT;
