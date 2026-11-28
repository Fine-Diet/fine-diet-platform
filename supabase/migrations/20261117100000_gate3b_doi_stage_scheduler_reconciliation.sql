-- Forward-only, source-only Gate 3b completion candidate.
-- No schedule or content is seeded; all marketing stages remain non-sendable.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

ALTER TABLE public.marketing_sequences
  ADD COLUMN sequence_version text,
  ADD COLUMN starts_at timestamptz,
  ADD COLUMN expires_at timestamptz,
  ADD COLUMN e1_content_version text,
  ADD COLUMN e1_content_sha256 text,
  ADD COLUMN e2_content_version text,
  ADD COLUMN e2_content_sha256 text,
  ADD COLUMN e3_content_version text,
  ADD COLUMN e3_content_sha256 text;

ALTER TABLE public.marketing_deliveries
  ADD COLUMN due_at timestamptz;

CREATE TABLE public.marketing_stage_registry (
  stage text PRIMARY KEY CHECK (stage IN ('e1', 'e2', 'e3')),
  content_topic text NOT NULL CHECK (content_topic IN ('nutritionInsights', 'productUpdates')),
  required_topics text[] NOT NULL,
  subscription_type text NOT NULL CHECK (subscription_type IN ('email_marketing', 'product_updates')),
  due_after_seconds integer CHECK (due_after_seconds IS NULL OR due_after_seconds BETWEEN 0 AND 31536000),
  schedule_enabled boolean NOT NULL DEFAULT false,
  CHECK (
    (stage = 'e1' AND required_topics = ARRAY['nutritionInsights', 'earlyAccess']::text[]
      AND content_topic = 'nutritionInsights' AND subscription_type = 'email_marketing') OR
    (stage = 'e2' AND required_topics = ARRAY['nutritionInsights']::text[]
      AND content_topic = 'nutritionInsights' AND subscription_type = 'email_marketing') OR
    (stage = 'e3' AND required_topics = ARRAY['productUpdates']::text[]
      AND content_topic = 'productUpdates' AND subscription_type = 'product_updates')
  ),
  CHECK (schedule_enabled = (due_after_seconds IS NOT NULL))
);

INSERT INTO public.marketing_stage_registry
  (stage, content_topic, required_topics, subscription_type, due_after_seconds, schedule_enabled)
VALUES
  ('e1', 'nutritionInsights', ARRAY['nutritionInsights', 'earlyAccess'], 'email_marketing', NULL, false),
  ('e2', 'nutritionInsights', ARRAY['nutritionInsights'], 'email_marketing', NULL, false),
  ('e3', 'productUpdates', ARRAY['productUpdates'], 'product_updates', NULL, false);

CREATE TABLE public.marketing_reconciliation_evidence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL UNIQUE REFERENCES public.marketing_delivery_attempts(id) ON DELETE RESTRICT,
  outcome text NOT NULL CHECK (outcome IN ('provider_accepted', 'provider_rejected')),
  evidence_ref text NOT NULL CHECK (length(evidence_ref) BETWEEN 1 AND 240),
  evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
  provider_message_id text,
  reconciled_at timestamptz NOT NULL DEFAULT now(),
  CHECK (outcome <> 'provider_accepted' OR provider_message_id IS NOT NULL)
);

CREATE TABLE public.marketing_content_payloads (
  stage text NOT NULL,
  content_version text NOT NULL,
  topic text NOT NULL,
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 240),
  text_body text NOT NULL CHECK (length(text_body) BETWEEN 1 AND 100000),
  html_body text NOT NULL CHECK (length(html_body) BETWEEN 1 AND 250000),
  consent_promise text NOT NULL CHECK (length(consent_promise) BETWEEN 1 AND 1000),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (stage, content_version),
  FOREIGN KEY (stage, content_version, topic)
    REFERENCES public.marketing_content_versions(stage, content_version, topic) ON DELETE RESTRICT
);

