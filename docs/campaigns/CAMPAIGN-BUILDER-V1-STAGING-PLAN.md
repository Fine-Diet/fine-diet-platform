# Campaign Builder V1 — isolated staging plan

**Status:** proposal only. Do not apply schema, Vercel environment, or secret changes until a distinct Strategy execution gate.

**Branch:** `cursor/campaign-builder-v1`  
**Staging CMS target:** Fine Diet Staging Supabase `kifelefcrypszqmelokc`  
**Do not use:** production CMS `tssvlflebugqhtogqdfs`, production Resend credentials, or the shared `fine-diet-platform` Preview environment.

## Why a branch override alone is not enough

`fine-diet-platform` Preview currently shares production `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY`. Existing Preview homepages resolve CMS assets from `tssvlflebugqhtogqdfs.supabase.co`.

Independent review also found that staging project `kifelefcrypszqmelokc` lacks `public.site_content` and `public.content_audit_log`. Pointing Preview at staging without those tables cannot host Campaign Builder drafts.

`RESEND_API_KEY` currently targets generic Preview. Omitting a branch override does **not** prove the inherited Preview key disappears. Isolation must use an explicit branch-scoped disable or a dedicated Preview environment, then verify without decrypting secrets.

## Production schema and permissions to preserve

Campaign Builder must run against the production CMS/audit contract. Do not relax production nullability or RLS to fit this adapter.

| Object | Production contract |
| --- | --- |
| `site_content.id` | `UUID` primary key |
| `site_content` uniqueness | `(key, status)` |
| `site_content` RLS | enabled and forced; `anon_read_published`; `service_role_manage_site_content`; no `authenticated_full_access_site_content` |
| `content_audit_log.entity_id` | `UUID NOT NULL` |
| `content_audit_log` RLS | enabled; `audit_insert_editor_admin`; `audit_select_admin` |

Campaign writes go through `supabaseAdmin` (service role). Audit rows store the real `site_content.id` in `entity_id` and the CMS key in `metadata.key`.

## Proposed CMS schema (NO-APPLY)

Reviewed package:

- `docs/campaigns/sql/campaign-builder-v1-staging-cms-NO-APPLY.sql`
- `docs/campaigns/sql/campaign-builder-v1-staging-cms-rollback-NO-APPLY.sql`

Apply rules after a distinct gate:

1. Create `public.site_content` from the vetted production shape in `scripts/sql/createSiteContentTable.sql`.
2. Create `public.content_audit_log` with `entity_id UUID NOT NULL`. Do not make this column nullable.
3. Recreate only the production audit policies. Do not apply `scripts/createResultsPackCMS.sql` wholesale; that file also creates results-pack tables, enums, and unrelated policies.
4. Reuse staging `public.profiles`. Create `public.current_user_role()` only if it is absent; if it already exists, confirm the body matches production before attaching audit policies.
5. Do not copy production `site_content` rows, auth users, or audit history.

The current adapter uses compensating writes, not a single database transaction:

- updates are conditional on `key + status + updated_at`
- audit-failure restore is conditional on the just-written `updated_at`
- create/clone rollback deletes only rows and audit ids owned by that attempt
- competing creates that see an incomplete slug return an error and leave the other writer's rows in place

A later Postgres RPC can make landing + composition + emails + audit inserts one transaction. That RPC is optional follow-up work and is not required to review this staging package. It must not be installed on production from this gate.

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

## Isolated Preview environment (NO-APPLY)

Preferred isolation: a dedicated Vercel Preview project or environment whose variables are created from empty, with staging-only credentials and no production inheritance.

If the existing `fine-diet-platform` project must be used, generic Preview inheritance is unsafe. For git branch `cursor/campaign-builder-v1` only, an operator must set **explicit branch-scoped values** for every inherited production or send credential. Leaving a variable unset on the branch does not remove the generic Preview value.

Required branch-scoped overrides, using staging-only values supplied by an operator:

