-- Forward-only source candidate for bounded sequence lifetime and trusted
-- attempt correlation. Production receipt reconciliation intentionally stays
-- disabled until provider team binding, tag forwarding and GET capability are
-- independently established and approved.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

CREATE TABLE public.marketing_sequence_expiry_policies (
  version integer PRIMARY KEY CHECK (version > 0),
  duration interval NOT NULL CHECK (duration > interval '0' AND duration <= interval '365 days'),
  decision_ref text NOT NULL CHECK (length(decision_ref) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by name NOT NULL DEFAULT current_user
);
INSERT INTO public.marketing_sequence_expiry_policies(version, duration, decision_ref)
VALUES (1, interval '14 days', 'a9623581-fe92-43b9-94e4-4321e6c90797 v2 FINAL');

CREATE TABLE public.marketing_sequence_expiry_policy_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  active_version integer NOT NULL REFERENCES public.marketing_sequence_expiry_policies(version),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by name NOT NULL DEFAULT current_user
);
INSERT INTO public.marketing_sequence_expiry_policy_state(singleton, active_version) VALUES (true, 1);

CREATE TABLE public.marketing_sequence_expiry_policy_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  previous_version integer,
  active_version integer NOT NULL REFERENCES public.marketing_sequence_expiry_policies(version),
  change_ref text NOT NULL CHECK (length(change_ref) BETWEEN 1 AND 240),
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by name NOT NULL DEFAULT current_user
);
INSERT INTO public.marketing_sequence_expiry_policy_audit(previous_version, active_version, change_ref)
VALUES (NULL, 1, 'founder policy seed');