ALTER TABLE public.marketing_stage_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_reconciliation_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_content_payloads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.marketing_stage_registry, public.marketing_reconciliation_evidence,
  public.marketing_content_payloads
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.marketing_stage_registry,
  public.marketing_reconciliation_evidence, public.marketing_content_payloads TO service_role;

CREATE OR REPLACE FUNCTION public.validate_marketing_content_payload()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.marketing_content_versions v
    WHERE v.stage = NEW.stage AND v.content_version = NEW.content_version
      AND v.topic = NEW.topic AND v.content_sha256 = NEW.content_sha256
      AND v.revoked_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Marketing content payload must match an active approved version digest';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER marketing_content_payload_matches_version
BEFORE INSERT OR UPDATE ON public.marketing_content_payloads
FOR EACH ROW EXECUTE FUNCTION public.validate_marketing_content_payload();

CREATE OR REPLACE FUNCTION public.create_marketing_sequence_from_confirmed_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_version text;
  v_epoch integer;
  v_e1_version text;
  v_e1_sha256 text;
  v_e2_version text;
  v_e2_sha256 text;
  v_e3_version text;
  v_e3_sha256 text;
BEGIN
  IF NEW.event_type <> 'email_consent_confirmed'
     OR NEW.source <> 'email_consent_confirmation'
     OR COALESCE(NEW.metadata ->> 'consentTokenHash', '') !~ '^[a-f0-9]{64}$' THEN
    RETURN NEW;
  END IF;

  -- The consent RPC holds the person/preferences locks and inserts this event
  -- inside the same transaction. The token hash must match the server-written
  -- confirmation marker, excluding stale events and callback replays.
  SELECT COALESCE(NEW.metadata -> 'topics' ->> 'consentVersion', '')
  INTO v_version;
  IF v_version = '' OR NOT EXISTS (
    SELECT 1
    FROM public.people p
    JOIN public.email_preferences ep ON ep.person_id = p.id
    WHERE p.id = NEW.person_id
      AND p.email_marketing_opt_in IS TRUE
      AND p.status NOT IN ('blocked', 'unsubscribed')
      AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? 'emailSuppression')
      AND p.metadata ->> 'emailConsentConfirmedTokenHash' = NEW.metadata ->> 'consentTokenHash'
      AND ep.double_opt_in_confirmed_at = NEW.created_at
      AND ep.unsubscribe_all_at IS NULL
      AND (
        COALESCE((NEW.metadata -> 'topics' ->> 'nutritionInsights')::boolean, false)
        OR COALESCE((NEW.metadata -> 'topics' ->> 'productUpdates')::boolean, false)
        OR COALESCE((NEW.metadata -> 'topics' ->> 'earlyAccess')::boolean, false)
      )
  ) THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(max(consent_epoch), 0) + 1 INTO v_epoch
  FROM public.marketing_sequences WHERE person_id = NEW.person_id;
  SELECT c.content_version, c.content_sha256 INTO v_e1_version, v_e1_sha256
  FROM public.marketing_stage_registry r
  JOIN public.marketing_content_versions c ON c.stage = r.stage AND c.topic = r.content_topic
    AND c.revoked_at IS NULL
  JOIN public.marketing_content_payloads cp ON cp.stage = c.stage
    AND cp.content_version = c.content_version AND cp.topic = c.topic AND cp.content_sha256 = c.content_sha256
  WHERE r.stage = 'e1' AND r.schedule_enabled IS TRUE
  ORDER BY c.approved_at DESC, c.content_version DESC LIMIT 1;
  SELECT c.content_version, c.content_sha256 INTO v_e2_version, v_e2_sha256
  FROM public.marketing_stage_registry r
  JOIN public.marketing_content_versions c ON c.stage = r.stage AND c.topic = r.content_topic
    AND c.revoked_at IS NULL
  JOIN public.marketing_content_payloads cp ON cp.stage = c.stage
    AND cp.content_version = c.content_version AND cp.topic = c.topic AND cp.content_sha256 = c.content_sha256
  WHERE r.stage = 'e2' AND r.schedule_enabled IS TRUE
  ORDER BY c.approved_at DESC, c.content_version DESC LIMIT 1;
  SELECT c.content_version, c.content_sha256 INTO v_e3_version, v_e3_sha256
  FROM public.marketing_stage_registry r
  JOIN public.marketing_content_versions c ON c.stage = r.stage AND c.topic = r.content_topic
    AND c.revoked_at IS NULL
  JOIN public.marketing_content_payloads cp ON cp.stage = c.stage
    AND cp.content_version = c.content_version AND cp.topic = c.topic AND cp.content_sha256 = c.content_sha256
  WHERE r.stage = 'e3' AND r.schedule_enabled IS TRUE
  ORDER BY c.approved_at DESC, c.content_version DESC LIMIT 1;
  INSERT INTO public.marketing_sequences
    (person_id, source_event_id, consent_epoch, sequence_version, starts_at, expires_at,
     e1_content_version, e1_content_sha256, e2_content_version, e2_content_sha256,
     e3_content_version, e3_content_sha256)
  VALUES (NEW.person_id, NEW.id, v_epoch, v_version, NEW.created_at, NULL,
    v_e1_version, v_e1_sha256, v_e2_version, v_e2_sha256, v_e3_version, v_e3_sha256)
  ON CONFLICT (source_event_id) DO NOTHING;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER marketing_sequence_from_confirmed_doi
