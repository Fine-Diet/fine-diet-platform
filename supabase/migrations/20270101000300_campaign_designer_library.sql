CREATE TABLE IF NOT EXISTS public.campaign_email_design_versions (
  scope text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  design jsonb NOT NULL CHECK (jsonb_typeof(design)='object' AND design->>'version'='2'),
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(scope,revision)
);
CREATE TABLE public.campaign_email_library_versions (
  item text NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  kind text NOT NULL CHECK(kind IN ('header','footer','module','template','defaults')),
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
  payload jsonb NOT NULL CHECK(jsonb_typeof(payload)='object'),
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(item,revision)
);
ALTER TABLE public.campaign_email_design_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaign_email_library_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campaign_email_design_versions, public.campaign_email_library_versions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.campaign_email_design_versions, public.campaign_email_library_versions TO service_role;
CREATE VIEW public.campaign_email_library_latest WITH (security_invoker=true) AS
 SELECT DISTINCT ON (item) item,revision,name,kind,payload,created_at
 FROM public.campaign_email_library_versions ORDER BY item,revision DESC;
REVOKE ALL ON public.campaign_email_library_latest FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.campaign_email_library_latest TO service_role;
