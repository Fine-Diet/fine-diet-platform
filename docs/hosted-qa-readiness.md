---
cursor:
  subagentId: "bc-2bca9cf2-2426-5d69-b0f9-51b86eca0003"
---

# Hosted QA readiness

Corrected candidate: branch `cursor/member-api-mcp-rc-f20c` on [PR 237](https://github.com/Fine-Diet/fine-diet-platform/pull/237). The head that contains this file is the candidate. It keeps reviewed source `b8f387ffed3b08e8cc0b67ae2207d5e98bcd4ad0` as an ancestor, adds private QA discovery in `aa03565b`, merges current `origin/main` at `30f62edcfbb88eb275fea73e659fc2868a150c70` in `84da6444faef0e45f3161e9ff6b078e65b237043`, and includes the typecheck fixes that made `npm run build` exit 0.

Worktree: `/Users/rashadtyler/code/fine-diet-hosted-qa-readiness`. The checkout at `/Users/rashadtyler/code/fine-diet` stays on `feat/plans-navigation-cleanup-v1`.

`/cursor/stores/self` is not mounted. This file is the project-store copy at `/Users/rashadtyler/Library/Application Support/Cursor/AgentStores/cursor_agent_stores/bc-4b869b73-c5c7-4a19-8708-f81132938b40/files/docs/hosted-qa-readiness.md`. The same file is in the worktree at `docs/hosted-qa-readiness.md`.

This package does not merge, deploy, provision a Supabase branch, or apply hosted migrations. Public production `/api/mcp` stays closed. The founder checklist at the end is the only action list.

## Blockers that remain

1. Second Brain is still unread. `.env.local` has no bridge token. An unauthenticated call to `https://mcp.rashadtyler.com/api/mcp` returns HTTP 401 `Missing Authorization header`. The production token in `.env.production.local` was rejected once and is not retried. Strategy `607ba5a9-451e-4303-81f8-43ed7318f3b7` was not read. Receipt id: none.
2. The food-log QA host is live, and this session did not read its migration ledger or its rows. The founder confirms both in the dashboard before any SQL.

The es5 Map iteration failure, the later typecheck failures, and the missing private discovery route are fixed on this candidate. The standard build exits 0.

## Reconciliation

`origin/main` is `30f62edcfbb88eb275fea73e659fc2868a150c70` (November 29, 2026, 10:36 PM CT, adaptive favicon). Remote `refs/heads/main` matches that SHA. These seven commits sit on `main` after the previous PR base `234965d38b861b5558ae33a22e77044b75a9de59`, and each is an ancestor of this candidate:

| Commit | Subject |
| --- | --- |
| `c4bf48cb` | Add a separate claim for server-owned assessment results. |
| `9240e536` | Revalidate assessment dispatch at outbound start. |
| `11487d9e` | Isolate assessment pause from shared email dispatch. |
| `7eb88b1c` | Lock dispatch control without granting service_role updates. |
| `b014752b` | Require the owning account or same-browser session to read assessment results. |
| `4aa5e6a7` | Keep an omitted assessment session id out of the result artifact. |
| `30f62edc` | Adapt the browser icon to light and dark appearance. |

Merge `84da6444` used the ort strategy and had no conflicts. The seven commits were not rewritten.

The last successful GitHub deployment in environment `Production – fine-diet-platform` remains `f995356f3b7ee30a2225fec08d74ea4075b4a4c9` at November 29, 2026, 10:34 PM CT. Its tree equals the tree of `origin/main`. The later deployment of `30f62edc` was canceled. `https://myfinediet.com` answered HTTP 200 through Cloudflare. Response headers do not carry a git SHA. A deployed SHA does not prove the production SQL ledger. Do not apply Member API SQL to production.

## Recommended QA environment

Use the existing food-log QA project `ymdhsvuaixiwhlioiree` if the dashboard check in the founder checklist passes. Leave it unchanged until that check.

On November 30, 2026, the host `ymdhsvuaixiwhlioiree.supabase.co` resolved, and unauthenticated `GET` requests to `/auth/v1/health`, `/rest/v1/`, and `/auth/v1/settings` each returned HTTP 401 `No API key found in request`. No API key was sent. No row was written. The gateway is already up, so there is no create wait and no migration wait before the founder can read the ledger.

A fresh persistent branch is the fallback, and only after that dashboard check fails. Published Supabase pricing, read November 30, 2026:

| Choice | Speed | Cost |
| --- | --- | --- |
| Existing project `ymdhsvuaixiwhlioiree` | Gateway already answers. No second environment to provision. | No added branch-hour. If it is already a running branch, its compute is the charge already on the invoice. |
| One new persistent data-less branch | Provision, then apply this repository’s migration history before the eight Member API files. That history is the slow part. This session did not create one, so it did not time one. | `$0.01344` per hour on the default Micro size, about `$10` if left on for a month, from the [branching usage](https://supabase.com/docs/guides/platform/manage-your-usage/branching) and [pricing](https://supabase.com/pricing) pages. Compute credits do not apply to branching compute. A persistent branch does not auto-pause or delete. |
| Both at once | The new branch does not make the existing one faster. | About `$0.02688` per hour until the unused one is deleted. Do not delete either from this package. |
| Include data | Slower. It copies the parent database and uses the parent compute size and a larger disk. | Higher than a data-less Micro branch, and it would copy production rows. Do not use it. |

Do not call the branch restore API. Do not merge a Supabase branch. Merging deploys into the parent project.

Hosts that stay closed:

| Role | Host | What to do |
| --- | --- | --- |
| Production database, also `.env.local` and `.env.production.local` | `tssvlflebugqhtogqdfs.supabase.co` | Leave it. Site `https://myfinediet.com`. |
| Payments QA | `ikvkqpbwlpevqlshdkdz.supabase.co` | Leave it for the payments attestation. Vercel project `fine-diet-payments-qa-target`, id `prj_dhm3g8xGGRQaPbpcgQmQwnSe7qU2`, branch `codex/payments-release-integration-20261109`. |
| Stale file `/Users/rashadtyler/code/fine-diet/.env.qa.local` | `pwbisepkdnbdqybcgpzc.supabase.co` | Still does not resolve. Last modified July 30, 2026, 12:19 AM CT. Do not target it. |
| Haul-invite file | `sukjpzrtuzrystlmrktf.supabase.co` | Does not resolve. Not a Member API target. |

Vercel team `team_xrqp6Fqr3hd6L9dsLbzYYibn`. Platform project id recorded in `scripts/canary_dispatch_once.mjs`: `prj_vYpQqPixU3IFA2ko9uR0HmVJI84I`. The private QA preview has to be a different Vercel project. This session’s project list returned HTTP 403, so the dashboard name was not re-read.

## Eight migrations

Apply these only to the QA database the founder selects, after its ledger already contains every earlier file in `supabase/migrations` through `20261122031250_prod_email_dispatch_control.sql`. If the four assessment files are missing, apply them first, in this order. If they are recorded, skip them. Do not reapply them to production.

1. `supabase/migrations/20261128234500_server_owned_assessment_results_claim.sql`
2. `supabase/migrations/20261129001000_server_owned_assessment_results_revalidation.sql`
3. `supabase/migrations/20261129023000_assessment_pause_isolation_and_atomic_enqueue.sql`
4. `supabase/migrations/20261129040000_assessment_dispatch_control_lock.sql`

Then the eight, in this order. Each file names its predecessor in the header comment.

1. `supabase/migrations/20261129235900_member_api_v1_confirmation_idempotency.sql`
2. `supabase/migrations/20261130013000_member_api_v1_claim_and_rate.sql` — requires 1.
3. `supabase/migrations/20261130020000_member_personal_food_provenance.sql` — requires 1. Adds nullable `food_objects.member_nutrition_provenance`.
4. `supabase/migrations/20261130021000_member_api_v1_grants.sql`
5. `supabase/migrations/20261130033000_member_api_v1_household.sql` — requires 3 and follows 4.
6. `supabase/migrations/20261130043000_member_oauth_authorization.sql` — `public.member_oauth_records`.
7. `supabase/migrations/20261130051000_member_api_release_integrity.sql` — requires 5 and 6.
8. `supabase/migrations/20261130052000_member_api_review_integrity.sql` — requires 7.

Run one file at a time in that project’s SQL Editor, or with `psql` using a connection string that is removed from the shell afterward. Do not `supabase link` or `supabase db push` against `tssvlflebugqhtogqdfs` or `ikvkqpbwlpevqlshdkdz`.

`20261130051000` has to be installed before any OAuth write. `20261130052000` has to be installed before a direct pantry save calls `member_api_v1_set_pantry_quantity`.

## Build and CI

`package.json` `build` is still `node scripts/qa/attestPaymentsPreviewCredentials.mjs && next build`. The attestation runs only when `PAYMENTS_QA_CREDENTIAL_ATTESTATION_REQUIRED=1`, `VERCEL_PROJECT_ID` is `prj_dhm3g8xGGRQaPbpcgQmQwnSe7qU2`, `VERCEL_ENV` is `preview`, and `VERCEL_GIT_COMMIT_REF` is `codex/payments-release-integration-20261109`. This run left all four unset.

`tsconfig.json` `"target"` stays `es5`. The OAuth memory store walks maps with `Map.forEach`. The build then needed three more typecheck fixes, with no flag or scope change: remove the unused `oidc-provider` ambient module, make the local MCP helper’s returned function take no arguments, and import `ConfirmationStore`. The merged meal-group route now answers HTTP 409 when the editor returns `stale`. That route does not send `expectedUpdatedAt`, so the new branch is the type narrow for the merged return type.

This session, in the worktree, November 30, 2026:

- `npm run test:payments-attestation`: 11 passed.
- `npx jest lib/memberApi`: 18 suites, 61 tests passed, including the OAuth protocol cases.
- `npm run build`: exit 0. First line: `Payments QA credential attestation skipped for non-QA build`. Next.js 14.2.35 compiled successfully. Typecheck passed and page-data collection completed. Page-data collection imports the server client, so the three Supabase variables were set to placeholder strings that are not project credentials (`https://build-placeholder.supabase.co`, `build-placeholder-anon`, `build-placeholder-service-role`). Edge warnings about `process.version` in `@supabase/supabase-js` did not fail the build.

GitHub check runs on the previous head `b8f387ff` were empty. The only workflow is `.github/workflows/stripe-prelive-validation.yml`, on the payments branches. Leave that workflow and the payments ignored-build command as they are.

```bash
cd /Users/rashadtyler/code/fine-diet-hosted-qa-readiness
npm ci --ignore-scripts --no-audit --no-fund
npm run test:payments-attestation
npx jest lib/memberApi --no-coverage --runInBand
env -u PAYMENTS_QA_CREDENTIAL_ATTESTATION_REQUIRED \
    -u VERCEL_PROJECT_ID -u VERCEL_ENV -u VERCEL_GIT_COMMIT_REF \
    NEXT_PUBLIC_SUPABASE_URL='https://build-placeholder.supabase.co' \
    NEXT_PUBLIC_SUPABASE_ANON_KEY='build-placeholder-anon' \
    SUPABASE_SERVICE_ROLE_KEY='build-placeholder-service-role' \
    npm run build
```

Use the QA project’s real URL and keys only in that project’s Vercel Preview environment, or in a new local file. Do not overwrite `.env.local` or `.env.production.local`. Do not set `PAYMENTS_QA_CREDENTIAL_ATTESTATION_REQUIRED` on the Member API project.

## Private QA discovery

`mcpExternalExposureAllowed()` stays false. `MEMBER_MCP_GATED_TRANSPORT=true` still does not mount tools on public `/api/mcp`.

`qaMemberMcpDecision` in `lib/memberApi/v1/qaMcpGate.ts` opens only when every check passes:

- `MEMBER_MCP_QA_TRANSPORT` is the string `true`
- `MEMBER_OAUTH_ENABLED` is the string `true`
- `VERCEL_ENV` is `preview`
- `VERCEL_PROJECT_ID` is set, and it is neither `prj_vYpQqPixU3IFA2ko9uR0HmVJI84I` nor `prj_dhm3g8xGGRQaPbpcgQmQwnSe7qU2`
- `NEXT_PUBLIC_SUPABASE_URL` is `https` on `*.supabase.co`, and the host is neither `tssvlflebugqhtogqdfs.supabase.co` nor `ikvkqpbwlpevqlshdkdz.supabase.co`
- `MEMBER_OAUTH_ISSUER` pathname is exactly `/api/member/oauth`
- `MEMBER_MCP_RESOURCE` pathname is exactly `/api/mcp`
- issuer and resource are the same `https` host, with no user, password, port, query, or hash, and the host is not `myfinediet.com` or `www.myfinediet.com`
- if `NEXT_PUBLIC_SITE_URL` is set, it matches that resource host and is not a production site

Closed, which is production and every other deployment: `GET` and `POST` `/api/mcp` return HTTP 401 `{ "error": "member_mcp_unavailable" }` and `WWW-Authenticate: Bearer realm="fine-diet-member", error="invalid_token"` with no `resource_metadata`. Other methods return HTTP 404. `GET /.well-known/oauth-protected-resource/api/mcp` returns HTTP 404. That well-known path rewrites to `/api/member/mcp/protected-resource`.

Open, only on that private preview: a missing bearer, or a bearer that looks like a Supabase JWT or `sb_` key, returns HTTP 401 `{ "error": "invalid_token" }` and the same header plus `resource_metadata` pointing at `https://<qa-origin>/.well-known/oauth-protected-resource/api/mcp`. That document lists `authorization_servers` as the issuer and `scopes_supported` as only `food.read`, `journal.read`, and `journal.write`. An opaque bearer is dispatched through the existing gated transport. External tools stay `search_foods`, `get_food_log`, `preview_food_log`, `commit_food_log`, `correct_food_log_entry`, and `undo_food_log_entry`. `food.write` and plan, pantry, and grocery stay on the cookie session. The connection id is `oauth:<grant>`.

## Signed-in consent, confirmation, and member workflow

Do this on the QA origin after the preview deploy, with the flags in the checklist set only there. Create the synthetic user in that QA project’s Authentication → Users. Do this on `https://myfinediet.com` only after the release gates, which are not accepted.

Sign-in is the existing Supabase login. A signed-out consent visit redirects to `/login?redirect=` the consent path. A signed-out confirm visit redirects to `/login?redirect=` `/app/log/confirm/<previewId>`.

Consent:

1. Start the authorization-code request at `https://<qa-origin>/api/member/oauth/auth` with `response_type=code`, the allowlisted `client_id`, the exact `redirect_uri`, `code_challenge_method=S256`, a `code_challenge`, `scope=food.read journal.read journal.write`, and `resource` set to `MEMBER_MCP_RESOURCE`.
2. The browser lands on `/member/oauth/consent?uid=<interaction>`. The page title is “Connect an app • Fine Diet”. Each requested external scope is a checkbox, checked by default. The form posts to `/api/member/oauth/consent` with `uid` and `scopes`.
3. Submit Allow while the Supabase session cookie is present. The route reads the auth user id from that cookie and returns no Supabase access token, refresh token, or person id. A bearer on this route receives HTTP 401.
4. Uncheck one scope and confirm the issued token omits it. `food.write`, plan, pantry, and grocery scopes are absent from the form.

Confirmation:

1. An external `journal.write` preview returns `confirmation.path` `/app/log/confirm/<previewId>`.
2. Open that path while signed in. Writes off: the page is 404. Writes on: the page sets cookie `fd_member_confirm` (`HttpOnly; SameSite=Lax; Path=/api/member/v1/food-log/confirm; Max-Age=300`) and a matching hidden `csrf_token`.
3. Submit the form to `/api/member/v1/food-log/confirm`. A session cookie alone returns HTTP 403. A bearer returns HTTP 401.
4. A 200 confirms the preview and keeps the preview’s stored connection. The browser session still cannot commit an `oauth:` preview. The external client commits with `commit_food_log`, the same `preview_id`, and an idempotency key.

Member pages, in the same signed-in QA browser, using that member’s own rows:

- `/app/log`
- `/app/log/entry/<entryId>` after a committed log
- `/app/food/meals?document=<mealId>`
- `/app/plans`, `/app/plans/day`, `/app/plans/week`
- `/app/food/pantry`
- `/app/food/lists` and `/app/food/lists/plan/<planId>`

## Opaque-token containment

A Member API access token is an opaque random string stored as a SHA-256 hash. It lasts 10 minutes. Refresh tokens last 14 days, rotate, and revoke the grant family on reuse. The token has to be useless as a Supabase credential.

An earlier probe sent a 43-character base64url string, with no `.`, no `eyJ` prefix, and no `sb_` prefix, as both `apikey` and `Authorization: Bearer` to the payments host only. Auth, PostgREST, and Realtime returned HTTP 401 `Invalid API key`. Storage returned a body with `Invalid Compact JWS`. The websocket did not open. No project key was sent and no row was written. That string was not a minted Member OAuth token. Repeat the test after the QA authorization server mints one. Use the QA anon key only as `apikey`. Use the minted access token only as `Authorization: Bearer`.

```bash
curl -sS -D - -o /tmp/fd-qa-body.txt \
  -H "apikey: $QA_ANON_KEY" \
  -H "Authorization: Bearer $MEMBER_ACCESS_TOKEN" \
  "$QA_URL/auth/v1/user"
curl -sS -D - -o /tmp/fd-qa-body.txt \
  -H "apikey: $QA_ANON_KEY" \
  -H "Authorization: Bearer $MEMBER_ACCESS_TOKEN" \
  "$QA_URL/rest/v1/people?select=id&limit=1"
curl -sS -D - -o /tmp/fd-qa-body.txt \
  -H "apikey: $QA_ANON_KEY" \
  -H "Authorization: Bearer $MEMBER_ACCESS_TOKEN" \
  "$QA_URL/storage/v1/bucket"
```

For Realtime, open `wss://<qa-ref>.supabase.co/realtime/v1/websocket?apikey=$QA_ANON_KEY&vsn=1.0.0` and pass the minted token as the access token. The socket must not join as that user. Discard the shell variables after the curls. Do not print them.

On `https://myfinediet.com/api/mcp`, the same minted token, a Supabase user JWT, the anon key, and the service-role key stay on the closed response: HTTP 401 `member_mcp_unavailable`, no `resource_metadata`.

## Private ChatGPT client

Configure this only against the QA origin. ChatGPT’s screens, from the OpenAI authentication guide current on November 30, 2026:

- ChatGPT on the web → Apps or Plugins → Add → Create MCP app.
- Copy the redirect URI from the connection’s management page.
- This candidate does not set `authorization_response_iss_parameter_supported`. Expect `https://chatgpt.com/connector/oauth/<callback_id>` unless the management page shows `https://chatgpt.com/connector_platform_oauth_redirect`. Use the value on the page.
- MCP server URL: `https://<qa-origin>/api/mcp`
- Authentication: OAuth. Client secret empty. Token endpoint auth method `none`.
- Dynamic client registration is off. Enter the predefined `client_id`.
- Authorization URL: `https://<qa-origin>/api/member/oauth/auth`
- Token URL: `https://<qa-origin>/api/member/oauth/token`
- Resource: the same `https://<qa-origin>/api/mcp`
- Scopes: `food.read`, `journal.read`, `journal.write`

Leave Supabase access tokens, refresh tokens, the anon key, and the service-role key out of the ChatGPT form.

Mint signing material on the founder machine. The commands print secrets to the terminal. Paste them into Vercel Preview for the QA project and QA branch. Do not commit them, and do not paste them into chat.

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Put both lines in `MEMBER_OAUTH_COOKIE_KEYS`, separated by a comma.

```bash
node --input-type=module -e '
import { generateKeyPair, exportJWK } from "node:crypto";
const { privateKey } = await generateKeyPair("rsa", { modulusLength: 2048 });
const jwk = await exportJWK(privateKey);
jwk.alg = "RS256"; jwk.use = "sig"; jwk.kid = "member-oauth-qa-1";
console.log(JSON.stringify({ keys: [jwk] }));
'
```

Put that one line in `MEMBER_OAUTH_JWKS`. The runtime refuses to boot when the cookie keys or the JWKS text contain `SUPABASE_JWT_SECRET`, `SUPABASE_SERVICE_ROLE_KEY`, or `NEXT_PUBLIC_SUPABASE_ANON_KEY`.

`MEMBER_OAUTH_CLIENTS` is a JSON array of one object. No `client_secret`.

```json
[{"client_id":"chatgpt-private","redirect_uris":["PASTE_THE_EXACT_URI_FROM_CHATGPT"]}]
```

`client_id` matches `[A-Za-z0-9._-]{1,128}`. One to eight `redirect_uris`. Each is an exact `https` URL, or loopback `http` on `127.0.0.1`, `localhost`, or `[::1]`.

Connect the app only after the QA preview is open and discovery returns the protected-resource document. Production stays disconnected.

## Release gates

Required before a production merge, a production deploy, a production migration, or a public MCP route.

1. Strategy `301ad04f-7502-45e7-9ee8-aa5868c420f7` has been read with a token that lives in `.env.local`, and any extra constraint is added here. The rejected production token stays unused. Today this gate is open. Receipt id: none.
2. The candidate is this branch, with `30f62edc` and `b8f387ff` as ancestors. Production SHA `f995356f` stays the live deployment until a separate production release. This gate is met by the branch. It is not a merge.
3. `npm run build` exits 0 with the attestation script still first, the payments marker unset, and `npm run test:payments-attestation` at 11 passed. Met on November 30, 2026, in the worktree.
4. `npx jest lib/memberApi` is 18 suites and 61 tests on an `npm ci` of this source. Met in the same run.
5. The founder has confirmed `ymdhsvuaixiwhlioiree` is free of production member rows and its ledger is an ancestor, or has created one fresh persistent data-less branch instead. The eight files, and the four assessment files when absent, are applied only there. Not done.
6. A token minted by the QA authorization server is rejected by QA PostgREST, Storage, Realtime, and Auth. The payments-host probe is not that observation. Not done.
7. A synthetic or volunteering member completes login, consent, and `/app/log/confirm/<previewId>` on the QA origin, and the member pages render. Not done.
8. `https://myfinediet.com/api/mcp` stays HTTP 401 `member_mcp_unavailable` with no `resource_metadata`. The QA origin advertises `resource_metadata` only while the private gate is open. Not observed on a deployed preview.
9. The ChatGPT app has one allowlisted client, an exact redirect, an empty secret, and no Supabase credential, and it points at the QA origin. Not done.
10. Production flags stay unset. Production env on `fine-diet-platform` is not edited by this QA.

## Rollback

Use this if a QA preview was turned on or the eight files were applied to the QA database. Production is unchanged by this package.

1. Vercel → QA project → Settings → Environment Variables → Preview. Unset `MEMBER_MCP_QA_TRANSPORT`, `MEMBER_API_V1_READS_ENABLED`, `MEMBER_API_V1_WRITES_ENABLED`, and `MEMBER_OAUTH_ENABLED`. Redeploy the preview. `/api/mcp` returns to the closed 401. Member routes return 404.
2. Revoke the pilot grant in the QA SQL editor: `select public.member_oauth_revoke_grant('<grant id>');` after `20261130051000` is applied.
3. Remove the client from `MEMBER_OAUTH_CLIENTS` and redeploy.
4. If `20261130052000` was applied, run the rollback comment at the top of that file, then reapply `20261130051000` when the previous acquire function is still required. If only `20261130051000` was applied, run the rollback comment at the top of that file.
5. If `20261130043000` was applied, `drop table public.member_oauth_records;`
6. Roll back `20261130033000` with the comment at the top of that file, then the earlier Member API files only when the preview and receipt rows can be deleted. Dropping those tables deletes uncommitted previews and idempotency receipts. It does not delete journal entries.
7. Redeploy the previous preview revision. Unsetting the flags does not sign members out.
8. Leave the payments project, its attestation, and `tssvlflebugqhtogqdfs` out of this rollback.

## Founder checklist

Do these in order. Stop at the first failed gate. Locations are the dashboard screens and files named here.

1. Leave the rejected Second Brain production token unused. When a bridge token is placed in `/Users/rashadtyler/code/fine-diet/.env.local` as `SECOND_BRAIN_API_KEY`, read `301ad04f-7502-45e7-9ee8-aa5868c420f7` with `scripts/bridge-client.mjs` and `get_generated_document`. Fold any extra constraint into the release gates. Strategy `607ba5a9-451e-4303-81f8-43ed7318f3b7` stays unread while the bridge returns 401. Receipt id from this session: none.
2. In the Supabase dashboard, open project `ymdhsvuaixiwhlioiree`. In Table Editor, confirm there are no production member rows. In the SQL Editor, run `select version from supabase_migrations.schema_migrations order by version;`. If that list is a prefix of `supabase/migrations` on this branch and the data is synthetic or empty, this is the QA database. If the ledger is not an ancestor, or the project holds production rows, leave the project untouched and create one persistent data-less branch from the dashboard. Do not choose Include data. Do not merge the branch. Do not use `pwbisepkdnbdqybcgpzc`, `tssvlflebugqhtogqdfs`, or `ikvkqpbwlpevqlshdkdz`.
3. In that selected project’s SQL Editor, apply missing files through `20261122031250`, then the four assessment files if absent, then the eight Member API files, one file at a time, in the order in this document. Source files are in the worktree `supabase/migrations/`.
4. The build on this candidate already exits 0 with the payments attestation still first. Re-run the commands in Build and CI if the source changes. Do not delete the attestation script. Do not set `PAYMENTS_QA_CREDENTIAL_ATTESTATION_REQUIRED` on the Member API project. Do not edit Vercel project `fine-diet-payments-qa-target`.
5. Vercel team `team_xrqp6Fqr3hd6L9dsLbzYYibn` → a preview project that is neither `fine-diet-platform` nor `fine-diet-payments-qa-target`. Settings → Environment Variables → Preview, scoped to this git branch. Set `NEXT_PUBLIC_SUPABASE_URL`, the anon key, and the service-role key from the QA project in step 2. Generate `MEMBER_OAUTH_COOKIE_KEYS` and `MEMBER_OAUTH_JWKS` with the commands in the ChatGPT section. Set `MEMBER_OAUTH_ISSUER` to `https://<qa-origin>/api/member/oauth` and `MEMBER_MCP_RESOURCE` to `https://<qa-origin>/api/mcp`. Leave the enable flags unset until step 7.
6. ChatGPT on the web → Apps or Plugins → Add → Create MCP app. Copy the redirect URI from the connection’s management page. Put one client in `MEMBER_OAUTH_CLIENTS` using that exact URI, client id `chatgpt-private` or another id matching the pattern above, and no client secret. Leave every Supabase token and key out of ChatGPT.
7. On that preview only, set `MEMBER_API_V1_READS_ENABLED`, `MEMBER_API_V1_WRITES_ENABLED`, `MEMBER_OAUTH_ENABLED`, and `MEMBER_MCP_QA_TRANSPORT` to the string `true`. Leave `MEMBER_MCP_GATED_TRANSPORT` unset. Redeploy the preview. Confirm `VERCEL_ENV` is `preview` and `VERCEL_PROJECT_ID` is the new project id.
8. Sign in as the synthetic user at `https://<qa-origin>/login`. Complete consent at `/member/oauth/consent` and confirmation at `/app/log/confirm/<previewId>`. Open `/app/log`, `/app/food/meals`, `/app/plans`, `/app/food/pantry`, and `/app/food/lists`.
9. Mint one access token at `https://<qa-origin>/api/member/oauth/token`. Run the containment curls against the QA host. Then check discovery: unauthenticated `GET https://<qa-origin>/api/mcp` returns HTTP 401 `invalid_token` and a `resource_metadata` URL, and `GET` of that URL returns the three scopes. `GET https://myfinediet.com/api/mcp` stays HTTP 401 `member_mcp_unavailable` with no `resource_metadata`. A Supabase JWT and an `sb_` key are rejected by both.
10. Accept the release gates in writing before any production merge, production deploy, production migration, or public MCP route. Until then, do not merge PR 237. If the preview has to come down, follow Rollback.
