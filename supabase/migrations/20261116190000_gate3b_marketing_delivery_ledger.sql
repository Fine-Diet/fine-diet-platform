-- Forward-only Gate 3b marketing delivery ledger.
-- Source artifact only: never apply to hosted Supabase without separate approval.
-- This migration intentionally creates no approved content rows, so delivery
-- creation remains default-deny until exact stage/content digests are reviewed.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

DO $preflight$
BEGIN
  IF to_regclass('public.people') IS NULL
     OR to_regclass('public.people_events') IS NULL
     OR to_regclass('public.email_preferences') IS NULL
     OR to_regclass('public.subscriptions') IS NULL THEN
    RAISE EXCEPTION 'Gate 3b ledger requires the accepted email-consent schema';
  END IF;
  IF to_regrole('anon') IS NULL OR to_regrole('authenticated') IS NULL OR to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'Gate 3b ledger requires Supabase API roles';
  END IF;
END;
$preflight$;

-- Assessment notifications use the existing submission FK and target
-- uniqueness. A 2xx here means n8n transport accepted the HTTP request only;
-- it never proves a result email was delivered.
ALTER TABLE public.webhook_outbox
  ADD COLUMN IF NOT EXISTS claim_owner uuid,
  ADD COLUMN IF NOT EXISTS claim_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS transport_outcome text NOT NULL DEFAULT 'not_attempted',
  ADD COLUMN IF NOT EXISTS outbound_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS transport_accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_error_code text;
ALTER TABLE public.webhook_outbox DROP CONSTRAINT IF EXISTS check_webhook_outbox_status;
ALTER TABLE public.webhook_outbox DROP CONSTRAINT IF EXISTS webhook_outbox_status_check;
ALTER TABLE public.webhook_outbox
  ADD CONSTRAINT check_webhook_outbox_status
    CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'reconcile_required')),
  ADD CONSTRAINT webhook_outbox_transport_outcome_check
  CHECK (transport_outcome IN ('not_attempted', 'outbound_started', 'transport_accepted', 'reconcile_required'));
REVOKE ALL ON public.webhook_outbox FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.webhook_outbox TO service_role;
CREATE INDEX IF NOT EXISTS webhook_outbox_assessment_pending_idx
  ON public.webhook_outbox (created_at, id)
  WHERE target = 'n8n_email_capture' AND status = 'pending';

