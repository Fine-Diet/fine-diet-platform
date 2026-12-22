# Campaign Builder V1 — isolated Preview verification

**Status:** plan only. Do not create projects, change environment variables, or deploy until a distinct Strategy execution gate.

**Preferred target:** a dedicated Vercel Preview project or environment created from empty, with staging-only credentials and no production inheritance.

**Fallback, only if runtime proof succeeds:** branch-scoped configuration on `fine-diet-platform` for `cursor/campaign-builder-v1`. Listing variable names and targets is not enough. The operator must prove the *effective* runtime values.

Never decrypt, print, copy, or paste secret values into receipts.

## Isolation goals

| Goal | Required proof |
| --- | --- |
| Supabase is Fine Diet Staging only | Runtime host is `kifelefcrypszqmelokc.supabase.co` |
| Production CMS is unreachable | Runtime host is not `tssvlflebugqhtogqdfs.supabase.co` |
| Production service-role is inaccessible | Client bundles do not contain a service-role secret; CMS writes land only in staging |
| Resend cannot send | Send paths fail closed; runtime logs show no Resend request |
| Stripe cannot charge | Checkout/webhook paths fail closed; no live Stripe action |
| n8n/webhooks cannot fire | Webhook flags/URLs are inert; no outbound webhook call |
| Cron/email jobs cannot send | Preview cron/email routes refuse or fail closed |
| Unauthorized access is blocked | Deployment protection plus editor/admin auth |

## Preferred dedicated environment

Create a new Vercel project or isolated environment whose variables start empty. Add only:

- staging `NEXT_PUBLIC_SUPABASE_URL`
- staging `SUPABASE_URL`
- staging `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- staging `SUPABASE_SERVICE_ROLE_KEY`
- Preview `NEXT_PUBLIC_SITE_URL`
- a Preview-only `CRON_SECRET` if cron routes must be callable for fail-closed tests

Do not add production Supabase, Resend, Stripe live, n8n, or webhook send credentials.

Keep Git deployments disabled for `cursor/campaign-builder-v1` on the shared `fine-diet-platform` project until this isolated environment is verified.

## Shared-project fallback

Use this only if a dedicated environment is unavailable **and** the operator can prove effective runtime isolation.

For branch `cursor/campaign-builder-v1` only, set explicit overrides for every inherited production or send credential. Leaving a variable unset on the branch does not remove the generic Preview value.

Required staging overrides:

- `NEXT_PUBLIC_SUPABASE_URL`
- `SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `NEXT_PUBLIC_SITE_URL`

Required inert outbound values:

- `RESEND_API_KEY` disabled
- `RESEND_WEBHOOK_SECRET` disabled
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and related live Stripe keys disabled or replaced with non-live test values that cannot charge
- `ENABLE_N8N_WEBHOOK=false`
- `N8N_WEBHOOK_URL` and `N8N_PEOPLE_WEBHOOK_URL` disabled
- `N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED` not `true`
- `EMAIL_CANARY_DISPATCH_SECRET` disabled

If any inherited production or send credential remains effective at runtime, stop.

## Non-secret verification receipts

Collect these without recording secret values:

1. **Project identity.** Dedicated project/environment name, or shared-project branch name. Confirm the deployment target is Preview, not Production.
2. **Public Supabase host.** Read `NEXT_PUBLIC_SUPABASE_URL` from the deployed HTML or client bundle. Expect `https://kifelefcrypszqmelokc.supabase.co`. Stop if `tssvlflebugqhtogqdfs.supabase.co` appears.
3. **Service-role containment.** Search the client bundle for the service-role variable name and confirm no service-role secret is shipped to the browser. After an authenticated staging write, confirm the new row exists in staging `site_content` and that production campaign keys are unchanged by a read-only production catalog check.
4. **Resend inertness.** Call a send-capable route such as `POST /api/admin/campaigns/[id]/proof` with an authenticated editor. Expect a fail-closed “not configured” response. Inspect runtime logs for the absence of `api.resend.com` traffic. Do not use a real recipient.
5. **Stripe inertness.** Attempt checkout or webhook handling and confirm the path fails closed without a live charge or fulfillment.
6. **n8n/webhook inertness.** Confirm `ENABLE_N8N_WEBHOOK` is not true at runtime by exercising an email-capture or people-event path and observing that no webhook is sent. Runtime logs must show no n8n host.
7. **Cron and background email.** `GET /api/communications/process-email-outbox` currently returns 404 unless `VERCEL_ENV=production`, the production Vercel project id, and the production Supabase origin all match. On isolated Preview that route must return 404. Also confirm `/api/cron/reconcile-entitlements` and `/api/cron/process-nds-queue` cannot perform production side effects.
8. **Access protection.** Unauthenticated requests to the Preview origin must be blocked by Vercel Deployment Protection or equivalent. After that gate, `/admin/campaign-landings` must still require editor or admin. Campaign pages must send `noindex,nofollow`.
9. **Campaign Builder holds.** Publish remains 403. Email drafts remain `activation: 'disabled'`. There is still no campaign send route.

## Stop conditions

Stop Preview QA if any of the following is true:

- the deployment is Production, or Git deployments were enabled on the shared production-backed project before isolation proof
- the runtime Supabase host is production, missing, or mixed
- a production service-role credential is present in the client bundle or is the effective server credential
- any send, checkout, webhook, or cron path can perform a real outbound action
- Deployment Protection is off
- receipts would require decrypting or printing secrets

## Rollback of Preview isolation

If isolation proof fails:

1. Disable or delete only the isolated Preview deployment/environment created for this exercise.
2. Remove only the branch-scoped overrides created for this exercise.
3. Leave production Vercel env, production CMS, PR #258, and PR #257 untouched.
