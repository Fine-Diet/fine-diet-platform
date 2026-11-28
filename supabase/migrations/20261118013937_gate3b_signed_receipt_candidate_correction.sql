-- Forward-only, candidate-only receipt capture and privacy-safe request hashes.
-- This migration preserves every existing receipt/attempt row and does not
-- settle an attempt or authorize another provider request.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

-- Preserve historical receipt rows while allowing sent and downstream failed
-- evidence for the same message to coexist. Each type remains unique per
-- provider message, and the trigger below prevents cross-attempt rebinding.
ALTER TABLE public.marketing_provider_receipts
  DROP CONSTRAINT marketing_provider_receipts_provider_provider_message_id_key;
ALTER TABLE public.marketing_provider_receipts
  ADD COLUMN provider_event_created_at timestamptz;
CREATE UNIQUE INDEX marketing_provider_receipts_message_event_unique
  ON public.marketing_provider_receipts(provider, provider_message_id, event_type);

ALTER TABLE public.marketing_delivery_attempts
  ADD COLUMN expected_recipient text,
  ADD COLUMN expected_subject text;

CREATE OR REPLACE FUNCTION public.prevent_marketing_attempt_rebind()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $function$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.delivery_id IS DISTINCT FROM OLD.delivery_id
    OR NEW.attempt_no IS DISTINCT FROM OLD.attempt_no OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.started_at IS DISTINCT FROM OLD.started_at
    OR NEW.provider_account_binding_ref IS DISTINCT FROM OLD.provider_account_binding_ref
    OR NEW.expected_sender IS DISTINCT FROM OLD.expected_sender
    OR NEW.request_fingerprint IS DISTINCT FROM OLD.request_fingerprint
    OR NEW.attempt_tag IS DISTINCT FROM OLD.attempt_tag
    OR NEW.expected_recipient IS DISTINCT FROM OLD.expected_recipient
    OR NEW.expected_subject IS DISTINCT FROM OLD.expected_subject THEN
    RAISE EXCEPTION 'Marketing attempt identity is immutable';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.prevent_marketing_attempt_rebind() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_marketing_receipt_message_attempt()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $function$
DECLARE v_attempt_id uuid;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(NEW.provider || ':' || NEW.provider_message_id, 0));
  SELECT r.attempt_id INTO v_attempt_id
  FROM public.marketing_provider_receipts r
  WHERE r.provider = NEW.provider AND r.provider_message_id = NEW.provider_message_id
  LIMIT 1;
  IF FOUND AND v_attempt_id IS DISTINCT FROM NEW.attempt_id THEN
    RAISE EXCEPTION 'Provider message is already bound to another marketing attempt';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER marketing_provider_receipt_attempt_consistency
