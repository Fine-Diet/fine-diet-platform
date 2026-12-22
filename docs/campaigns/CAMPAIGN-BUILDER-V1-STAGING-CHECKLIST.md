# Campaign Builder V1 — staging execution checklist

**Status:** checklist only. Do not execute until a distinct Strategy authorization.

**Source branch:** `cursor/campaign-builder-v1`  
**Staging database:** Fine Diet Staging `kifelefcrypszqmelokc`  
**Forbidden targets:** production `tssvlflebugqhtogqdfs`, shared production-backed `fine-diet-platform` Preview, PR #258, PR #257

Record receipts without secret values. Any stop condition ends the run.

## 0. Authorization and target confirmation

1. Confirm a distinct Strategy gate authorizes staging schema apply, synthetic users, isolated Preview, and real database QA.
2. Confirm the SQL editor or CLI is connected to `kifelefcrypszqmelokc`, not `tssvlflebugqhtogqdfs`.
3. Confirm PR #260 remains a draft and `main` is unchanged.

**Evidence:** project ref, operator, timestamp, authorized SHA.  
**Stop if:** the connected project is production, the SHA is not the approved commit, or the gate is missing.

## 1. Read-only preflight

1. Confirm staging still has `public.profiles`.
2. Confirm staging still lacks `public.site_content` and `public.content_audit_log`, or stop for reuse review.
3. Confirm `public.current_user_role()` is absent or matches production.
4. Confirm no production users, CMS rows, or secrets will be copied.

**Evidence:** catalog query results.  
**Stop if:** CMS/audit tables already exist with non-QA data, or `current_user_role()` exists with a different body.

## 2. Schema creation

Apply only:

- `docs/campaigns/sql/campaign-builder-v1-staging-cms-NO-APPLY.sql`

Do not apply `scripts/createResultsPackCMS.sql`.

**Expected result:** `site_content` and `content_audit_log` exist; `entity_id` is `UUID NOT NULL`.  
**Stop if:** apply errors, production is targeted, or extra results-pack objects are created.

## 3. Permissions verification

Run the catalog checks in the apply SQL file.

**Expected result:**

- `site_content` RLS enabled and forced
- policies exactly `anon_read_published` and `service_role_manage_site_content`
- no `authenticated_full_access_site_content`
- `content_audit_log.entity_id` `uuid` / `NO`
- audit policies `audit_insert_editor_admin` and `audit_select_admin`
- `site_content` row count `0`

**Stop if:** any policy, grant, nullability, or RLS flag differs from production.

## 4. Synthetic administrator and editor

Create staging-only users, not production users:

| Email | Role |
| --- | --- |
| `campaign-builder-qa-editor@staging.invalid` | `editor` |
| `campaign-builder-qa-admin@staging.invalid` | `admin` |

Confirm each user can sign in against staging auth and that `profiles.role` matches.

**Evidence:** user ids, roles, successful staging login. No passwords in the receipt.  
**Stop if:** login uses production auth, roles are wrong, or a production account is reused.

## 5. Isolated Preview configuration

Follow `docs/campaigns/CAMPAIGN-BUILDER-V1-PREVIEW-ISOLATION.md`.

Preferred: dedicated Vercel project/environment with staging-only credentials.  
Fallback: shared-project branch overrides only after effective runtime proof.

Keep shared-project Git deployments disabled for this branch until isolation is proven.

**Evidence:** Preview host, public Supabase host, Deployment Protection on, send/cron fail-closed results, no secret values.  
**Stop if:** runtime Supabase is production, any outbound credential is live, or Preview is publicly reachable.

## 6. Synthetic test data

Create only these landing slugs, and stamp each landing `notes` with `cb-v1-staging-qa`:

| Slug | Purpose |
| --- | --- |
| `qa-campaign-alpha` | create, save, reload |
| `qa-campaign-beta` | clone target |
| `qa-campaign-gamma` | competing create |
| `qa-campaign-delta` | competing clone target |

Each complete campaign uses exactly:

- `campaign:landing:{slug}`
- `composition:campaign:{slug}`
- `campaign:emails:{slug}`

After every create or clone, save the landing `notes` so they contain `cb-v1-staging-qa`. The application default notes do not include that marker, and cleanup will stop without it.

Do not clone `discover-your-nutrition-type` or any production draft.

**Evidence:** exact keys, `site_content.id` values, `updated_at` hashes, notes marker.  
**Stop if:** any other campaign key appears, or a fixture is published.

## 7. Real database QA

Run authenticated QA against the isolated Preview and staging database only.

| Case | Expected result |
| --- | --- |
| Guest opens `/admin/campaign-landings` | redirect or 401 |
| Editor/admin create `qa-campaign-alpha` | three draft rows; audit `entity_id` equals each `site_content.id` |
| Save metadata/composition/emails and reload | persisted draft values; emails remain `activation: 'disabled'` |
| Clone alpha → beta | new slug; source unchanged |
| Concurrent save of the same draft | one success, one 409 |
| Concurrent create of `qa-campaign-gamma` | one complete bundle; loser does not delete the winner |
| Concurrent clone onto `qa-campaign-delta` | one complete bundle; source unchanged |
| Missing or stale version token | 409; stored row unchanged |
| Publish | 403 while `CAMPAIGN_PUBLISH_ENABLED` is unset |
| Campaign send route | absent |
| Proof/send/cron paths | fail closed; no Resend/n8n/Stripe side effect |
| `content_audit_log.entity_id = null` insert | rejected by `NOT NULL` |
| Incomplete leftover slug | create/clone refuse; leftover rows remain |

The adapter uses compensating rollback, not one database transaction. Record any skipped or incomplete rollback as an operator finding.

**Evidence:** request results, before/after row hashes, audit identity matches, no-send logs.  
**Stop if:** production host appears, publish succeeds, email activation leaves `disabled`, audit `entity_id` is null, or cleanup would need a broad delete.

## 8. Safe cleanup

1. Run the read-only inventory queries in `docs/campaigns/sql/campaign-builder-v1-staging-cms-rollback-NO-APPLY.sql`.
2. If inventory matches the enumerated QA keys, synthetic actors, and `cb-v1-staging-qa` marker, apply that rollback file.
3. Confirm the enumerated keys and owned audit ids are gone.
4. Leave synthetic users in place unless a later gate authorizes their removal.
5. Drop CMS/audit tables only after a separate approval and only if both tables are empty and unused by later staging work.

**Stop if:** unexpected keys, unowned rows, published rows, or audit ownership ambiguity appear. Do not broaden the delete.

## 9. Failure rollback

| Failure | Action |
| --- | --- |
| Schema apply fails | Stop. Do not create users or Preview. If objects were partially created and unused, request table-drop approval. |
| Permissions differ from production | Stop. Do not continue to Preview or write QA. |
| Preview isolation fails | Disable the isolated deployment/overrides. Do not run write QA. |
| Write QA fails | Keep leftover rows for review. Run owned cleanup only if inventory is unambiguous. |
| Cleanup inventory is ambiguous | Stop. Do not delete. Escalate with the inventory receipt. |

Leave production CMS, production Vercel env, PR #258, and PR #257 untouched.
