-- Forward-only correction. Do not apply to a hosted database without a separate grant.
-- service_role has SELECT, not UPDATE, on fd_email_dispatch_control.
-- This lock function is the only new privilege: it locks the singleton row
-- and returns its flags. It does not update them.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

CREATE OR REPLACE FUNCTION public.lock_fd_email_dispatch_control()
RETURNS TABLE (mode text, assessment_results_after timestamptz, assessment_results_paused boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RETURN QUERY
  SELECT c.mode, c.assessment_results_after, c.assessment_results_paused
  FROM public.fd_email_dispatch_control c
  WHERE c.singleton IS TRUE
  FOR UPDATE;
END;
$function$;

REVOKE ALL ON FUNCTION public.lock_fd_email_dispatch_control() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lock_fd_email_dispatch_control() TO service_role;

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
  v_paused boolean;
  v_control boolean;
  v_target text := 'resend_assessment_results';
  v_webhook text := 'https://outbound.invalid/assessment-results-ready';
BEGIN
  IF p_owner IS NULL OR p_limit IS NULL OR p_lease_seconds IS NULL
     OR p_limit NOT BETWEEN 1 AND 10 OR p_lease_seconds NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Invalid assessment results claim';
  END IF;

  SELECT c.mode, c.assessment_results_after, c.assessment_results_paused
  INTO v_mode, v_after, v_paused
  FROM public.lock_fd_email_dispatch_control() c;
  v_control := FOUND;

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

  IF NOT v_control OR v_mode IS DISTINCT FROM 'live' OR v_after IS NULL OR v_paused IS DISTINCT FROM false THEN
    UPDATE public.webhook_outbox
    SET status = 'pending', claim_owner = NULL, claim_expires_at = NULL
    WHERE target = v_target AND webhook_url = v_webhook AND status = 'sending'
      AND outbound_started_at IS NULL AND provider_message_id IS NULL;
    RETURN;
  END IF;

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
DECLARE
  v_mode text;
  v_after timestamptz;
  v_paused boolean;
  v_email text;
  v_created timestamptz;
  v_payload_email text;
  v_suppressed boolean;
BEGIN
  IF p_outbox_id IS NULL OR p_owner IS NULL THEN
    RAISE EXCEPTION 'Invalid assessment results start';
  END IF;
  SELECT c.mode, c.assessment_results_after, c.assessment_results_paused
  INTO v_mode, v_after, v_paused
  FROM public.lock_fd_email_dispatch_control() c;

  SELECT o.created_at, s.email, o.payload->>'email'
  INTO v_created, v_email, v_payload_email
  FROM public.webhook_outbox o
  JOIN public.assessment_submissions s ON s.id = o.submission_id
  WHERE o.id = p_outbox_id AND o.target = 'resend_assessment_results'
    AND o.webhook_url = 'https://outbound.invalid/assessment-results-ready'
    AND o.status = 'sending' AND o.claim_owner = p_owner AND o.claim_expires_at > now()
    AND o.outbound_started_at IS NULL AND o.transport_outcome = 'not_attempted'
    AND o.provider_message_id IS NULL
  FOR UPDATE OF o;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_paused IS DISTINCT FROM false OR v_mode IS DISTINCT FROM 'live' OR v_after IS NULL OR v_created < v_after THEN
    UPDATE public.webhook_outbox
    SET status = 'pending', claim_owner = NULL, claim_expires_at = NULL
    WHERE id = p_outbox_id AND outbound_started_at IS NULL AND provider_message_id IS NULL;
    RETURN false;
  END IF;

  IF v_email IS NULL OR lower(v_email) IS DISTINCT FROM lower(v_payload_email) THEN
    UPDATE public.webhook_outbox
    SET status = 'failed', last_error_code = 'submission_owner_mismatch',
        claim_owner = NULL, claim_expires_at = NULL
    WHERE id = p_outbox_id AND outbound_started_at IS NULL AND provider_message_id IS NULL;
    RETURN false;
  END IF;

  v_suppressed := public.server_owned_assessment_recipient_suppressed(v_payload_email);
  IF v_suppressed THEN
    UPDATE public.webhook_outbox
    SET status = 'failed', last_error_code = 'suppressed_no_send',
        claim_owner = NULL, claim_expires_at = NULL
    WHERE id = p_outbox_id AND outbound_started_at IS NULL AND provider_message_id IS NULL;
    RETURN false;
  END IF;

  UPDATE public.webhook_outbox
  SET outbound_started_at = now(), transport_outcome = 'outbound_started'
  WHERE id = p_outbox_id AND target = 'resend_assessment_results'
    AND webhook_url = 'https://outbound.invalid/assessment-results-ready'
    AND status = 'sending' AND claim_owner = p_owner AND claim_expires_at > now()
    AND outbound_started_at IS NULL AND transport_outcome = 'not_attempted'
    AND provider_message_id IS NULL AND created_at >= v_after;
  RETURN FOUND;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_exact_server_owned_assessment_result(
  p_owner uuid, p_submission_id uuid, p_recipient text, p_lease_seconds integer DEFAULT 30
)
RETURNS SETOF public.webhook_outbox
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_mode text;
  v_after timestamptz;
  v_paused boolean;
BEGIN
  IF p_owner IS NULL OR p_submission_id IS NULL OR p_recipient IS NULL
     OR length(btrim(p_recipient)) NOT BETWEEN 1 AND 320
     OR p_lease_seconds IS NULL OR p_lease_seconds NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'Invalid exact assessment claim';
  END IF;
  SELECT c.mode, c.assessment_results_after, c.assessment_results_paused
  INTO v_mode, v_after, v_paused
  FROM public.lock_fd_email_dispatch_control() c;
  IF NOT FOUND OR v_paused IS DISTINCT FROM false OR v_mode IS DISTINCT FROM 'live' OR v_after IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH candidate AS (
    SELECT o.id
    FROM public.webhook_outbox o
    JOIN public.assessment_submissions s ON s.id = o.submission_id
    WHERE o.submission_id = p_submission_id
      AND o.target = 'resend_assessment_results'
      AND o.webhook_url = 'https://outbound.invalid/assessment-results-ready'
      AND o.created_at >= v_after AND o.transport_outcome = 'not_attempted'
      AND o.status = 'pending'
      AND s.email IS NOT NULL AND lower(s.email) = lower(btrim(p_recipient))
      AND lower(o.payload->>'email') = lower(btrim(p_recipient))
    FOR UPDATE OF o SKIP LOCKED
    LIMIT 1
  )
  UPDATE public.webhook_outbox o
  SET status = 'sending', attempts = o.attempts + 1, claimed_at = now(),
      claim_owner = p_owner, claim_expires_at = now() + make_interval(secs => p_lease_seconds),
      outbound_started_at = NULL, last_attempt_at = now()
  FROM candidate c
  WHERE o.id = c.id
  RETURNING o.*;
END;
$function$;

COMMIT;
