BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE public.fd_email_dispatch_control (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  mode text NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'canary', 'live')),
  canary_started_at timestamptz,
  canary_expires_at timestamptz,
  CHECK (
    (mode IN ('off', 'live') AND canary_started_at IS NULL AND canary_expires_at IS NULL)
    OR (
      mode = 'canary' AND canary_started_at IS NOT NULL AND canary_expires_at IS NOT NULL
      AND canary_expires_at > canary_started_at
      AND canary_expires_at <= canary_started_at + interval '2 hours'
    )
  )
);
ALTER TABLE public.fd_email_dispatch_control ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fd_email_dispatch_control FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.fd_email_dispatch_control TO service_role;
CREATE POLICY fd_email_dispatch_control_read ON public.fd_email_dispatch_control
  FOR SELECT TO service_role USING (true);
INSERT INTO public.fd_email_dispatch_control (singleton) VALUES (true);

COMMIT;