- `NEXT_PUBLIC_SUPABASE_URL` → staging host `kifelefcrypszqmelokc.supabase.co`
- `SUPABASE_URL` → same staging host
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` → staging anon key
- `SUPABASE_SERVICE_ROLE_KEY` → staging service role
- `NEXT_PUBLIC_SITE_URL` → the branch Preview origin

Required branch-scoped neutralization of inherited outbound credentials:

- `RESEND_API_KEY` → explicit empty/disabled branch value, not the generic Preview key
- Stripe live/secret/webhook keys → explicit empty/disabled or staging-test values
- n8n, assessment-result, haul-invite, and other webhook send credentials → explicit empty/disabled branch values

Do not copy production secrets into Preview. Do not decrypt or print secret values during verification. Verify by listing variable **names, targets, and git-branch scope** only.

Until those branch-scoped entries exist and are verified, keep Git deployments disabled for `cursor/campaign-builder-v1`. `vercel.json` currently allows Git deployments for this branch. An auto-created Preview against inherited production credentials is unsafe.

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

1. Branch Preview has an explicit disabled `RESEND_API_KEY`, and the generic Preview key is not effective for this branch.
2. A send attempt fails closed with “not configured”, and no Resend HTTP call is made.
3. Cron processing is either disabled for Preview or also fails closed without a usable key.
4. Campaign email save still stores `activation: 'disabled'`.
5. Preview CMS host is `kifelefcrypszqmelokc.supabase.co`, not `tssvlflebugqhtogqdfs.supabase.co`.

## Persistence semantics for staging QA

Treat the current adapter as fail-closed with compensating rollback, not as a single ACID transaction.

| Case | Expected behavior |
| --- | --- |
| Concurrent saves of the same draft | One atomic version check wins; the other receives 409 |
| Audit insert fails and the row is unchanged | Conditional restore of the previous draft; no leftover success audit |
| Audit insert fails after another editor saved | Restore is skipped; the later editor's row remains |
| Create/clone insert fails mid-bundle | Only rows owned by that attempt are deleted |
| Create/clone audit fails after some audits | Owned rows and owned audit ids are deleted |
| Competing create/clone of the same slug | One complete bundle remains; the loser does not delete the winner's rows |
| Incomplete leftover slug | Create/clone refuse and leave the leftover rows for manual review |
| Publish | Always 403 |
| Email activation | Forced `disabled`; no send route |

Crash leftovers after a failed compensating rollback need operator review. They are not auto-deleted, because deleting by slug alone can remove another writer's in-progress rows.

## Migration plan (after a distinct gate)

1. Read-only confirm staging still lacks `site_content` and `content_audit_log`.
2. Apply the NO-APPLY SQL to staging only.
3. Verify RLS, `entity_id` nullability, and policy names with the catalog queries in the SQL package.
4. Insert synthetic editor/admin and the three QA draft keys.
5. Create the isolated Preview environment or explicit branch-scoped overrides, including disabled inherited Resend/production keys.
6. Confirm Preview homepage/CMS host is `kifelefcrypszqmelokc.supabase.co`.
7. Run authenticated read-only QA, then isolated write QA: create → edit → save → reload → clone, plus conflict, concurrent create/clone, audit-failure, and incomplete-leftover cases.
8. Confirm publish 403, CTA hold, email send disabled, and no Resend traffic.
9. Add a real staging integration check that `content_audit_log.entity_id` rejects null and accepts the written `site_content.id`.

## Validation receipts to keep

- Staging catalog: tables present, `entity_id UUID NOT NULL`, RLS enabled, policy names
- Preview env target list without decrypted secret values, including branch scope for `RESEND_API_KEY` and Supabase keys
- Preview HTML/CMS host
- Auth gate and `noindex,nofollow`
- Synthetic draft keys and hashes before/after write QA
- Audit rows whose `entity_id` matches `site_content.id`
- Publish 403, email activation disabled, Resend key disabled for the branch

## Rollback

If staging schema apply fails or Preview isolation is wrong:

1. Remove the branch-specific Preview env overrides.
2. Disable Git deployments for `cursor/campaign-builder-v1` if a Preview was created against production credentials.
3. Run the NO-APPLY rollback SQL for synthetic QA keys only.
4. Leave production CMS, production Vercel env, PR #258, and PR #257 untouched.
5. Drop the new staging tables only if they contain Campaign Builder synthetic data and no later staging work reused them.

## Remaining blockers before hosted QA

- Staging schema is not applied.
- Isolated Preview credentials are not configured; inherited generic Preview Resend/production keys are still the live risk.
- Production-backed `fine-diet-platform` Preview remains unsafe for Campaign Builder reads or writes.
- Adapter persistence is compensating, not a single database transaction. Staging QA must include concurrent and audit-failure cases.
- Second Brain MCP session identity is still broken in this Grok Build client; PR comments are the interim record.
