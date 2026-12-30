-- Dedicated campaign staging project only. The legacy campaign table is absent here.
CREATE TABLE public.email_campaigns (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                  TEXT NOT NULL UNIQUE,
  name                  TEXT NOT NULL,
  campaign_type         TEXT NOT NULL DEFAULT 'editorial'
                          CHECK (campaign_type IN ('editorial', 'nurture', 'announcement', 'promotional', 'product_update')),
  status                TEXT NOT NULL DEFAULT 'draft'
                          CHECK (status IN ('draft', 'in_review', 'approved', 'scheduled', 'sent', 'archived')),
  template_key          TEXT NOT NULL DEFAULT 'fine_print_weekly',
  template_id           TEXT,
  subject               TEXT NOT NULL DEFAULT '',
  preview_text          TEXT NOT NULL DEFAULT '',
  content_json          JSONB NOT NULL DEFAULT '{}',
  hero_image_url        TEXT,
  hero_image_asset_id   UUID,
  audience_key          TEXT NOT NULL DEFAULT 'fine_print_post_nurture',
  scheduled_for         TIMESTAMPTZ,
  created_by_person_id  UUID,
  approved_by_person_id UUID,
  sent_at               TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


ALTER TABLE public.email_campaigns ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.email_campaigns FROM PUBLIC, anon, authenticated;
GRANT SELECT,INSERT,UPDATE ON public.email_campaigns TO service_role;

CREATE TABLE public.campaign_email_design_versions (
  scope text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  design jsonb NOT NULL CHECK (jsonb_typeof(design) = 'object' AND design->>'version' = '2'),
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(scope,revision)
);
ALTER TABLE public.campaign_email_design_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campaign_email_design_versions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT,INSERT ON public.campaign_email_design_versions TO service_role;