AFTER INSERT ON public.people_events
FOR EACH ROW EXECUTE FUNCTION public.create_marketing_sequence_from_confirmed_event();

CREATE OR REPLACE FUNCTION public.prevent_marketing_sequence_rebind()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.person_id IS DISTINCT FROM OLD.person_id
     OR NEW.source_event_id IS DISTINCT FROM OLD.source_event_id
     OR NEW.consent_epoch IS DISTINCT FROM OLD.consent_epoch
     OR NEW.sequence_version IS DISTINCT FROM OLD.sequence_version
     OR NEW.starts_at IS DISTINCT FROM OLD.starts_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
     OR NEW.e1_content_version IS DISTINCT FROM OLD.e1_content_version
     OR NEW.e1_content_sha256 IS DISTINCT FROM OLD.e1_content_sha256
     OR NEW.e2_content_version IS DISTINCT FROM OLD.e2_content_version
     OR NEW.e2_content_sha256 IS DISTINCT FROM OLD.e2_content_sha256
     OR NEW.e3_content_version IS DISTINCT FROM OLD.e3_content_version
     OR NEW.e3_content_sha256 IS DISTINCT FROM OLD.e3_content_sha256
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Marketing sequence identity and consent binding are immutable';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER marketing_sequence_identity_immutable
BEFORE UPDATE ON public.marketing_sequences
FOR EACH ROW EXECUTE FUNCTION public.prevent_marketing_sequence_rebind();