CREATE OR REPLACE FUNCTION public.register_marketing_sequence_expiry_policy(
  p_version integer, p_duration interval, p_decision_ref text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_latest integer;
BEGIN
  IF p_version IS NULL OR p_duration IS NULL OR p_duration <= interval '0'
    OR p_duration > interval '365 days' OR p_decision_ref IS NULL
    OR length(p_decision_ref) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Invalid marketing expiry policy';
  END IF;
  SELECT max(version) INTO v_latest FROM public.marketing_sequence_expiry_policies;
  IF p_version <> v_latest + 1 THEN RAISE EXCEPTION 'Expiry policy versions must be consecutive'; END IF;
  INSERT INTO public.marketing_sequence_expiry_policies(version, duration, decision_ref)
    VALUES (p_version, p_duration, p_decision_ref);
  RETURN true;
END;
$function$;

ALTER TABLE public.marketing_sequences
  ADD COLUMN expiry_policy_version integer REFERENCES public.marketing_sequence_expiry_policies(version),
  ADD COLUMN expiry_duration interval;

CREATE OR REPLACE FUNCTION public.prevent_marketing_expiry_policy_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $function$
BEGIN
  RAISE EXCEPTION 'Marketing expiry policy versions are immutable';
END;
$function$;
CREATE TRIGGER marketing_expiry_policy_immutable
BEFORE UPDATE OR DELETE ON public.marketing_sequence_expiry_policies
FOR EACH ROW EXECUTE FUNCTION public.prevent_marketing_expiry_policy_mutation();

CREATE OR REPLACE FUNCTION public.prevent_marketing_expiry_audit_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $function$
BEGIN
  RAISE EXCEPTION 'Marketing expiry policy audit is append-only';
END;
$function$;
CREATE TRIGGER marketing_expiry_policy_audit_immutable
BEFORE UPDATE OR DELETE ON public.marketing_sequence_expiry_policy_audit
FOR EACH ROW EXECUTE FUNCTION public.prevent_marketing_expiry_audit_mutation();

CREATE OR REPLACE FUNCTION public.activate_marketing_sequence_expiry_policy(
  p_version integer, p_change_ref text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_previous integer;
BEGIN
  IF p_change_ref IS NULL OR length(p_change_ref) NOT BETWEEN 1 AND 240 THEN
    RAISE EXCEPTION 'A bounded policy change reference is required';
  END IF;
  PERFORM 1 FROM public.marketing_sequence_expiry_policies WHERE version = p_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown marketing expiry policy'; END IF;
  SELECT active_version INTO v_previous FROM public.marketing_sequence_expiry_policy_state
    WHERE singleton FOR UPDATE;
  UPDATE public.marketing_sequence_expiry_policy_state
    SET active_version = p_version, updated_at = now(), updated_by = current_user WHERE singleton;
  INSERT INTO public.marketing_sequence_expiry_policy_audit(previous_version, active_version, change_ref, changed_by)
    VALUES (v_previous, p_version, p_change_ref, current_user);
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bind_marketing_sequence_expiry_policy()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_version integer; v_duration interval;
BEGIN
  -- Only newly-created sequences receive a policy. Historical NULL-expiry rows
  -- are never backfilled and remain ineligible for marketing delivery.
  SELECT s.active_version, p.duration INTO v_version, v_duration
  FROM public.marketing_sequence_expiry_policy_state s
  JOIN public.marketing_sequence_expiry_policies p ON p.version = s.active_version
  WHERE s.singleton;
  IF NOT FOUND OR NEW.starts_at IS NULL THEN RETURN NULL; END IF;
  NEW.expiry_policy_version := v_version;
  NEW.expiry_duration := v_duration;
  NEW.expires_at := NEW.starts_at + v_duration;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER marketing_sequence_bind_expiry_policy
BEFORE INSERT ON public.marketing_sequences
FOR EACH ROW EXECUTE FUNCTION public.bind_marketing_sequence_expiry_policy();

CREATE OR REPLACE FUNCTION public.prevent_marketing_sequence_expiry_rebind()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $function$
BEGIN
  IF NEW.expiry_policy_version IS DISTINCT FROM OLD.expiry_policy_version
    OR NEW.expiry_duration IS DISTINCT FROM OLD.expiry_duration THEN
    RAISE EXCEPTION 'Marketing sequence expiry policy binding is immutable';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER marketing_sequence_expiry_binding_immutable
BEFORE UPDATE ON public.marketing_sequences
FOR EACH ROW EXECUTE FUNCTION public.prevent_marketing_sequence_expiry_rebind();
REVOKE ALL ON FUNCTION public.prevent_marketing_sequence_expiry_rebind() FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.marketing_provider_receipts (
  provider text NOT NULL CHECK (provider = 'resend'),
  provider_event_id text NOT NULL,
  provider_message_id text NOT NULL,
  attempt_id uuid NOT NULL REFERENCES public.marketing_delivery_attempts(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (event_type IN ('email.sent', 'email.failed')),
  provider_account_binding_ref text,
  sender text NOT NULL,
  recipient text NOT NULL,
  subject text NOT NULL,
  content_sha256 text,
  signed_payload_sha256 text NOT NULL CHECK (signed_payload_sha256 ~ '^[a-f0-9]{64}$'),
  provider_record_verified boolean NOT NULL DEFAULT false CHECK (provider_record_verified = false),
  accepted_state_enabled boolean NOT NULL DEFAULT false CHECK (accepted_state_enabled = false),
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_event_id),
  UNIQUE (provider, provider_message_id),
  UNIQUE (attempt_id, provider_event_id)
);
CREATE TABLE public.marketing_provider_receipt_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider text NOT NULL,
  provider_event_id text NOT NULL,
  action text NOT NULL CHECK (action = 'candidate_receipt_recorded'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (provider, provider_event_id)
    REFERENCES public.marketing_provider_receipts(provider, provider_event_id) ON DELETE RESTRICT
);

ALTER TABLE public.marketing_delivery_attempts
  ADD COLUMN provider_account_binding_ref text,
  ADD COLUMN expected_sender text,
  ADD COLUMN request_fingerprint text,
  ADD COLUMN attempt_tag text UNIQUE;

ALTER TABLE public.marketing_sequence_expiry_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_sequence_expiry_policy_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_sequence_expiry_policy_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_provider_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_provider_receipt_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.marketing_sequence_expiry_policies,
  public.marketing_sequence_expiry_policy_state,
  public.marketing_sequence_expiry_policy_audit,
  public.marketing_provider_receipts, public.marketing_provider_receipt_audit
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.activate_marketing_sequence_expiry_policy(integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.register_marketing_sequence_expiry_policy(integer, interval, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.bind_marketing_sequence_expiry_policy() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.prevent_marketing_expiry_policy_mutation() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.prevent_marketing_expiry_audit_mutation() FROM PUBLIC, anon, authenticated, service_role;

-- Reject legacy historical sequences at every materialization, claim and
-- pre-provider attempt boundary, without mutating their existing rows.
CREATE OR REPLACE FUNCTION public.guard_marketing_delivery_expiry()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_expires_at timestamptz; v_starts_at timestamptz;
BEGIN
  SELECT expires_at, starts_at INTO v_expires_at, v_starts_at
  FROM public.marketing_sequences WHERE id = NEW.sequence_id;
  IF (TG_OP = 'UPDATE' AND NEW.status NOT IN ('queued', 'claimed', 'provider_inflight')) THEN
    RETURN NEW;
  END IF;
  IF NOT FOUND OR v_expires_at IS NULL OR NEW.due_at IS NULL
    OR NEW.due_at < v_starts_at OR NEW.due_at >= v_expires_at OR now() >= v_expires_at THEN
    IF TG_OP = 'INSERT' THEN RETURN NULL; END IF;
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER marketing_delivery_expiry_gate
BEFORE INSERT OR UPDATE OF status, due_at ON public.marketing_deliveries
FOR EACH ROW EXECUTE FUNCTION public.guard_marketing_delivery_expiry();

CREATE OR REPLACE FUNCTION public.guard_marketing_attempt_expiry()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.marketing_deliveries d
    JOIN public.marketing_sequences s ON s.id = d.sequence_id
    WHERE d.id = NEW.delivery_id AND d.due_at IS NOT NULL
      AND s.expiry_policy_version IS NOT NULL AND s.expires_at IS NOT NULL
      AND d.due_at < s.expires_at AND d.due_at <= now() AND now() < s.expires_at
  ) THEN RAISE EXCEPTION 'Marketing attempt is outside its bound sequence lifetime'; END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER marketing_attempt_expiry_gate
BEFORE INSERT ON public.marketing_delivery_attempts
FOR EACH ROW EXECUTE FUNCTION public.guard_marketing_attempt_expiry();
REVOKE ALL ON FUNCTION public.guard_marketing_delivery_expiry() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.guard_marketing_attempt_expiry() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.prevent_marketing_attempt_rebind()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $function$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.delivery_id IS DISTINCT FROM OLD.delivery_id
    OR NEW.attempt_no IS DISTINCT FROM OLD.attempt_no OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
    OR NEW.started_at IS DISTINCT FROM OLD.started_at
    OR NEW.provider_account_binding_ref IS DISTINCT FROM OLD.provider_account_binding_ref
    OR NEW.expected_sender IS DISTINCT FROM OLD.expected_sender
    OR NEW.request_fingerprint IS DISTINCT FROM OLD.request_fingerprint
    OR NEW.attempt_tag IS DISTINCT FROM OLD.attempt_tag THEN
    RAISE EXCEPTION 'Marketing attempt identity is immutable';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE TRIGGER marketing_attempt_identity_immutable
BEFORE UPDATE ON public.marketing_delivery_attempts
FOR EACH ROW EXECUTE FUNCTION public.prevent_marketing_attempt_rebind();
REVOKE ALL ON FUNCTION public.prevent_marketing_attempt_rebind() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.prevent_marketing_receipt_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $function$
BEGIN
  RAISE EXCEPTION 'Marketing provider receipts are append-only';
END;
$function$;
CREATE TRIGGER marketing_provider_receipt_immutable
BEFORE UPDATE OR DELETE ON public.marketing_provider_receipts
FOR EACH ROW EXECUTE FUNCTION public.prevent_marketing_receipt_mutation();
REVOKE ALL ON FUNCTION public.prevent_marketing_receipt_mutation() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.audit_marketing_provider_receipt_candidate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  INSERT INTO public.marketing_provider_receipt_audit(provider, provider_event_id, action)
    VALUES (NEW.provider, NEW.provider_event_id, 'candidate_receipt_recorded');
  RETURN NEW;
END;
$function$;
CREATE TRIGGER marketing_provider_receipt_audit_insert
AFTER INSERT ON public.marketing_provider_receipts
FOR EACH ROW EXECUTE FUNCTION public.audit_marketing_provider_receipt_candidate();
CREATE TRIGGER marketing_provider_receipt_audit_immutable
BEFORE UPDATE OR DELETE ON public.marketing_provider_receipt_audit
FOR EACH ROW EXECUTE FUNCTION public.prevent_marketing_receipt_mutation();
REVOKE ALL ON FUNCTION public.audit_marketing_provider_receipt_candidate() FROM PUBLIC, anon, authenticated, service_role;

-- Persist the canonical request binding before any injected provider I/O.
DROP FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid);
CREATE FUNCTION public.begin_marketing_delivery_attempt(p_delivery_id uuid, p_owner uuid)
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
  v_request_fingerprint := jsonb_build_object('to', v_person.email, 'topic', v_delivery.topic, 'stage', v_delivery.stage,
    'content_version', v_delivery.content_version, 'content_sha256', v_content_sha256, 'subject', v_subject,
    'text', v_text_body, 'html', v_html_body, 'consent_promise', v_consent_promise, 'idempotency_key', v_key)::text;
  INSERT INTO public.marketing_delivery_attempts
    (id, delivery_id, attempt_no, idempotency_key, state, expected_sender, request_fingerprint, attempt_tag)
  VALUES (v_attempt_id, v_delivery.id, v_delivery.attempt_count + 1, v_key, 'provider_inflight', NULL,
    v_request_fingerprint, v_attempt_id::text);
  UPDATE public.marketing_deliveries SET status = 'provider_inflight', claim_owner = NULL, claim_expires_at = NULL,
    attempt_count = attempt_count + 1, updated_at = now() WHERE id = v_delivery.id;
  RETURN QUERY SELECT v_attempt_id, v_key, v_person.email, v_delivery.topic, v_delivery.stage,
    v_delivery.content_version, v_content_sha256, v_subject, v_text_body, v_html_body, v_consent_promise,
    NULL::text, NULL::text, v_request_fingerprint, v_attempt_id::text;
END;
$function$;
ALTER FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid) SECURITY DEFINER;
REVOKE ALL ON FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid) TO service_role;

