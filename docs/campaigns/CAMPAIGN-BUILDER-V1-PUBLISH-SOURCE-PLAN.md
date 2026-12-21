# Campaign Builder V1 — source-only publish/unpublish plan

**Status:** source preparation only. Do not enable publishing, apply NO-APPLY SQL, change Vercel environment variables, redeploy, or mutate production.

**Branch:** `cursor/campaign-builder-v1`  
**Draft PR:** #260  
**Staging CMS:** Fine Diet Staging `kifelefcrypszqmelokc`  
**Forbidden:** production CMS `tssvlflebugqhtogqdfs`, shared production-backed Preview, email send, checkout, assessment activation, measurement activation

## Current source behavior

- Live route `pages/api/admin/campaign-landings/[landingSlug]/publish.ts` is wired to the atomic RPC adapter only when `CAMPAIGN_PUBLISH_ENABLED=true`.
- The gate is default-off. Currently deployed environments omit that variable, so editor/admin POST still returns HTTP 403 and GET still returns 405.
- When a later gate sets the flag, the handler is admin-only and requires `confirmed: true` plus version tokens.
- CMS editor `/admin/campaign-landings/[landingSlug]` now shows confirmation, approval note, draft tokens, published tokens, and publish/unpublish controls. While the gate is off, those actions stay disabled and the API remains 403.
- Public `/campaigns/[landingSlug]` still 404s unless `CAMPAIGN_PUBLIC_LANDING_ENABLED=true`. It reads only a consistent published landing + composition pair and never falls back to drafts.
- Checkout, Stripe, unsafe schemes, external URLs, and unapproved assessment links stay held even if an assessment CTA is released.
- Public campaign landings use a conservative module allowlist. Resolver, checkout, waitlist, access-code, program-card, pathway, pricing, and offer-blur modules are rejected at publish, omitted from draft preview, and cause public SSR to 404 if they appear in a published snapshot.

## Module-safety patch

Allowlist: `lib/campaigns/campaignModuleAllowlist.ts`.

Disallowed families include `cta.program-offer.v1`, `grid.program-collections-rail.v1`, `grid.program-cards.v1`, `nav.program-pathway.v1`, `lead.waitlist-capture.v1`, `access.code-gate.v1`, `pricing.tiers.v1`, and `hero.offer-blur.v1`.

This source patch does not authorize SQL apply, Preview deploy, or flag changes.

## Proposed staging-only activation (NOT AUTHORIZED HERE)

Request a separate Strategy authorization before any of the following. This document is the plan, not the execution.

1. Confirm PR #260 remains draft and the reviewed SHA is the authorized source.
2. Apply `docs/campaigns/sql/campaign-builder-v1-publish-rpc-NO-APPLY.sql` only to staging `kifelefcrypszqmelokc`. Do not apply the rollback file unless a later gate asks for it. Do not apply either file to production.
3. Run the read-only catalog checks in that SQL file. Expect `SECURITY INVOKER`, `search_path=public`, and `service_role` EXECUTE only.
4. On isolated Vercel project `fine-diet-campaign-builder-staging-qa` only, set Preview:
   - `CAMPAIGN_PUBLISH_ENABLED=true`
   - keep `CAMPAIGN_PUBLIC_LANDING_ENABLED=false` unless the same later gate also authorizes public SSR of the synthetic published snapshot
5. Do not set those flags on production, shared `fine-diet-platform` Preview, or any production-backed environment.
6. Rehearse synthetic `qa-campaign-alpha` publish/unpublish only, then independent review.

Until that later authorization, leave both flags unset/false and leave the RPCs uninstalled.

## Holds that remain in force

- No publish enabling
- No NO-APPLY SQL install
- No migration
- No Vercel mutation or redeploy
- No main merge
- No production content, assessment, email, checkout, or measurement activation
- PR stays draft
