# Campaign Builder V1 — isolated staging plan

**Status:** proposal only. Do not apply schema, Vercel environment, or secret changes until a distinct Strategy execution gate.

**Branch:** `cursor/campaign-builder-v1`  
**Staging CMS target:** Fine Diet Staging Supabase `kifelefcrypszqmelokc`  
**Do not use:** production CMS `tssvlflebugqhtogqdfs`, production Resend credentials, or the shared `fine-diet-platform` Preview environment.

Companion documents:

- `docs/campaigns/CAMPAIGN-BUILDER-V1-STAGING-CHECKLIST.md`
- `docs/campaigns/CAMPAIGN-BUILDER-V1-PREVIEW-ISOLATION.md`
- `docs/campaigns/sql/campaign-builder-v1-staging-cms-NO-APPLY.sql`
- `docs/campaigns/sql/campaign-builder-v1-staging-cms-rollback-NO-APPLY.sql`

## Why a branch override alone is not enough

`fine-diet-platform` Preview currently shares production `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_URL`, and `SUPABASE_SERVICE_ROLE_KEY`. Existing Preview homepages resolve CMS assets from `tssvlflebugqhtogqdfs.supabase.co`.

Independent review also found that staging project `kifelefcrypszqmelokc` lacks `public.site_content` and `public.content_audit_log`. Pointing Preview at staging without those tables cannot host Campaign Builder drafts.

`RESEND_API_KEY` currently targets generic Preview. Omitting a branch override does not prove the inherited Preview key disappears. Listing variable names and targets is also insufficient. Isolation must prefer a dedicated environment, then prove effective runtime values without decrypting secrets.

## Production schema and permissions to preserve

Campaign Builder must run against the production CMS/audit contract. Production nullability and RLS stay unchanged.

| Object | Production contract |
| --- | --- |
| `site_content.id` | `UUID` primary key |
| `site_content` uniqueness | `(key, status)` |
| `site_content` RLS | enabled and forced; `anon_read_published`; `service_role_manage_site_content`; no `authenticated_full_access_site_content` |
| `content_audit_log.entity_id` | `UUID NOT NULL` |
| `content_audit_log` RLS | enabled; `audit_insert_editor_admin`; `audit_select_admin` |

Campaign writes go through `supabaseAdmin` (service role). Audit rows store the real `site_content.id` in `entity_id` and the CMS key in `metadata.key`.

The NO-APPLY apply SQL matches that contract:

- `site_content` columns, unique `(key, status)`, hardened RLS, and production grants
- `content_audit_log.entity_id UUID NOT NULL`
- production audit insert/select policies
- no results-pack tables from `scripts/createResultsPackCMS.sql`

## Proposed CMS schema (NO-APPLY)

Apply rules after a distinct gate:

1. Create `public.site_content` from the vetted production shape in `scripts/sql/createSiteContentTable.sql`.
2. Create `public.content_audit_log` with `entity_id UUID NOT NULL`.
3. Recreate only the production audit policies.
4. Reuse staging `public.profiles`. Confirm `public.current_user_role()` already exists and matches production. The apply SQL does not recreate that helper.
5. Do not copy production `site_content` rows, auth users, or audit history.

The current adapter uses compensating writes, not a single database transaction:

- updates are conditional on `key + status + updated_at`
- audit-failure restore is conditional on the just-written `updated_at`
- create/clone rollback deletes only rows and audit ids owned by that attempt
- competing creates that see an incomplete slug return an error and leave the other writer's rows in place

A later Postgres RPC can make landing + composition + emails + audit inserts one transaction. That RPC is optional follow-up work and is not required to review this staging package. It must not be installed on production from this gate. Staging QA is still required, and residual crash/rollback outcomes need the operator runbook in the checklist.

## Authentication parity

Campaign admin pages and APIs already require editor or admin through `requireCampaignEditorFromSSR` and `requireRoleFromApi`. Staging needs:

- the same `profiles.role` values (`editor`, `admin`)
- synthetic users `campaign-builder-qa-editor@staging.invalid` and `campaign-builder-qa-admin@staging.invalid`
- login against the staging Supabase project only

Public published reads are irrelevant while publish remains 403.

## Synthetic test data

Create only non-sensitive drafts after schema apply. Stamp landing `notes` with `cb-v1-staging-qa`.

| Slug | Purpose |
| --- | --- |
| `qa-campaign-alpha` | create, save, reload |
| `qa-campaign-beta` | clone target |
| `qa-campaign-gamma` | competing create |
| `qa-campaign-delta` | competing clone target |