-- Existing failed webhooks describe downstream delivery, never API rejection.
CREATE OR REPLACE FUNCTION public.apply_marketing_delivery_webhook(
  p_provider_event_id text, p_provider_message_id text, p_event_type text, p_occurred_at timestamptz
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_delivery_id uuid; v_attempt_id uuid;
BEGIN
  IF p_event_type NOT IN ('delivered', 'bounced', 'complained', 'failed', 'suppressed') THEN RETURN false; END IF;
  SELECT id, delivery_id INTO v_attempt_id, v_delivery_id FROM public.marketing_delivery_attempts
    WHERE provider_message_id = p_provider_message_id AND state = 'provider_accepted' LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.marketing_provider_events(provider, provider_event_id, delivery_id, event_type, occurred_at)
    VALUES ('resend', p_provider_event_id, v_delivery_id, p_event_type, p_occurred_at)
    ON CONFLICT (provider, provider_event_id) DO NOTHING;
  IF NOT FOUND THEN RETURN true; END IF;
  UPDATE public.marketing_delivery_attempts SET completed_at = COALESCE(completed_at, p_occurred_at)
    WHERE id = v_attempt_id AND state = 'provider_accepted';
  IF p_event_type <> 'failed' THEN
    UPDATE public.marketing_delivery_attempts SET state = 'provider_accepted'
      WHERE id = v_attempt_id AND state = 'provider_accepted';
  END IF;
  UPDATE public.marketing_deliveries SET status = CASE WHEN p_event_type = 'failed' THEN 'provider_accepted' ELSE p_event_type END,
    updated_at = now() WHERE id = v_delivery_id AND status = 'provider_accepted';
  RETURN true;
END;
$function$;
ALTER FUNCTION public.apply_marketing_delivery_webhook(text, text, text, timestamptz) SECURITY DEFINER;
REVOKE ALL ON FUNCTION public.apply_marketing_delivery_webhook(text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_marketing_delivery_webhook(text, text, text, timestamptz) TO service_role;

COMMIT;
