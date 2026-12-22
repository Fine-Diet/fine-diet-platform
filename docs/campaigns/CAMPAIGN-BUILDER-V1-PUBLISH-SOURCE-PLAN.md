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

## Privacy checks before any further activation

These changes require separate staging approval. Both flags stay off until review.
The new private-reads SQL is a separate, persistent policy. It is not part of the temporary function rollback.

1. Verify RLS is enabled on site_content. Check existing policies and that the server uses service_role for campaign reads. Review campaign-builder-v1-private-reads-NO-APPLY.sql separately before installing the RPCs. If the policy already exists, verify its exact definition instead of recreating it.
2. In isolated staging only, check a signed-in user or staff session is redirected away from the editor and gets 403 from campaign APIs. Check editor publish denial while enabled. Use the synthetic alpha draft only.
3. Publish with distinctive synthetic draft and approval notes. Confirm that the service role sees the pair and the admin audit retains actor, versions, and approval note. Verify both anonymous and signed-in client queries see zero campaign rows while unrelated public content retains its prior visibility. Verify the public HTML and serialized props have no internal notes, approval fields, or actor IDs.
4. A second explicitly confirmed publish of the same draft creates a new publication ID and two more audit entries. Verify that the old published tokens cannot unpublish the new revision. Unpublish using current tokens and verify 404, zero published rows, and unchanged draft versions.
5. Disable both flags and remove the temporary functions as approved. Keep the read restriction in place. A separate policy rollback requires zero published campaigns and disabled publishing.