BEFORE INSERT ON public.marketing_provider_receipts
FOR EACH ROW EXECUTE FUNCTION public.guard_marketing_receipt_message_attempt();
REVOKE ALL ON FUNCTION public.guard_marketing_receipt_message_attempt() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_marketing_provider_receipt_candidate(
  p_provider_event_id text,
  p_provider_message_id text,
  p_attempt_id uuid,
  p_sender text,
  p_recipient text,
  p_subject text,
  p_occurred_at timestamptz,
  p_signed_payload_sha256 text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_attempt public.marketing_delivery_attempts%ROWTYPE;
  v_delivery_id uuid;
  v_recipient text;
  v_subject text;
  v_content_sha256 text;
  v_expected_sender text;
  v_existing public.marketing_provider_receipts%ROWTYPE;
BEGIN
  IF p_provider_event_id IS NULL OR length(p_provider_event_id) NOT BETWEEN 1 AND 255
    OR p_provider_message_id IS NULL OR length(p_provider_message_id) NOT BETWEEN 1 AND 255
    OR p_attempt_id IS NULL OR p_sender IS NULL OR length(btrim(p_sender)) NOT BETWEEN 3 AND 320
    OR p_recipient IS NULL OR length(btrim(p_recipient)) NOT BETWEEN 3 AND 320
    OR p_subject IS NULL OR length(p_subject) > 998 OR p_occurred_at IS NULL
    OR p_signed_payload_sha256 IS NULL OR p_signed_payload_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid signed marketing receipt candidate';
  END IF;

  -- Serialize by provider message before binding it to an attempt. This also
  -- covers the sent/failed pair after the historical message-only constraint
  -- is replaced with an event-type-specific uniqueness rule.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('resend:' || p_provider_message_id, 0));

  SELECT a.* INTO v_attempt
  FROM public.marketing_delivery_attempts a
  WHERE a.id = p_attempt_id AND a.attempt_tag = p_attempt_id::text
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown signed marketing attempt tag'; END IF;

  SELECT d.id, lower(btrim(p.email)), cp.subject, cp.content_sha256
    INTO v_delivery_id, v_recipient, v_subject, v_content_sha256
  FROM public.marketing_delivery_attempts a
  JOIN public.marketing_deliveries d ON d.id = a.delivery_id
  JOIN public.people p ON p.id = d.person_id
  JOIN public.marketing_sequences s ON s.id = d.sequence_id
  JOIN public.marketing_content_payloads cp ON cp.stage = d.stage
    AND cp.content_version = d.content_version AND cp.topic = d.topic
    AND cp.content_sha256 = CASE d.stage
      WHEN 'e1' THEN s.e1_content_sha256 WHEN 'e2' THEN s.e2_content_sha256
      WHEN 'e3' THEN s.e3_content_sha256 ELSE NULL END
  WHERE a.id = v_attempt.id
    AND d.content_version = CASE d.stage
      WHEN 'e1' THEN s.e1_content_version WHEN 'e2' THEN s.e2_content_version
      WHEN 'e3' THEN s.e3_content_version ELSE NULL END
  ;
  v_expected_sender := v_attempt.expected_sender;
  IF NOT FOUND OR v_attempt.expected_recipient IS NULL OR v_attempt.expected_subject IS NULL
    OR lower(btrim(v_attempt.expected_recipient)) <> v_recipient
    OR v_attempt.expected_subject IS DISTINCT FROM v_subject
    OR lower(btrim(p_recipient)) <> v_recipient
    OR p_subject IS DISTINCT FROM v_subject
    OR (v_expected_sender IS NOT NULL AND lower(btrim(p_sender)) <> lower(btrim(v_expected_sender)))
    OR (v_attempt.provider_message_id IS NOT NULL AND v_attempt.provider_message_id <> p_provider_message_id) THEN
    RAISE EXCEPTION 'Signed marketing receipt does not match immutable attempt details';
  END IF;

  SELECT r.* INTO v_existing FROM public.marketing_provider_receipts r
  WHERE r.provider = 'resend' AND r.provider_message_id = p_provider_message_id
  LIMIT 1;
  IF FOUND AND v_existing.attempt_id IS DISTINCT FROM p_attempt_id THEN
    RAISE EXCEPTION 'Provider message is already bound to another marketing attempt';
  END IF;

  INSERT INTO public.marketing_provider_receipts
    (provider, provider_event_id, provider_message_id, attempt_id, event_type,
     sender, recipient, subject, content_sha256, signed_payload_sha256,
     provider_record_verified, accepted_state_enabled, received_at, provider_event_created_at)
  VALUES
    ('resend', p_provider_event_id, p_provider_message_id, p_attempt_id, 'email.sent',
     p_sender, p_recipient, p_subject,
     v_content_sha256, p_signed_payload_sha256, false, false,
     pg_catalog.clock_timestamp(), p_occurred_at)
  ON CONFLICT (provider, provider_event_id) DO NOTHING;

  SELECT r.* INTO v_existing FROM public.marketing_provider_receipts r
  WHERE r.provider = 'resend' AND r.provider_event_id = p_provider_event_id;
  IF NOT FOUND OR v_existing.provider_message_id IS DISTINCT FROM p_provider_message_id
    OR v_existing.attempt_id IS DISTINCT FROM p_attempt_id OR v_existing.event_type <> 'email.sent'
    OR v_existing.sender IS DISTINCT FROM p_sender OR v_existing.recipient IS DISTINCT FROM p_recipient
    OR v_existing.subject IS DISTINCT FROM p_subject
    OR v_existing.content_sha256 IS DISTINCT FROM v_content_sha256
    OR v_existing.provider_event_created_at IS DISTINCT FROM p_occurred_at
    OR v_existing.signed_payload_sha256 IS DISTINCT FROM p_signed_payload_sha256
    OR v_existing.provider_record_verified IS NOT FALSE OR v_existing.accepted_state_enabled IS NOT FALSE THEN
    RAISE EXCEPTION 'Conflicting provider event or message replay';
  END IF;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.record_marketing_provider_receipt_candidate(text,text,uuid,text,text,text,timestamptz,text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_marketing_provider_receipt_candidate(text,text,uuid,text,text,text,timestamptz,text)
  TO service_role;

-- Preserve the established function signature, owner and service-role grant.
-- The version label is hashed with canonical JSONB; the output is lowercase
-- SHA-256 hex and contains no plaintext recipient, subject, or message body.
CREATE OR REPLACE FUNCTION public.begin_marketing_delivery_attempt(p_delivery_id uuid, p_owner uuid)
RETURNS TABLE (
  attempt_id uuid, idempotency_key text, recipient_email text, topic text,
  stage text, content_version text, content_sha256 text,
  subject text, text_body text, html_body text, consent_promise text,
  provider_account_binding_ref text, expected_sender text, request_fingerprint text, attempt_tag text
) LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_delivery public.marketing_deliveries%ROWTYPE;
  v_person public.people%ROWTYPE;
  v_preferences public.email_preferences%ROWTYPE;
  v_subscription boolean;
  v_attempt_id uuid;
  v_key text;
  v_allowed boolean;
  v_content_sha256 text;
  v_subject text;
  v_text_body text;
  v_html_body text;
  v_consent_promise text;
  v_request_fingerprint text;
BEGIN
  SELECT person_id INTO v_delivery.person_id FROM public.marketing_deliveries WHERE id = p_delivery_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO v_person FROM public.people WHERE id = v_delivery.person_id FOR UPDATE;
  SELECT * INTO v_preferences FROM public.email_preferences WHERE person_id = v_delivery.person_id FOR UPDATE;
  SELECT * INTO v_delivery FROM public.marketing_deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND OR v_delivery.status <> 'claimed' OR v_delivery.claim_owner IS DISTINCT FROM p_owner
     OR v_delivery.claim_expires_at <= now() OR v_delivery.due_at IS NULL OR v_delivery.due_at > now() THEN RETURN; END IF;

  SELECT p.content_sha256, p.subject, p.text_body, p.html_body, p.consent_promise
  INTO v_content_sha256, v_subject, v_text_body, v_html_body, v_consent_promise
  FROM public.marketing_content_payloads p
  JOIN public.marketing_sequences s ON s.id = v_delivery.sequence_id
  JOIN public.marketing_stage_registry r ON r.stage = v_delivery.stage AND r.schedule_enabled IS TRUE
    AND r.due_after_seconds IS NOT NULL AND r.content_topic = v_delivery.topic
  JOIN public.marketing_content_versions v ON v.stage = p.stage AND v.content_version = p.content_version
    AND v.topic = p.topic AND v.content_sha256 = p.content_sha256 AND v.revoked_at IS NULL
  WHERE p.stage = v_delivery.stage AND p.content_version = v_delivery.content_version AND p.topic = v_delivery.topic
    AND p.content_version = CASE v_delivery.stage WHEN 'e1' THEN s.e1_content_version WHEN 'e2' THEN s.e2_content_version WHEN 'e3' THEN s.e3_content_version ELSE NULL END
    AND p.content_sha256 = CASE v_delivery.stage WHEN 'e1' THEN s.e1_content_sha256 WHEN 'e2' THEN s.e2_content_sha256 WHEN 'e3' THEN s.e3_content_sha256 ELSE NULL END;
  IF NOT FOUND THEN
    UPDATE public.marketing_deliveries SET status = 'cancelled', claim_owner = NULL, claim_expires_at = NULL, updated_at = now() WHERE id = v_delivery.id;
    RETURN;
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.subscriptions s WHERE s.person_id = v_delivery.person_id
    AND s.subscription_type = CASE WHEN v_delivery.stage = 'e3' THEN 'product_updates' ELSE 'email_marketing' END AND s.is_active IS TRUE) INTO v_subscription;
  v_allowed := v_person.id IS NOT NULL AND v_preferences.person_id IS NOT NULL AND v_person.email_marketing_opt_in IS TRUE
    AND v_person.status NOT IN ('blocked', 'unsubscribed') AND NOT (COALESCE(v_person.metadata, '{}'::jsonb) ? 'emailSuppression')
    AND v_preferences.double_opt_in_confirmed_at IS NOT NULL AND v_preferences.unsubscribe_all_at IS NULL AND v_subscription
    AND EXISTS (SELECT 1 FROM public.marketing_sequences s WHERE s.id = v_delivery.sequence_id AND s.cancelled_at IS NULL
      AND s.expiry_policy_version IS NOT NULL AND s.expires_at IS NOT NULL AND v_delivery.due_at < s.expires_at AND now() < s.expires_at)
    AND CASE v_delivery.stage WHEN 'e1' THEN v_preferences.nutrition_insights IS TRUE AND v_preferences.early_access IS TRUE
      WHEN 'e2' THEN v_preferences.nutrition_insights IS TRUE WHEN 'e3' THEN v_preferences.product_updates IS TRUE ELSE false END;
  IF NOT v_allowed OR v_person.email IS NULL OR v_delivery.attempt_count >= 3 THEN
    UPDATE public.marketing_deliveries SET status = CASE WHEN NOT v_allowed THEN 'suppressed' ELSE 'cancelled' END,
      claim_owner = NULL, claim_expires_at = NULL, updated_at = now() WHERE id = v_delivery.id;
    RETURN;
  END IF;
  v_key := 'fd-marketing-' || v_delivery.id::text || '-' || (v_delivery.attempt_count + 1)::text;
  v_attempt_id := gen_random_uuid();
  v_request_fingerprint := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'fingerprint_version', 'fine-diet-marketing-request-v1',
      'to', v_person.email, 'topic', v_delivery.topic, 'stage', v_delivery.stage,
      'content_version', v_delivery.content_version, 'content_sha256', v_content_sha256,
      'subject', v_subject, 'text', v_text_body, 'html', v_html_body,
      'consent_promise', v_consent_promise, 'idempotency_key', v_key
    )::text, 'UTF8')), 'hex');
  INSERT INTO public.marketing_delivery_attempts
    (id, delivery_id, attempt_no, idempotency_key, state, expected_sender, request_fingerprint,
     attempt_tag, expected_recipient, expected_subject)
  VALUES (v_attempt_id, v_delivery.id, v_delivery.attempt_count + 1, v_key, 'provider_inflight', NULL,
    v_request_fingerprint, v_attempt_id::text, v_person.email, v_subject);
  UPDATE public.marketing_deliveries SET status = 'provider_inflight', claim_owner = NULL, claim_expires_at = NULL,
    attempt_count = attempt_count + 1, updated_at = now() WHERE id = v_delivery.id;
  RETURN QUERY SELECT v_attempt_id, v_key, v_person.email, v_delivery.topic,
    v_delivery.stage, v_delivery.content_version, v_content_sha256, v_subject, v_text_body,
    v_html_body, v_consent_promise, NULL::text, NULL::text, v_request_fingerprint, v_attempt_id::text;
END;
$function$;
ALTER FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid) SECURITY DEFINER SET search_path = '';
REVOKE ALL ON FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid) TO service_role;

COMMIT;