CREATE OR REPLACE FUNCTION public.claim_assessment_webhook_outbox(
  p_owner uuid, p_limit integer DEFAULT 10, p_lease_seconds integer DEFAULT 30
)
RETURNS SETOF public.webhook_outbox
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF p_owner IS NULL OR p_limit NOT BETWEEN 1 AND 10 OR p_lease_seconds NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Invalid assessment outbox claim';
  END IF;
  -- Lease expiry is safe to recover only before the durable outbound marker.
  -- Once marked, the request may have reached n8n, so settle it for manual
  -- reconciliation and never hand it to another sender.
  WITH uncertain AS (
    SELECT id FROM public.webhook_outbox
    WHERE target = 'n8n_email_capture' AND status = 'sending'
      AND claim_expires_at <= now() AND outbound_started_at IS NOT NULL
    ORDER BY created_at, id
    FOR UPDATE SKIP LOCKED
    LIMIT p_limit
  )
  UPDATE public.webhook_outbox o
  SET status = 'reconcile_required', transport_outcome = 'reconcile_required',
      last_error_code = 'worker_lost_after_outbound_start',
      claim_owner = NULL, claim_expires_at = NULL
  FROM uncertain u WHERE o.id = u.id;

  RETURN QUERY
  WITH candidates AS (
    SELECT id FROM public.webhook_outbox
    WHERE target = 'n8n_email_capture' AND submission_id IS NOT NULL
      AND transport_outcome = 'not_attempted'
      AND (status = 'pending' OR (status = 'sending'
        AND claim_expires_at <= now() AND outbound_started_at IS NULL))
    ORDER BY created_at, id
    FOR UPDATE SKIP LOCKED
    LIMIT p_limit
  )
  UPDATE public.webhook_outbox o
  SET status = 'sending', attempts = attempts + 1, claimed_at = now(),
      claim_owner = p_owner, claim_expires_at = now() + make_interval(secs => p_lease_seconds),
      outbound_started_at = NULL, last_attempt_at = now()
  FROM candidates c
  WHERE o.id = c.id
  RETURNING o.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.start_assessment_webhook_dispatch(
  p_outbox_id uuid, p_owner uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  UPDATE public.webhook_outbox
  SET outbound_started_at = now(), transport_outcome = 'outbound_started'
  WHERE id = p_outbox_id AND target = 'n8n_email_capture' AND status = 'sending'
    AND claim_owner = p_owner AND claim_expires_at > now()
    AND outbound_started_at IS NULL AND transport_outcome = 'not_attempted';
  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.finish_assessment_webhook_dispatch(
  p_outbox_id uuid, p_owner uuid, p_outcome text, p_error_code text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF p_outcome NOT IN ('transport_accepted', 'reconcile_required', 'preflight_rejected') THEN
    RAISE EXCEPTION 'Invalid assessment dispatch outcome';
  END IF;
  UPDATE public.webhook_outbox
  SET status = CASE p_outcome
        WHEN 'transport_accepted' THEN 'sent'
        WHEN 'preflight_rejected' THEN 'failed'
        ELSE 'reconcile_required' END,
      transport_outcome = CASE p_outcome
        WHEN 'transport_accepted' THEN 'transport_accepted'
        WHEN 'preflight_rejected' THEN 'not_attempted'
        ELSE 'reconcile_required' END,
      transport_accepted_at = CASE WHEN p_outcome = 'transport_accepted' THEN now() ELSE NULL END,
      last_error_code = left(p_error_code, 64), claim_owner = NULL, claim_expires_at = NULL
  WHERE id = p_outbox_id AND target = 'n8n_email_capture' AND status = 'sending'
    AND claim_owner = p_owner AND claim_expires_at > now()
    AND ((p_outcome = 'preflight_rejected' AND outbound_started_at IS NULL)
      OR (p_outcome IN ('transport_accepted', 'reconcile_required') AND outbound_started_at IS NOT NULL));
  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_assessment_webhook_outbox(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.start_assessment_webhook_dispatch(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_assessment_webhook_dispatch(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_assessment_webhook_outbox(uuid, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.start_assessment_webhook_dispatch(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_assessment_webhook_dispatch(uuid, uuid, text, text) TO service_role;

CREATE TABLE public.marketing_content_versions (
  stage text NOT NULL CHECK (stage ~ '^[a-z0-9_]{1,48}$'),
  content_version text NOT NULL CHECK (content_version ~ '^[a-zA-Z0-9._-]{1,96}$'),
  topic text NOT NULL CHECK (topic IN ('productUpdates', 'nutritionInsights', 'programOffers', 'earlyAccess')),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  approved_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  PRIMARY KEY (stage, content_version),
  UNIQUE (stage, content_version, topic)
);

CREATE TABLE public.marketing_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id uuid NOT NULL REFERENCES public.people(id) ON DELETE RESTRICT,
  source_event_id uuid NOT NULL REFERENCES public.people_events(id) ON DELETE RESTRICT,
  consent_epoch integer NOT NULL DEFAULT 1 CHECK (consent_epoch > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  UNIQUE (source_event_id),
  UNIQUE (id, person_id)
);

CREATE TABLE public.marketing_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence_id uuid NOT NULL,
  person_id uuid NOT NULL,
  stage text NOT NULL,
  content_version text NOT NULL,
  topic text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN (
    'queued', 'claimed', 'provider_inflight', 'provider_accepted',
    'reconcile_required', 'provider_rejected', 'delivered', 'bounced',
    'complained', 'suppressed', 'cancelled'
  )),
  claim_owner uuid,
  claim_expires_at timestamptz,
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
  provider_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (sequence_id, person_id) REFERENCES public.marketing_sequences(id, person_id) ON DELETE RESTRICT,
  FOREIGN KEY (stage, content_version, topic)
    REFERENCES public.marketing_content_versions(stage, content_version, topic) ON DELETE RESTRICT,
  UNIQUE (sequence_id, stage),
  CHECK ((status = 'claimed') = (claim_owner IS NOT NULL AND claim_expires_at IS NOT NULL))
);

CREATE TABLE public.marketing_delivery_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES public.marketing_deliveries(id) ON DELETE RESTRICT,
  attempt_no integer NOT NULL CHECK (attempt_no BETWEEN 1 AND 3),
  idempotency_key text NOT NULL UNIQUE,
  state text NOT NULL CHECK (state IN ('provider_inflight', 'provider_accepted', 'provider_rejected', 'reconcile_required')),
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  provider_message_id text,
  bounded_error_code text,
  UNIQUE (delivery_id, attempt_no)
);

CREATE TABLE public.marketing_provider_events (
  provider text NOT NULL CHECK (provider = 'resend'),
  provider_event_id text NOT NULL,
  delivery_id uuid NOT NULL REFERENCES public.marketing_deliveries(id) ON DELETE RESTRICT,
  event_type text NOT NULL CHECK (event_type IN ('delivered', 'bounced', 'complained', 'failed', 'suppressed')),
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_event_id)
);

CREATE INDEX marketing_delivery_claimable_idx
  ON public.marketing_deliveries (created_at, id)
  WHERE status IN ('queued', 'claimed');
CREATE INDEX marketing_attempt_provider_message_idx
  ON public.marketing_delivery_attempts (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

ALTER TABLE public.marketing_content_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_delivery_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketing_provider_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.marketing_content_versions, public.marketing_sequences,
  public.marketing_deliveries, public.marketing_delivery_attempts,
  public.marketing_provider_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.marketing_content_versions, public.marketing_sequences,
  public.marketing_deliveries, public.marketing_delivery_attempts,
  public.marketing_provider_events TO service_role;
-- The service role may maintain approved content records. Sequence creation,
-- delivery transitions, attempt creation, and provider-event recording happen
-- only through the guarded functions below.
GRANT INSERT, UPDATE, DELETE ON public.marketing_content_versions TO service_role;
REVOKE INSERT, UPDATE, DELETE ON public.marketing_sequences,
  public.marketing_deliveries, public.marketing_delivery_attempts,
  public.marketing_provider_events FROM service_role;

CREATE OR REPLACE FUNCTION public.create_marketing_sequence(p_source_event_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_person_id uuid;
  v_id uuid;
  v_sequence_version text;
  v_starts_at timestamptz;
  v_e1_version text;
  v_e1_sha256 text;
  v_e2_version text;
  v_e2_sha256 text;
  v_e3_version text;
  v_e3_sha256 text;
BEGIN
  SELECT e.person_id INTO v_person_id
  FROM public.people_events e
  JOIN public.people p ON p.id = e.person_id
  JOIN public.email_preferences ep ON ep.person_id = p.id
  WHERE e.id = p_source_event_id
    AND e.event_type = 'email_consent_confirmed'
    AND p.email_marketing_opt_in IS TRUE
    AND p.status NOT IN ('blocked', 'unsubscribed')
    AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? 'emailSuppression')
    AND ep.double_opt_in_confirmed_at IS NOT NULL
    AND ep.unsubscribe_all_at IS NULL
    AND (
      COALESCE((e.metadata -> 'topics' ->> 'productUpdates')::boolean, false)
      OR COALESCE((e.metadata -> 'topics' ->> 'nutritionInsights')::boolean, false)
      OR COALESCE((e.metadata -> 'topics' ->> 'programOffers')::boolean, false)
      OR COALESCE((e.metadata -> 'topics' ->> 'earlyAccess')::boolean, false)
    )
  FOR KEY SHARE OF e, p, ep;
  IF v_person_id IS NULL THEN RETURN NULL; END IF;

  SELECT e.metadata -> 'topics' ->> 'consentVersion', e.created_at
  INTO v_sequence_version, v_starts_at
  FROM public.people_events e WHERE e.id = p_source_event_id;
  SELECT c.content_version, c.content_sha256 INTO v_e1_version, v_e1_sha256
  FROM public.marketing_stage_registry r
  JOIN public.marketing_content_versions c ON c.stage = r.stage AND c.topic = r.content_topic AND c.revoked_at IS NULL
  JOIN public.marketing_content_payloads cp ON cp.stage = c.stage AND cp.content_version = c.content_version
    AND cp.topic = c.topic AND cp.content_sha256 = c.content_sha256
  WHERE r.stage = 'e1' AND r.schedule_enabled IS TRUE ORDER BY c.approved_at DESC, c.content_version DESC LIMIT 1;
  SELECT c.content_version, c.content_sha256 INTO v_e2_version, v_e2_sha256
  FROM public.marketing_stage_registry r
  JOIN public.marketing_content_versions c ON c.stage = r.stage AND c.topic = r.content_topic AND c.revoked_at IS NULL
  JOIN public.marketing_content_payloads cp ON cp.stage = c.stage AND cp.content_version = c.content_version
    AND cp.topic = c.topic AND cp.content_sha256 = c.content_sha256
  WHERE r.stage = 'e2' AND r.schedule_enabled IS TRUE ORDER BY c.approved_at DESC, c.content_version DESC LIMIT 1;
  SELECT c.content_version, c.content_sha256 INTO v_e3_version, v_e3_sha256
  FROM public.marketing_stage_registry r
  JOIN public.marketing_content_versions c ON c.stage = r.stage AND c.topic = r.content_topic AND c.revoked_at IS NULL
  JOIN public.marketing_content_payloads cp ON cp.stage = c.stage AND cp.content_version = c.content_version
    AND cp.topic = c.topic AND cp.content_sha256 = c.content_sha256
  WHERE r.stage = 'e3' AND r.schedule_enabled IS TRUE ORDER BY c.approved_at DESC, c.content_version DESC LIMIT 1;

  INSERT INTO public.marketing_sequences
    (person_id, source_event_id, sequence_version, starts_at, e1_content_version, e1_content_sha256,
     e2_content_version, e2_content_sha256, e3_content_version, e3_content_sha256)
  VALUES (v_person_id, p_source_event_id, v_sequence_version, v_starts_at,
    v_e1_version, v_e1_sha256, v_e2_version, v_e2_sha256, v_e3_version, v_e3_sha256)
  ON CONFLICT (source_event_id) DO UPDATE
    SET source_event_id = EXCLUDED.source_event_id
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_marketing_delivery(
  p_sequence_id uuid, p_stage text, p_content_version text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_person_id uuid;
  v_topic text;
  v_id uuid;
BEGIN
  SELECT person_id INTO v_person_id FROM public.marketing_sequences
  WHERE id = p_sequence_id AND cancelled_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT topic INTO v_topic FROM public.marketing_content_versions
  WHERE stage = p_stage AND content_version = p_content_version AND revoked_at IS NULL
    AND CASE p_stage
      WHEN 'e1' THEN topic IN ('nutritionInsights', 'earlyAccess')
      WHEN 'e2' THEN topic = 'nutritionInsights'
      WHEN 'e3' THEN topic = 'productUpdates'
      ELSE false END;
  IF NOT FOUND THEN RETURN NULL; END IF;

  INSERT INTO public.marketing_deliveries
    (sequence_id, person_id, stage, content_version, topic)
  VALUES (p_sequence_id, v_person_id, p_stage, p_content_version, v_topic)
  ON CONFLICT (sequence_id, stage) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT id INTO v_id FROM public.marketing_deliveries
  WHERE sequence_id = p_sequence_id AND stage = p_stage;
  RETURN v_id;
END;
$function$;

-- Claim lease is short and only recoverable before an attempt starts.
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
  SELECT * INTO v_delivery FROM public.marketing_deliveries d
  WHERE d.id = p_delivery_id AND (d.status = 'queued'
     OR (d.status = 'claimed' AND d.claim_expires_at <= now()))
  FOR UPDATE SKIP LOCKED LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.marketing_deliveries
  SET status = 'claimed', claim_owner = p_owner,
      claim_expires_at = now() + make_interval(secs => p_lease_seconds), updated_at = now()
  WHERE id = v_delivery.id
  RETURNING * INTO v_delivery;
  RETURN NEXT v_delivery;
END;
$function$;

-- This is the last DB policy read before provider I/O. It stores the attempt
-- and idempotency key first. Unknown outcomes cannot be claimed again.
CREATE OR REPLACE FUNCTION public.begin_marketing_delivery_attempt(
  p_delivery_id uuid, p_owner uuid
)
RETURNS TABLE (attempt_id uuid, idempotency_key text, recipient_email text, topic text)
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
  v_content_active boolean;
  v_sequence_active boolean;
BEGIN
  SELECT person_id INTO v_delivery.person_id FROM public.marketing_deliveries
  WHERE id = p_delivery_id;
  IF NOT FOUND THEN RETURN; END IF;
  -- Consent writers lock people first; preserve that lock order here.
  SELECT * INTO v_person FROM public.people WHERE id = v_delivery.person_id FOR UPDATE;
  SELECT * INTO v_preferences FROM public.email_preferences
  WHERE person_id = v_delivery.person_id FOR UPDATE;
  SELECT * INTO v_delivery FROM public.marketing_deliveries
  WHERE id = p_delivery_id FOR UPDATE;
  IF NOT FOUND OR v_delivery.status <> 'claimed'
     OR v_delivery.claim_owner IS DISTINCT FROM p_owner
     OR v_delivery.claim_expires_at <= now() THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.subscriptions s WHERE s.person_id = v_delivery.person_id
      AND s.subscription_type = CASE WHEN v_delivery.stage = 'e3'
        THEN 'product_updates' ELSE 'email_marketing' END
      AND s.is_active IS TRUE
  ) INTO v_subscription;
  SELECT EXISTS (
    SELECT 1 FROM public.marketing_content_versions c
    WHERE c.stage = v_delivery.stage AND c.content_version = v_delivery.content_version
      AND c.topic = v_delivery.topic AND c.revoked_at IS NULL
  ) INTO v_content_active;
  SELECT EXISTS (
    SELECT 1 FROM public.marketing_sequences s
    WHERE s.id = v_delivery.sequence_id AND s.cancelled_at IS NULL
  ) INTO v_sequence_active;
  v_allowed := v_person.id IS NOT NULL AND v_preferences.person_id IS NOT NULL
    AND v_content_active AND v_sequence_active
    AND v_person.email_marketing_opt_in IS TRUE
    AND v_person.status NOT IN ('blocked', 'unsubscribed')
    AND NOT (COALESCE(v_person.metadata, '{}'::jsonb) ? 'emailSuppression')
    AND v_preferences.double_opt_in_confirmed_at IS NOT NULL
    AND v_preferences.unsubscribe_all_at IS NULL
    AND v_subscription
    AND CASE v_delivery.stage
      WHEN 'e1' THEN v_preferences.nutrition_insights AND v_preferences.early_access
      WHEN 'e2' THEN v_preferences.nutrition_insights
      WHEN 'e3' THEN v_preferences.product_updates
      ELSE false END;
  IF NOT v_allowed OR v_person.email IS NULL OR v_delivery.attempt_count >= 3 THEN
    UPDATE public.marketing_deliveries SET status = CASE WHEN NOT v_allowed THEN 'suppressed' ELSE 'cancelled' END,
      claim_owner = NULL, claim_expires_at = NULL, updated_at = now()
    WHERE id = v_delivery.id;
    RETURN;
  END IF;

  v_key := 'fd-marketing-' || v_delivery.id::text || '-' || (v_delivery.attempt_count + 1)::text;
  INSERT INTO public.marketing_delivery_attempts (delivery_id, attempt_no, idempotency_key, state)
  VALUES (v_delivery.id, v_delivery.attempt_count + 1, v_key, 'provider_inflight')
  RETURNING id INTO v_attempt_id;
  UPDATE public.marketing_deliveries SET status = 'provider_inflight',
    claim_owner = NULL, claim_expires_at = NULL,
    attempt_count = attempt_count + 1, updated_at = now()
  WHERE id = v_delivery.id;
  RETURN QUERY SELECT v_attempt_id, v_key, v_person.email, v_delivery.topic;
END;
$function$;

-- Unsubscribe, suppression, or removal of a confirmed topic cancels every
-- not-yet-attempted stage. In-flight attempts remain non-resendable and must
-- be reconciled from provider evidence.
CREATE OR REPLACE FUNCTION public.cancel_unsent_marketing_stages()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_cancel boolean := false;
  v_person_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'email_preferences' THEN
    v_person_id := NEW.person_id;
    v_cancel := NEW.unsubscribe_all_at IS NOT NULL
      OR NEW.double_opt_in_confirmed_at IS NULL
      OR (OLD.product_updates IS TRUE AND NEW.product_updates IS NOT TRUE)
      OR (OLD.nutrition_insights IS TRUE AND NEW.nutrition_insights IS NOT TRUE)
      OR (OLD.program_offers IS TRUE AND NEW.program_offers IS NOT TRUE)
      OR (OLD.early_access IS TRUE AND NEW.early_access IS NOT TRUE);
  ELSE
    v_person_id := NEW.id;
    v_cancel := NEW.status IN ('blocked', 'unsubscribed')
      OR NEW.email_marketing_opt_in IS NOT TRUE
      OR (COALESCE(NEW.metadata, '{}'::jsonb) ? 'emailSuppression');
  END IF;
  IF v_cancel THEN
    UPDATE public.marketing_sequences SET cancelled_at = COALESCE(cancelled_at, now())
    WHERE person_id = v_person_id AND cancelled_at IS NULL;
    UPDATE public.marketing_deliveries SET status = 'cancelled', claim_owner = NULL,
      claim_expires_at = NULL, updated_at = now()
    WHERE person_id = v_person_id AND status IN ('queued', 'claimed');
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER email_preferences_cancel_marketing_stages
AFTER UPDATE OF unsubscribe_all_at, double_opt_in_confirmed_at, product_updates,
  nutrition_insights, program_offers, early_access ON public.email_preferences
FOR EACH ROW EXECUTE FUNCTION public.cancel_unsent_marketing_stages();

CREATE TRIGGER people_cancel_marketing_stages
AFTER UPDATE OF status, email_marketing_opt_in, metadata ON public.people
FOR EACH ROW EXECUTE FUNCTION public.cancel_unsent_marketing_stages();

CREATE OR REPLACE FUNCTION public.finish_marketing_delivery_attempt(
  p_attempt_id uuid, p_outcome text, p_provider_message_id text DEFAULT NULL,
  p_error_code text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_state text;
BEGIN
  IF p_outcome NOT IN ('provider_accepted', 'provider_rejected', 'reconcile_required') THEN
    RAISE EXCEPTION 'Invalid provider outcome';
  END IF;
  -- The current provider contract has no independently verifiable proof of
  -- definitive nonacceptance. A caller supplied error code is insufficient.
  -- Status values supplied by a caller cannot resolve provider outcomes while
  -- the trusted receipt/authorization path is held. Unknowns may only be
  -- quarantined here; definitive outcomes remain unrecorded.
  IF p_outcome <> 'reconcile_required' THEN RETURN false; END IF;
  UPDATE public.marketing_delivery_attempts
  SET state = p_outcome, completed_at = now(), provider_message_id = p_provider_message_id,
      bounded_error_code = left(p_error_code, 64)
  WHERE id = p_attempt_id AND state = 'provider_inflight'
  RETURNING state INTO v_state;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE public.marketing_deliveries d SET status = p_outcome,
    provider_message_id = p_provider_message_id, updated_at = now()
  FROM public.marketing_delivery_attempts a
  WHERE a.id = p_attempt_id AND d.id = a.delivery_id;
  RETURN true;
END;
$function$;

-- Manual retry is held until definitive nonacceptance can be verified.
CREATE OR REPLACE FUNCTION public.retry_rejected_marketing_delivery(p_delivery_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION public.apply_marketing_delivery_webhook(
  p_provider_event_id text, p_provider_message_id text, p_event_type text, p_occurred_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_delivery_id uuid;
  v_attempt_id uuid;
  v_delivery_status text;
BEGIN
  IF p_event_type NOT IN ('delivered', 'bounced', 'complained', 'failed', 'suppressed') THEN
    RETURN false;
  END IF;
  SELECT id, delivery_id INTO v_attempt_id, v_delivery_id FROM public.marketing_delivery_attempts
  WHERE provider_message_id = p_provider_message_id AND state = 'provider_accepted'
  ORDER BY started_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO public.marketing_provider_events(provider, provider_event_id, delivery_id, event_type, occurred_at)
  VALUES ('resend', p_provider_event_id, v_delivery_id, p_event_type, p_occurred_at)
  ON CONFLICT (provider, provider_event_id) DO NOTHING;
  IF NOT FOUND THEN RETURN true; END IF;
  v_delivery_status := CASE p_event_type
    WHEN 'failed' THEN 'provider_rejected'
    ELSE p_event_type
  END;
  UPDATE public.marketing_delivery_attempts
  SET state = CASE WHEN p_event_type = 'failed' THEN 'provider_rejected' ELSE 'provider_accepted' END,
      completed_at = COALESCE(completed_at, p_occurred_at),
      provider_message_id = COALESCE(provider_message_id, p_provider_message_id)
  WHERE id = v_attempt_id AND state = 'provider_accepted';
  UPDATE public.marketing_deliveries SET status = v_delivery_status, updated_at = now()
  WHERE id = v_delivery_id AND status = 'provider_accepted';
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_marketing_sequence(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_marketing_delivery(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_marketing_delivery(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_marketing_delivery_attempt(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.retry_rejected_marketing_delivery(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_marketing_delivery_webhook(text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_unsent_marketing_stages() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_marketing_sequence(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_marketing_delivery(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_marketing_delivery(uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.begin_marketing_delivery_attempt(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_marketing_delivery_attempt(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.retry_rejected_marketing_delivery(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_marketing_delivery_webhook(text, text, text, timestamptz) TO service_role;

COMMIT;
