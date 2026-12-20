# Campaign Builder V1 — isolated staging plan

**Status:** proposal only. Do not apply schema, Vercel environment, or secret changes until a distinct Strategy execution gate.

**Branch:** `cursor/campaign-builder-v1`  
**Base:** `c9f6de7d89a8f48b4519f5bf309091f1fbb91081`  
**Staging CMS target:** Fine Diet Staging Supabase `kifelefcrypszqmelokc`  
**Do not use:** production CMS `tssvlflebugqhtogqdfs`, production Resend credentials, or the shared `fine-diet-platform` Preview environment.

## Why a branch override alone is not enough

`fine-diet-platform` Preview currently shares production `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY`. Existing Preview homepages resolve CMS assets from `tssvlflebugqhtogqdfs.supabase.co`.

Independent review also found that staging project `kifelefcrypszqmelokc` lacks `public.site_content` and `public.content_audit_log`. Pointing Preview at staging without those tables cannot host Campaign Builder drafts.

## Proposed CMS schema (NO-APPLY)

Use the vetted production shape already documented in:

- `scripts/sql/createSiteContentTable.sql`
- `scripts/createResultsPackCMS.sql` (`content_audit_log` only)

Staging adjustments required before apply:

1. Create `public.site_content` with unique `(key, status)`, `updated_at`, and hardened RLS:
   - `anon_read_published`: `SELECT` where `status = 'published'`
   - `service_role_manage_site_content`: `ALL` to `service_role`
   - no `authenticated_full_access_site_content`
2. Create `public.content_audit_log` with nullable `entity_id`, because the campaign adapter writes `entity_id: null` and stores the CMS key in `metadata.key`.
3. Enable RLS on `content_audit_log`. Campaign writes go through `supabaseAdmin` (service role). Do not grant anon/authenticated insert.
4. Do not copy production `site_content` rows, auth users, or audit history.

Proposed `content_audit_log` DDL for staging:

```sql
-- NO-APPLY until a distinct staging schema gate.
CREATE TABLE IF NOT EXISTS public.content_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_content_audit_log_entity
  ON public.content_audit_log(entity_type, entity_id, created_at DESC);

ALTER TABLE public.content_audit_log ENABLE ROW LEVEL SECURITY;
```

Optional later hardening, not required for this builder gate: a Postgres RPC that inserts landing + composition + emails + audit rows in one transaction. The current adapter uses insert/conditional-update plus compensating delete/restore.

## Authentication parity

Campaign admin pages and APIs already require editor or admin through `requireCampaignEditorFromSSR` and `requireRoleFromApi`. Staging needs:

- the same `profiles.role` values (`editor`, `admin`)
- a synthetic editor and a synthetic admin, not production users
- login against the staging Supabase project only

Public published reads are irrelevant while publish remains 403.

## Synthetic test data

Create only non-sensitive drafts after schema apply:

| Key | Purpose |
| --- | --- |
| `campaign:landing:qa-campaign-alpha` | metadata fixture |
| `composition:campaign:qa-campaign-alpha` | empty or one hero module |
| `campaign:emails:qa-campaign-alpha` | nine disabled emails from `createEmptyEmailSequence` |

Do not clone production Eating Typology drafts (`discover-your-nutrition-type`) into staging.

## Branch-specific Vercel Preview configuration (NO-APPLY)

Target: existing `fine-diet-platform` project, **Preview only**, git branch `cursor/campaign-builder-v1`.

Required branch overrides, using staging-only values supplied by an operator:

- `NEXT_PUBLIC_SUPABASE_URL`
- `SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `NEXT_PUBLIC_SITE_URL` = the branch Preview origin

Follow the existing Food Log QA branch-override pattern. Do not copy production secrets into Preview.

Also disable or omit for this branch Preview:

- `RESEND_API_KEY`
- Stripe live/secret keys
- any n8n or webhook send credentials

`vercel.json` currently enables Git deployments for this branch. Until the branch overrides exist, do not treat an auto-created Preview as safe.

## Outbound email and send neutralization

Campaign Builder itself has no send route. Evidence:

- `pages/admin/campaign-landings/[landingSlug]/emails.tsx` renders a disabled **Send disabled** control and never posts to a send API.
- `pages/api/admin/campaign-landings/[landingSlug]/emails.ts` forces `activation: 'disabled'`, `deliveryStatus: 'not-configured'`, `senderVerified: false`.
- `pages/api/admin/campaign-landings/[landingSlug]/publish.ts` always returns 403.
- There is no `pages/api/admin/campaign-landings/[landingSlug]/send` handler.

That is not sufficient for a hosted Preview. Other app surfaces can send if credentials exist:

- `lib/communications/communicationService.ts` requires `RESEND_API_KEY`
- `lib/assessmentResultsDispatch.ts` requires `RESEND_API_KEY`
- `lib/plans/groceryHaul/haulInviteEmail.ts` uses `RESEND_API_KEY`
- `pages/api/admin/campaigns/[id]/proof.ts` posts to Resend when the key is present
- Vercel cron `/api/communications/process-email-outbox` can dispatch queued mail

Staging Preview validation must prove:

1. Branch Preview has no usable `RESEND_API_KEY`.
2. A send attempt fails closed with “not configured”, and no Resend HTTP call is made.
3. Cron processing is either disabled for Preview or also fails closed without a key.
4. Campaign email save still stores `activation: 'disabled'`.

## Migration plan (after a distinct gate)

1. Read-only confirm staging still lacks `site_content` and `content_audit_log`.
2. Apply the NO-APPLY SQL to staging only.
3. Verify RLS with catalog queries from `scripts/sql/createSiteContentTable.sql`.
4. Insert synthetic editor/admin and the three QA draft keys.
5. Add branch-specific Preview env overrides with staging credentials only.
6. Confirm Preview homepage/CMS host is `kifelefcrypszqmelokc.supabase.co`, not `tssvlflebugqhtogqdfs.supabase.co`.
7. Run authenticated read-only QA, then isolated write QA: create → edit → save → reload → clone, plus conflict and rollback cases.
8. Confirm publish 403, CTA hold, email send disabled, and no Resend traffic.

## Validation receipts to keep

- Staging catalog: tables present, RLS enabled/forced, policy names
- Preview env target list without decrypted secret values
- Preview HTML/CMS host
- Auth gate and `noindex,nofollow`
- Synthetic draft keys and hashes before/after write QA
- Publish 403, email activation disabled, Resend key absent

## Rollback

If staging schema apply fails or Preview isolation is wrong:

1. Remove the branch-specific Preview env overrides.
2. Disable Git deployments for `cursor/campaign-builder-v1` if a Preview was created against production credentials.
3. Drop only the synthetic QA draft keys created for this exercise.
4. Leave production CMS, production Vercel env, PR #258, and PR #257 untouched.
5. If the new staging tables contain only synthetic Campaign Builder data, they may be dropped; do not drop them if later staging work reused them.

## Remaining blockers before hosted QA

- Staging schema is not applied.
- Branch Preview credentials are not isolated.
- Production-backed `fine-diet-platform` Preview remains unsafe for Campaign Builder reads or writes.
- Second Brain MCP session identity is still broken in this Grok Build client; PR comments are the interim record.
