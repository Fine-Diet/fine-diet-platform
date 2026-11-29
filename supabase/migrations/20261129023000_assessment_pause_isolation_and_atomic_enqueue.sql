-- Forward-only correction. Do not apply to a hosted database without a separate grant.
-- Assessment rollback uses assessment_results_paused and does not change
-- fd_email_dispatch_control.mode, so DOI and welcome keep their own gate.
-- Pause and outbound start both lock the control row first.
-- Provider receipts are not cleared.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '2min';

ALTER TABLE public.fd_email_dispatch_control
  ADD COLUMN IF NOT EXISTS assessment_results_paused boolean NOT NULL DEFAULT false;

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

  SELECT mode, assessment_results_after, assessment_results_paused
  INTO v_mode, v_after, v_paused
  FROM public.fd_email_dispatch_control
  WHERE singleton IS TRUE
  FOR UPDATE;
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
  SELECT mode, assessment_results_after, assessment_results_paused
  INTO v_mode, v_after, v_paused
  FROM public.fd_email_dispatch_control
  WHERE singleton IS TRUE
  FOR UPDATE;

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

CREATE OR REPLACE FUNCTION public.pause_server_owned_assessment_results(p_clear_boundary boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  PERFORM 1
  FROM public.fd_email_dispatch_control
  WHERE singleton IS TRUE
  FOR UPDATE;
  UPDATE public.fd_email_dispatch_control
  SET assessment_results_paused = true,
      assessment_results_after = CASE WHEN p_clear_boundary THEN NULL ELSE assessment_results_after END
  WHERE singleton IS TRUE;
  UPDATE public.webhook_outbox
  SET status = 'pending', claim_owner = NULL, claim_expires_at = NULL
  WHERE target = 'resend_assessment_results'
    AND webhook_url = 'https://outbound.invalid/assessment-results-ready'
    AND status = 'sending' AND outbound_started_at IS NULL AND provider_message_id IS NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.enqueue_server_owned_assessment_results(
  p_submission_id uuid, p_session_id text, p_assessment_type text,
  p_assessment_version integer, p_email text, p_payload jsonb
)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_email text;
  v_session text;
  v_type text;
  v_version integer;
  v_queued_email text;
BEGIN
  IF p_submission_id IS NULL OR p_session_id IS NULL OR p_assessment_type IS NULL
     OR p_assessment_version IS NULL OR p_email IS NULL
     OR length(btrim(p_email)) NOT BETWEEN 1 AND 320 OR p_payload IS NULL
     OR lower(btrim(p_payload->>'email')) IS DISTINCT FROM lower(btrim(p_email))
     OR p_payload->>'kind' IS DISTINCT FROM 'assessment_results_ready' THEN
    RAISE EXCEPTION 'Invalid assessment enqueue';
  END IF;

  SELECT email, session_id, assessment_type, assessment_version
  INTO v_email, v_session, v_type, v_version
  FROM public.assessment_submissions
  WHERE id = p_submission_id
  FOR UPDATE;
  IF NOT FOUND OR v_session IS DISTINCT FROM p_session_id
     OR v_type IS DISTINCT FROM p_assessment_type
     OR v_version IS DISTINCT FROM p_assessment_version THEN
    RETURN 'not_found';
  END IF;

  SELECT o.payload->>'email' INTO v_queued_email
  FROM public.webhook_outbox o
  WHERE o.submission_id = p_submission_id AND o.target = 'resend_assessment_results'
  FOR UPDATE;
  IF FOUND THEN
    IF v_queued_email IS NULL OR lower(btrim(v_queued_email)) IS DISTINCT FROM lower(btrim(p_email)) THEN
      RETURN 'conflict';
    END IF;
    RETURN 'duplicate';
  END IF;

  IF v_email IS NOT NULL AND lower(btrim(v_email)) IS DISTINCT FROM lower(btrim(p_email)) THEN
    RETURN 'conflict';
  END IF;

  UPDATE public.assessment_submissions
  SET email = lower(btrim(p_email))
  WHERE id = p_submission_id;

  INSERT INTO public.webhook_outbox (
    id, submission_id, target, webhook_url, payload, status, attempts, last_attempt_at
  ) VALUES (
    gen_random_uuid(), p_submission_id, 'resend_assessment_results',
    'https://outbound.invalid/assessment-results-ready',
    jsonb_set(p_payload, '{email}', to_jsonb(lower(btrim(p_email)))),
    'pending', 0, now()
  );
  RETURN 'queued';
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
  SELECT mode, assessment_results_after, assessment_results_paused
  INTO v_mode, v_after, v_paused
  FROM public.fd_email_dispatch_control
  WHERE singleton IS TRUE
  FOR UPDATE;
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

REVOKE ALL ON FUNCTION public.enqueue_server_owned_assessment_results(uuid, text, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_exact_server_owned_assessment_result(uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pause_server_owned_assessment_results(boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.enqueue_server_owned_assessment_results(uuid, text, text, integer, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_exact_server_owned_assessment_result(uuid, uuid, text, integer) TO service_role;

COMMIT;