CREATE OR REPLACE FUNCTION public.materialize_due_marketing_deliveries(p_now timestamptz DEFAULT now())
RETURNS TABLE (delivery_id uuid)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF p_now IS NULL OR p_now > now() OR p_now < now() - interval '1 minute' THEN
    RAISE EXCEPTION 'Marketing scheduler time must be a fresh server-time value';
  END IF;
  RETURN QUERY
  WITH due AS (
    SELECT
      s.id AS sequence_id, s.person_id, r.stage, c.content_version,
      r.content_topic AS topic, s.starts_at + make_interval(secs => r.due_after_seconds) AS due_at
    FROM public.marketing_sequences s
    JOIN public.marketing_stage_registry r ON r.schedule_enabled IS TRUE
      AND r.due_after_seconds IS NOT NULL
    JOIN public.marketing_content_versions c ON c.stage = r.stage
      AND c.topic = r.content_topic AND c.revoked_at IS NULL
      AND c.content_version = CASE r.stage
        WHEN 'e1' THEN s.e1_content_version WHEN 'e2' THEN s.e2_content_version
        WHEN 'e3' THEN s.e3_content_version ELSE NULL END
      AND c.content_sha256 = CASE r.stage
        WHEN 'e1' THEN s.e1_content_sha256 WHEN 'e2' THEN s.e2_content_sha256
        WHEN 'e3' THEN s.e3_content_sha256 ELSE NULL END
    JOIN public.marketing_content_payloads cp ON cp.stage = c.stage
      AND cp.content_version = c.content_version AND cp.topic = c.topic
      AND cp.content_sha256 = c.content_sha256
    JOIN public.people p ON p.id = s.person_id
    JOIN public.email_preferences ep ON ep.person_id = s.person_id
    WHERE s.cancelled_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > p_now)
      AND s.starts_at + make_interval(secs => r.due_after_seconds) <= p_now
      AND p.email_marketing_opt_in IS TRUE AND p.status NOT IN ('blocked', 'unsubscribed')
      AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? 'emailSuppression')
      AND ep.double_opt_in_confirmed_at IS NOT NULL AND ep.unsubscribe_all_at IS NULL
      AND CASE r.stage
        WHEN 'e1' THEN ep.nutrition_insights IS TRUE AND ep.early_access IS TRUE
          AND EXISTS (SELECT 1 FROM public.subscriptions sub WHERE sub.person_id = s.person_id
            AND sub.subscription_type = 'email_marketing' AND sub.is_active IS TRUE)
        WHEN 'e2' THEN ep.nutrition_insights IS TRUE
          AND EXISTS (SELECT 1 FROM public.subscriptions sub WHERE sub.person_id = s.person_id
            AND sub.subscription_type = 'email_marketing' AND sub.is_active IS TRUE)
        WHEN 'e3' THEN ep.product_updates IS TRUE
          AND EXISTS (SELECT 1 FROM public.subscriptions sub WHERE sub.person_id = s.person_id
            AND sub.subscription_type = 'product_updates' AND sub.is_active IS TRUE)
        ELSE false END
    ORDER BY s.id, r.stage LIMIT 10
  ), inserted AS (
    INSERT INTO public.marketing_deliveries
      (sequence_id, person_id, stage, content_version, topic, due_at)
    SELECT d.sequence_id, d.person_id, d.stage, d.content_version, d.topic, d.due_at
    FROM due d
    ON CONFLICT (sequence_id, stage) DO NOTHING
    RETURNING id
  ), recoverable AS (
    SELECT d.id FROM public.marketing_deliveries d
    JOIN public.marketing_sequences s ON s.id = d.sequence_id
    JOIN public.marketing_stage_registry r ON r.stage = d.stage
      AND r.schedule_enabled IS TRUE AND r.due_after_seconds IS NOT NULL
      AND r.content_topic = d.topic
    JOIN public.marketing_content_versions c ON c.stage = d.stage
      AND c.content_version = d.content_version AND c.topic = d.topic
      AND c.revoked_at IS NULL
    JOIN public.marketing_content_payloads cp ON cp.stage = c.stage
      AND cp.content_version = c.content_version AND cp.topic = c.topic
      AND cp.content_sha256 = c.content_sha256
    JOIN public.people p ON p.id = d.person_id
    JOIN public.email_preferences ep ON ep.person_id = d.person_id
    WHERE (d.status = 'queued' OR (d.status = 'claimed' AND d.claim_expires_at <= now()))
      AND d.due_at IS NOT NULL AND d.due_at <= p_now
      AND s.cancelled_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > p_now)
      AND d.due_at = s.starts_at + make_interval(secs => r.due_after_seconds)
      AND c.content_version = CASE d.stage
        WHEN 'e1' THEN s.e1_content_version WHEN 'e2' THEN s.e2_content_version
        WHEN 'e3' THEN s.e3_content_version ELSE NULL END
      AND c.content_sha256 = CASE d.stage
        WHEN 'e1' THEN s.e1_content_sha256 WHEN 'e2' THEN s.e2_content_sha256
        WHEN 'e3' THEN s.e3_content_sha256 ELSE NULL END
      AND NOT EXISTS (SELECT 1 FROM public.marketing_delivery_attempts a WHERE a.delivery_id = d.id)
      AND p.email_marketing_opt_in IS TRUE AND p.status NOT IN ('blocked', 'unsubscribed')
      AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? 'emailSuppression')
      AND ep.double_opt_in_confirmed_at IS NOT NULL AND ep.unsubscribe_all_at IS NULL
      AND EXISTS (SELECT 1 FROM public.subscriptions sub WHERE sub.person_id = d.person_id
        AND sub.subscription_type = CASE WHEN d.stage = 'e3' THEN 'product_updates' ELSE 'email_marketing' END
        AND sub.is_active IS TRUE)
      AND CASE d.stage
        WHEN 'e1' THEN ep.nutrition_insights IS TRUE AND ep.early_access IS TRUE
        WHEN 'e2' THEN ep.nutrition_insights IS TRUE
        WHEN 'e3' THEN ep.product_updates IS TRUE
        ELSE false END
    ORDER BY d.due_at, d.id FOR UPDATE OF d SKIP LOCKED LIMIT 10
  )
  SELECT inserted.id FROM inserted
  UNION
  SELECT recoverable.id FROM recoverable;