Each slug owns exactly `campaign:landing:{slug}`, `composition:campaign:{slug}`, and `campaign:emails:{slug}`.

Do not clone production Eating Typology drafts (`discover-your-nutrition-type`) into staging.

## Isolated Preview environment (NO-APPLY)

Preferred isolation: a dedicated Vercel Preview project or environment whose variables are created from empty, with staging-only credentials and no production inheritance.

Shared-project branch overrides are an alternative only if the operator can prove the effective runtime values are staging-only and send credentials are inert. See `docs/campaigns/CAMPAIGN-BUILDER-V1-PREVIEW-ISOLATION.md`.

Until isolation is proven, keep Git deployments disabled for `cursor/campaign-builder-v1`. `vercel.json` currently allows Git deployments for this branch. An auto-created Preview against inherited production credentials is unsafe.

## Outbound email and send neutralization

Campaign Builder itself has no send route. Evidence:

- `pages/admin/campaign-landings/[landingSlug]/emails.tsx` renders a disabled **Send disabled** control and never posts to a send API.
- `pages/api/admin/campaign-landings/[landingSlug]/emails.ts` forces `activation: 'disabled'`, `deliveryStatus: 'not-configured'`, `senderVerified: false`.
- `pages/api/admin/campaign-landings/[landingSlug]/publish.ts` returns 403 unless `CAMPAIGN_PUBLISH_ENABLED=true`. Currently deployed environments omit that flag.
- There is no `pages/api/admin/campaign-landings/[landingSlug]/send` handler.

That is not sufficient for a hosted Preview. Other app surfaces can send if credentials exist:

- `lib/communications/communicationService.ts` requires `RESEND_API_KEY`
- `lib/assessmentResultsDispatch.ts` requires `RESEND_API_KEY`
- `lib/plans/groceryHaul/haulInviteEmail.ts` uses `RESEND_API_KEY`
- `pages/api/admin/campaigns/[id]/proof.ts` posts to Resend when the key is present
- `lib/peopleService.ts` and waitlist dispatch can call n8n when webhook flags/URLs are live
- Stripe checkout and webhooks can charge if live keys are present
- Vercel cron `/api/communications/process-email-outbox` can dispatch queued mail in production identity

`GET /api/communications/process-email-outbox` currently returns 404 unless `VERCEL_ENV=production`, the production Vercel project id, and the production Supabase origin all match. Isolated Preview must preserve that fail-closed result.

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
| Publish | 403 unless `CAMPAIGN_PUBLISH_ENABLED=true` |
| Email activation | Forced `disabled`; no send route |

Crash leftovers after a failed compensating rollback need operator review. They are not auto-deleted, because deleting by slug alone can remove another writer's in-progress rows.

## Rollback safeguards

Default cleanup uses exact enumerated QA keys and owned audit ids only.

Stop, and do not delete, if:

- any campaign key exists outside the enumerated QA set
- an enumerated key is published or lacks the `cb-v1-staging-qa` marker
- synthetic QA editor/admin identities are missing
- audit rows for those keys have a missing or non-QA actor, or an `entity_id` that does not match an owned `site_content.id`

Table drops remain separately approved conditional operations.

## Execution order

Follow `docs/campaigns/CAMPAIGN-BUILDER-V1-STAGING-CHECKLIST.md`:

1. Authorization and target confirmation
2. Read-only preflight
3. Schema creation
4. Permissions verification
5. Synthetic administrator/editor setup
6. Isolated Preview configuration
7. Synthetic test data
8. Real database QA
9. Safe cleanup of owned fixtures only

## Validation receipts to keep

- Staging catalog: tables present, `entity_id UUID NOT NULL`, RLS enabled, policy names
- Isolated Preview identity and Deployment Protection status
- Runtime public Supabase host
- Send, checkout, webhook, and cron fail-closed results without secret values
- Auth gate and `noindex,nofollow`
- Enumerated QA keys, `site_content.id` values, and hashes before/after write QA
- Audit rows whose `entity_id` matches `site_content.id`
- Publish 403 and email activation disabled
- Cleanup inventory showing only owned QA records

## Remaining blockers before hosted QA

- A distinct Strategy gate has not authorized staging schema apply or Preview configuration.
- Staging schema is not applied.
- Isolated Preview credentials are not configured.
- Production-backed `fine-diet-platform` Preview remains unsafe for Campaign Builder reads or writes.
- Adapter persistence is compensating, not a single database transaction. Staging QA must include concurrent and audit-failure cases.
- Second Brain MCP session identity is still broken in this Grok Build client; PR comments are the interim record.
