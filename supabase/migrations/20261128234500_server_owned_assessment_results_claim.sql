-- Forward-only claim for server-owned Gut Check result notifications.
-- Source artifact only: do not apply to a hosted database without a separate grant.
-- This file does not replace or widen claim_assessment_webhook_outbox.
-- That legacy function remains limited to target n8n_email_capture.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

DO $preflight$
DECLARE
  v_status text;
BEGIN
  IF to_regclass('public.webhook_outbox') IS NULL
     OR to_regclass('public.assessment_submissions') IS NULL
     OR to_regclass('public.fd_email_dispatch_control') IS NULL
     OR to_regclass('public.people') IS NULL
     OR to_regclass('public.email_preferences') IS NULL THEN
    RAISE EXCEPTION 'Server-owned assessment claim requires the accepted outbox and dispatch tables';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.assessment_submissions'::regclass
      AND attname = 'email' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'assessment_submissions.email is required for ownership checks';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_status
  FROM pg_constraint
  WHERE conrelid = 'public.webhook_outbox'::regclass
    AND conname = 'check_webhook_outbox_status';
  IF v_status IS NULL
     OR v_status NOT LIKE '%sending%'
     OR v_status NOT LIKE '%reconcile_required%' THEN
    RAISE EXCEPTION 'webhook_outbox status constraint does not allow the accepted lease states';
  END IF;
  IF to_regrole('anon') IS NULL OR to_regrole('authenticated') IS NULL OR to_regrole('service_role') IS NULL THEN
    RAISE EXCEPTION 'Server-owned assessment claim requires Supabase API roles';
  END IF;
END;
$preflight$;

ALTER TABLE public.fd_email_dispatch_control
  ADD COLUMN IF NOT EXISTS assessment_results_after timestamptz;

ALTER TABLE public.webhook_outbox
  ADD COLUMN IF NOT EXISTS provider_message_id text;

ALTER TABLE public.webhook_outbox
  DROP CONSTRAINT IF EXISTS webhook_outbox_provider_message_id_length;
ALTER TABLE public.webhook_outbox
  ADD CONSTRAINT webhook_outbox_provider_message_id_length
  CHECK (provider_message_id IS NULL OR length(provider_message_id) BETWEEN 1 AND 255);

CREATE INDEX IF NOT EXISTS webhook_outbox_server_owned_assessment_pending_idx
  ON public.webhook_outbox (created_at, id)
  WHERE target = 'resend_assessment_results' AND status = 'pending';