END;
$function$;

-- Keep the legacy helper safe for internal callers: it can only create a row
-- for a scheduled stage that has a matching digest-bound content payload.
CREATE OR REPLACE FUNCTION public.create_marketing_delivery(
  p_sequence_id uuid, p_stage text, p_content_version text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_delivery_id uuid;
BEGIN
  INSERT INTO public.marketing_deliveries
    (sequence_id, person_id, stage, content_version, topic, due_at)
  SELECT s.id, s.person_id, r.stage, c.content_version, r.content_topic,
    s.starts_at + make_interval(secs => r.due_after_seconds)
  FROM public.marketing_sequences s
  JOIN public.marketing_stage_registry r ON r.stage = p_stage AND r.schedule_enabled IS TRUE
    AND r.due_after_seconds IS NOT NULL
  JOIN public.marketing_content_versions c ON c.stage = r.stage
    AND c.content_version = p_content_version AND c.topic = r.content_topic AND c.revoked_at IS NULL
    AND c.content_version = CASE r.stage
      WHEN 'e1' THEN s.e1_content_version WHEN 'e2' THEN s.e2_content_version
      WHEN 'e3' THEN s.e3_content_version ELSE NULL END
    AND c.content_sha256 = CASE r.stage
      WHEN 'e1' THEN s.e1_content_sha256 WHEN 'e2' THEN s.e2_content_sha256
      WHEN 'e3' THEN s.e3_content_sha256 ELSE NULL END
  JOIN public.marketing_content_payloads cp ON cp.stage = c.stage
    AND cp.content_version = c.content_version AND cp.topic = c.topic
    AND cp.content_sha256 = c.content_sha256
  WHERE s.id = p_sequence_id AND s.cancelled_at IS NULL
    AND (s.expires_at IS NULL OR s.expires_at > now())
  ON CONFLICT (sequence_id, stage) DO NOTHING
  RETURNING id INTO v_delivery_id;
  IF v_delivery_id IS NOT NULL THEN RETURN v_delivery_id; END IF;
  SELECT id INTO v_delivery_id FROM public.marketing_deliveries
  WHERE sequence_id = p_sequence_id AND stage = p_stage;
  RETURN v_delivery_id;
END;
$function$;

-- Due-time and expiry are rechecked atomically when a worker claims a row.
CREATE OR REPLACE FUNCTION public.claim_marketing_delivery(
  p_delivery_id uuid, p_owner uuid, p_lease_seconds integer DEFAULT 60
)
RETURNS SETOF public.marketing_deliveries
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_delivery public.marketing_deliveries%ROWTYPE;
BEGIN
  IF p_delivery_id IS NULL OR p_owner IS NULL OR p_lease_seconds NOT BETWEEN 1 AND 300 THEN
    RAISE EXCEPTION 'Invalid marketing delivery claim';
  END IF;
  SELECT d.* INTO v_delivery FROM public.marketing_deliveries d
  JOIN public.marketing_sequences s ON s.id = d.sequence_id
  WHERE d.id = p_delivery_id AND d.due_at IS NOT NULL AND d.due_at <= now()
    AND (s.expires_at IS NULL OR s.expires_at > now())
    AND (d.status = 'queued' OR (d.status = 'claimed' AND d.claim_expires_at <= now()))
  FOR UPDATE OF d SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.marketing_deliveries
  SET status = 'claimed', claim_owner = p_owner,
      claim_expires_at = now() + make_interval(secs => p_lease_seconds), updated_at = now()
  WHERE id = v_delivery.id RETURNING * INTO v_delivery;
  RETURN NEXT v_delivery;
END;
$function$;

-- Content must be present as an approved, digest-bound server record before an
-- attempt is durably marked. The application recomputes the digest once more
-- before handing content to the injected provider adapter.
DROP FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid);
CREATE FUNCTION public.begin_marketing_delivery_attempt(
  p_delivery_id uuid, p_owner uuid
)
RETURNS TABLE (
  attempt_id uuid, idempotency_key text, recipient_email text, topic text,
  stage text, content_version text, content_sha256 text,
  subject text, text_body text, html_body text, consent_promise text
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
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
BEGIN
  SELECT person_id INTO v_delivery.person_id FROM public.marketing_deliveries WHERE id = p_delivery_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO v_person FROM public.people WHERE id = v_delivery.person_id FOR UPDATE;
  SELECT * INTO v_preferences FROM public.email_preferences WHERE person_id = v_delivery.person_id FOR UPDATE;
  SELECT * INTO v_delivery FROM public.marketing_deliveries WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND OR v_delivery.status <> 'claimed'
     OR v_delivery.claim_owner IS DISTINCT FROM p_owner
     OR v_delivery.claim_expires_at <= now()
     OR v_delivery.due_at IS NULL OR v_delivery.due_at > now() THEN
    RETURN;
  END IF;

  SELECT p.content_sha256, p.subject, p.text_body, p.html_body, p.consent_promise
  INTO v_content_sha256, v_subject, v_text_body, v_html_body, v_consent_promise
  FROM public.marketing_content_payloads p
  JOIN public.marketing_sequences s ON s.id = v_delivery.sequence_id
  JOIN public.marketing_stage_registry r ON r.stage = v_delivery.stage
    AND r.schedule_enabled IS TRUE AND r.due_after_seconds IS NOT NULL
    AND r.content_topic = v_delivery.topic
  JOIN public.marketing_content_versions v ON v.stage = p.stage
    AND v.content_version = p.content_version AND v.topic = p.topic
    AND v.content_sha256 = p.content_sha256 AND v.revoked_at IS NULL
  WHERE p.stage = v_delivery.stage AND p.content_version = v_delivery.content_version
    AND p.topic = v_delivery.topic
    AND p.content_version = CASE v_delivery.stage
      WHEN 'e1' THEN s.e1_content_version WHEN 'e2' THEN s.e2_content_version
      WHEN 'e3' THEN s.e3_content_version ELSE NULL END
    AND p.content_sha256 = CASE v_delivery.stage
      WHEN 'e1' THEN s.e1_content_sha256 WHEN 'e2' THEN s.e2_content_sha256
      WHEN 'e3' THEN s.e3_content_sha256 ELSE NULL END;
  IF NOT FOUND THEN
    UPDATE public.marketing_deliveries SET status = 'cancelled', claim_owner = NULL,
      claim_expires_at = NULL, updated_at = now() WHERE id = v_delivery.id;
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.subscriptions s WHERE s.person_id = v_delivery.person_id
      AND s.subscription_type = CASE WHEN v_delivery.stage = 'e3'
        THEN 'product_updates' ELSE 'email_marketing' END AND s.is_active IS TRUE
  ) INTO v_subscription;
  v_allowed := v_person.id IS NOT NULL AND v_preferences.person_id IS NOT NULL
    AND v_person.email_marketing_opt_in IS TRUE
    AND v_person.status NOT IN ('blocked', 'unsubscribed')
    AND NOT (COALESCE(v_person.metadata, '{}'::jsonb) ? 'emailSuppression')
    AND v_preferences.double_opt_in_confirmed_at IS NOT NULL
    AND v_preferences.unsubscribe_all_at IS NULL AND v_subscription
    AND EXISTS (SELECT 1 FROM public.marketing_sequences s WHERE s.id = v_delivery.sequence_id
      AND s.cancelled_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now()))
    AND CASE v_delivery.stage
      WHEN 'e1' THEN v_preferences.nutrition_insights IS TRUE AND v_preferences.early_access IS TRUE
      WHEN 'e2' THEN v_preferences.nutrition_insights IS TRUE
      WHEN 'e3' THEN v_preferences.product_updates IS TRUE
      ELSE false END;
  IF NOT v_allowed OR v_person.email IS NULL OR v_delivery.attempt_count >= 3 THEN
    UPDATE public.marketing_deliveries SET status = CASE WHEN NOT v_allowed THEN 'suppressed' ELSE 'cancelled' END,
      claim_owner = NULL, claim_expires_at = NULL, updated_at = now() WHERE id = v_delivery.id;
    RETURN;
  END IF;

  v_key := 'fd-marketing-' || v_delivery.id::text || '-' || (v_delivery.attempt_count + 1)::text;
  INSERT INTO public.marketing_delivery_attempts (delivery_id, attempt_no, idempotency_key, state)
  VALUES (v_delivery.id, v_delivery.attempt_count + 1, v_key, 'provider_inflight')
  RETURNING id INTO v_attempt_id;
  UPDATE public.marketing_deliveries SET status = 'provider_inflight', claim_owner = NULL,
    claim_expires_at = NULL, attempt_count = attempt_count + 1, updated_at = now()
  WHERE id = v_delivery.id;
  RETURN QUERY SELECT v_attempt_id, v_key, v_person.email, v_delivery.topic,
    v_delivery.stage, v_delivery.content_version, v_content_sha256,
    v_subject, v_text_body, v_html_body, v_consent_promise;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reconcile_marketing_delivery_attempt(
  p_attempt_id uuid, p_outcome text, p_evidence_ref text, p_evidence_sha256 text,
  p_provider_message_id text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  -- Full reconciliation is held until a trusted evidence and authorization
  -- mechanism is approved and implemented.
  RETURN false;
END;
$function$;

-- Stop direct service-role UPDATEs from bypassing the transition functions.
-- Existing worker/webhook transitions execute as the migration owner with a
-- fixed empty search_path; the reconciliation RPC remains an unconditional deny.
ALTER FUNCTION public.materialize_due_marketing_deliveries(timestamptz) SECURITY DEFINER;
ALTER FUNCTION public.create_marketing_delivery(uuid, text, text) SECURITY DEFINER;
ALTER FUNCTION public.claim_marketing_delivery(uuid, uuid, integer) SECURITY DEFINER;
ALTER FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid) SECURITY DEFINER;
ALTER FUNCTION public.cancel_unsent_marketing_stages() SECURITY DEFINER;
ALTER FUNCTION public.finish_marketing_delivery_attempt(uuid, text, text, text) SECURITY DEFINER;
ALTER FUNCTION public.retry_rejected_marketing_delivery(uuid) SECURITY DEFINER;
ALTER FUNCTION public.apply_marketing_delivery_webhook(text, text, text, timestamptz) SECURITY DEFINER;
REVOKE INSERT, UPDATE, DELETE ON public.marketing_sequences, public.marketing_deliveries,
  public.marketing_delivery_attempts, public.marketing_provider_events FROM service_role;
REVOKE ALL ON FUNCTION public.reconcile_marketing_delivery_attempt(uuid, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON public.marketing_reconciliation_evidence FROM service_role;

REVOKE ALL ON FUNCTION public.create_marketing_sequence_from_confirmed_event() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.prevent_marketing_sequence_rebind() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.validate_marketing_content_payload() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_marketing_sequence(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.materialize_due_marketing_deliveries(timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_marketing_delivery(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_marketing_delivery(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.materialize_due_marketing_deliveries(timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_marketing_delivery(uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_marketing_delivery(uuid, text, text) TO service_role;

COMMIT;
