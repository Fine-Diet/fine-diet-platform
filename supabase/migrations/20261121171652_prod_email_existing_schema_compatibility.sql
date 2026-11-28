-- Production-only candidate. Apply only after the six reviewed email migrations
-- have committed, and before activating the corresponding application release.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE public.communication_events, public.email_events, public.webhook_outbox
  IN ACCESS EXCLUSIVE MODE;

DO $preflight$
BEGIN
  -- Production's legacy CHECK would still reject a valid email claim if left
  -- beside the replacement CHECK added by the reviewed outbox migration.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.webhook_outbox'::regclass
      AND conname = 'fd_outbox_status_chk' AND convalidated
      AND pg_get_constraintdef(oid) =
        'CHECK ((status = ANY (ARRAY[''pending''::text, ''sent''::text, ''failed''::text])))'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.webhook_outbox'::regclass
      AND conname = 'check_webhook_outbox_status' AND convalidated
      AND pg_get_constraintdef(oid) =
        'CHECK ((status = ANY (ARRAY[''pending''::text, ''sending''::text, ''sent''::text, ''failed''::text, ''reconcile_required''::text])))'
  ) THEN
    RAISE EXCEPTION 'Expected the verified legacy CHECK and the accepted replacement';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.email_events'::regclass
      AND conname = 'email_events_event_type_check' AND convalidated
      AND pg_get_constraintdef(oid) =
        'CHECK ((event_type = ANY (ARRAY[''delivered''::text, ''opened''::text, ''clicked''::text, ''bounced''::text, ''complained''::text, ''delivery_delayed''::text, ''failed''::text, ''suppressed''::text])))'
  ) OR to_regclass('public.email_events_sent_per_msg') IS NOT NULL THEN
    RAISE EXCEPTION 'Expected the verified email event CHECK and unused sent dedupe index name';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class
    WHERE oid = 'public.communication_events'::regclass AND relrowsecurity
  ) OR (SELECT count(*) FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'communication_events') <> 1
     OR NOT EXISTS (
       SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'communication_events'
         AND policyname = 'Service role can manage communication_events'
         AND roles = ARRAY['public']::name[] AND cmd = 'ALL'
         AND qual = 'true' AND with_check = 'true'
     ) THEN
    RAISE EXCEPTION 'Unexpected communication_events security preimage';
  END IF;

  -- Confirm/unsubscribe address global subscriptions with NULL program_slug.
  -- The legacy unique index allows duplicate keys when that value is NULL.
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'subscriptions'
      AND indexname = 'subscriptions_person_type_program_unique'
      AND indexdef = 'CREATE UNIQUE INDEX subscriptions_person_type_program_unique ON public.subscriptions USING btree (person_id, subscription_type, program_slug)'
  ) OR to_regclass('public.subscriptions_global_email_unique') IS NOT NULL THEN
    RAISE EXCEPTION 'Unexpected global email subscription uniqueness preimage';
  END IF;
END;
$preflight$;

ALTER TABLE public.webhook_outbox DROP CONSTRAINT fd_outbox_status_chk;

ALTER TABLE public.email_events DROP CONSTRAINT email_events_event_type_check;
ALTER TABLE public.email_events ADD CONSTRAINT email_events_event_type_check
  CHECK (event_type IN (
    'sent', 'delivered', 'opened', 'clicked', 'bounced', 'complained',
    'delivery_delayed', 'failed', 'suppressed'
  ));
CREATE UNIQUE INDEX email_events_sent_per_msg ON public.email_events (resend_message_id)
  WHERE event_type = 'sent';

CREATE UNIQUE INDEX subscriptions_global_email_unique ON public.subscriptions (person_id, subscription_type)
  WHERE program_slug IS NULL AND subscription_type IN ('email_marketing', 'product_updates');

ALTER POLICY "Service role can manage communication_events"
  ON public.communication_events TO service_role;
REVOKE ALL ON public.communication_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.communication_events TO service_role;

COMMIT;