CREATE OR REPLACE FUNCTION public.server_owned_assessment_recipient_suppressed(p_email text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF p_email IS NULL OR length(btrim(p_email)) = 0 OR length(p_email) > 320 THEN
    RAISE EXCEPTION 'Invalid assessment recipient';
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM public.people p
    WHERE lower(p.email) = lower(btrim(p_email))
      AND (
        COALESCE(p.metadata, '{}'::jsonb) ? 'emailSuppression'
        OR EXISTS (
          SELECT 1 FROM public.email_preferences ep
          WHERE ep.person_id = p.id AND ep.unsubscribe_all_at IS NOT NULL
        )
      )
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_server_owned_assessment_results(
  p_owner uuid, p_limit integer DEFAULT 1, p_lease_seconds integer DEFAULT 30
)
RETURNS SETOF public.webhook_outbox
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_mode text;
  v_after timestamptz;
  v_target text := 'resend_assessment_results';
  v_webhook text := 'https://outbound.invalid/assessment-results-ready';
BEGIN
  IF p_owner IS NULL OR p_limit NOT BETWEEN 1 AND 10 OR p_lease_seconds NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Invalid assessment results claim';
  END IF;
  SELECT mode, assessment_results_after INTO v_mode, v_after
  FROM public.fd_email_dispatch_control
  WHERE singleton IS TRUE;
  IF NOT FOUND OR v_mode IS DISTINCT FROM 'live' OR v_after IS NULL THEN
    RETURN;
  END IF;

  WITH uncertain AS (
    SELECT o.id FROM public.webhook_outbox o
    WHERE o.target = v_target AND o.webhook_url = v_webhook AND o.status = 'sending'
      AND o.claim_expires_at <= now() AND o.outbound_started_at IS NOT NULL
    ORDER BY o.created_at, o.id
    FOR UPDATE SKIP LOCKED
    LIMIT p_limit
  )
  UPDATE public.webhook_outbox o
  SET status = 'reconcile_required', transport_outcome = 'reconcile_required',
      last_error_code = 'worker_lost_after_outbound_start',
      claim_owner = NULL, claim_expires_at = NULL
  FROM uncertain u WHERE o.id = u.id;

  WITH mismatched AS (
    SELECT o.id
    FROM public.webhook_outbox o
    JOIN public.assessment_submissions s ON s.id = o.submission_id
    WHERE o.target = v_target AND o.webhook_url = v_webhook
      AND o.created_at >= v_after AND o.status = 'pending'
      AND o.transport_outcome = 'not_attempted'
      AND (s.email IS NULL OR lower(s.email) IS DISTINCT FROM lower(o.payload->>'email'))
    ORDER BY o.created_at, o.id
    FOR UPDATE OF o SKIP LOCKED
    LIMIT p_limit
  )
  UPDATE public.webhook_outbox o
  SET status = 'failed', last_error_code = 'submission_owner_mismatch',
      claim_owner = NULL, claim_expires_at = NULL
  FROM mismatched m WHERE o.id = m.id;

  RETURN QUERY
  WITH candidates AS (
    SELECT o.id
    FROM public.webhook_outbox o
    JOIN public.assessment_submissions s ON s.id = o.submission_id
    WHERE o.target = v_target AND o.webhook_url = v_webhook
      AND o.created_at >= v_after AND o.transport_outcome = 'not_attempted'
      AND s.email IS NOT NULL AND lower(s.email) = lower(o.payload->>'email')
      AND (o.status = 'pending' OR (o.status = 'sending'
        AND o.claim_expires_at <= now() AND o.outbound_started_at IS NULL))
    ORDER BY o.created_at, o.id
    FOR UPDATE OF o SKIP LOCKED
    LIMIT p_limit
  )
  UPDATE public.webhook_outbox o
  SET status = 'sending', attempts = o.attempts + 1, claimed_at = now(),
      claim_owner = p_owner, claim_expires_at = now() + make_interval(secs => p_lease_seconds),
      outbound_started_at = NULL, last_attempt_at = now()
  FROM candidates c
  WHERE o.id = c.id
  RETURNING o.*;
END;
$function$;

CREATE OR REPLACE FUNCTION public.start_server_owned_assessment_dispatch(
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
  WHERE id = p_outbox_id AND target = 'resend_assessment_results'
    AND webhook_url = 'https://outbound.invalid/assessment-results-ready'
    AND status = 'sending' AND claim_owner = p_owner AND claim_expires_at > now()
    AND outbound_started_at IS NULL AND transport_outcome = 'not_attempted';
  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.finish_server_owned_assessment_dispatch(
  p_outbox_id uuid, p_owner uuid, p_outcome text,
  p_error_code text DEFAULT NULL, p_provider_message_id text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF p_outcome NOT IN ('provider_accepted', 'suppressed', 'reconcile_required', 'preflight_rejected') THEN
    RAISE EXCEPTION 'Invalid assessment results outcome';
  END IF;
  IF p_outcome = 'provider_accepted' AND (p_provider_message_id IS NULL OR length(p_provider_message_id) NOT BETWEEN 1 AND 255) THEN
    RAISE EXCEPTION 'Provider receipt is required';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.webhook_outbox
    WHERE id = p_outbox_id AND target = 'resend_assessment_results' AND status = 'sent'
      AND provider_message_id = p_provider_message_id
  ) THEN
    RETURN p_outcome = 'provider_accepted';
  END IF;
  UPDATE public.webhook_outbox
  SET status = CASE p_outcome
        WHEN 'provider_accepted' THEN 'sent'
        WHEN 'reconcile_required' THEN 'reconcile_required'
        ELSE 'failed' END,
      transport_outcome = CASE p_outcome
        WHEN 'provider_accepted' THEN 'transport_accepted'
        WHEN 'reconcile_required' THEN 'reconcile_required'
        ELSE transport_outcome END,
      transport_accepted_at = CASE WHEN p_outcome = 'provider_accepted' THEN now() ELSE transport_accepted_at END,
      provider_message_id = CASE WHEN p_outcome = 'provider_accepted' THEN p_provider_message_id ELSE provider_message_id END,
      sent_at = CASE WHEN p_outcome = 'provider_accepted' THEN now() ELSE sent_at END,
      last_error_code = left(p_error_code, 64),
      claim_owner = NULL, claim_expires_at = NULL
  WHERE id = p_outbox_id AND target = 'resend_assessment_results'
    AND webhook_url = 'https://outbound.invalid/assessment-results-ready'
    AND status = 'sending' AND claim_owner = p_owner AND claim_expires_at > now()
    AND ((p_outcome IN ('suppressed', 'preflight_rejected') AND outbound_started_at IS NULL AND transport_outcome = 'not_attempted')
      OR (p_outcome IN ('provider_accepted', 'reconcile_required') AND outbound_started_at IS NOT NULL));
  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.server_owned_assessment_recipient_suppressed(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_server_owned_assessment_results(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.start_server_owned_assessment_dispatch(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_server_owned_assessment_dispatch(uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.server_owned_assessment_recipient_suppressed(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_server_owned_assessment_results(uuid, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.start_server_owned_assessment_dispatch(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_server_owned_assessment_dispatch(uuid, uuid, text, text, text) TO service_role;

COMMIT;
