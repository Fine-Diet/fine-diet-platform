# Fine Diet Campaign Funnel Factory V1

Status: founder-approved INTERNAL REVIEW implementation, NOT public launch or commercial activation.
Pilot: landingSlug=discover-your-nutrition-type; assessmentSlug=eating-typology.
Branch: feature/eating-typology-funnel-v1-review.

## Required customer flow
Variant A: existing assessment cover -> first question -> three-page results.
Variant B: modular campaign landing -> first question directly, skipping cover -> same results.
Post-result preference: app introduction; practitioner VSL/optional Q&A; or non-purchase/free resource.
The assessment result type must not determine clinical eligibility, lab tests or care need.
No real sends, payment, account-save or production data in private review.

## Core build requirements
1. Identity: distinct landingSlug and assessmentSlug, validated association, stable internal IDs, record revisions.
2. Marketing: author hero, process, benefits, philosophy, FAQ and final CTA with typed modules, mobile imagery and accessible controls; clear claims/clinical review.
3. Navigation: first-question CTA must resolve the registered, available assessment runner; existing cover retained as control.
4. Assessment: preserve V1.1 12 four-choice items, five descriptive tendencies plus mixed/unclear, independent Q11/Q12, three-page results, retake and missing/tie behavior.
5. Routing: app, care and free value independent from scoring; verified catalog/checkout/offer truth and never fabricated live video URLs or prices.
6. Email: nine reviewed drafts T0/E1-E3/A1-A2/C1-C3 with timing, subject, preview, body and CTA; transactional results access requires real secure delivery, not marketing opt-in.
7. Consent: marketing sequences require confirmed and current matching preference plus suppression checks at EVERY SEND; purchases exit sales nurture, trial separate from paid; debounce/idempotency, receipt reconciliation and unsubscribes.
8. Measurement: source and experiment version, visits, starts, completion, results, CTA, trial, verified paid conversion, revenue/contribution and retention without sensitive payloads.
9. QA: synthetic tests of seven outcomes, mobile, accessibility, authenticated preview, attribution, consent refusal, unsubscribes, purchase suppression, CTA URLs, preview no-writes and rollback.
10. Release: distinct clinical/founder, preview, CMS/question set, public catalog, SEO, email, commerce and production gates.

## Source of truth and module library
Style reference lib/moduleRegistry.ts and /style-guide/modules is NOT the runtime.
Public runtime is lib/modules/registry.ts plus components/modules/ModuleRenderer.tsx.
Current /lp/[assessmentSlug] is a CMS hero/outcomes/trust assessment landing, keyed by assessmentSlug, not a generic module builder.
Start Page admin owns /start offer pages only; Programs/Integrative Care have their own composition editors.
The /p/[pageKey] proof route currently uses JSON and is NOT a generalized, authenticated CMS marketing editor.
Do not claim this review implements full no-code creation. It uses actual modules and code-versioned JSON until the assessment-campaign page editor is generalized.

## How to create or edit the next funnel
1. Duplicate accepted Campaign & Offer Brief. Assign campaign ID, landingSlug, assessmentSlug, owned offer and approved copy.
2. Reuse existing assessment; clone the six-module composition from data/compositions/discover-your-nutrition-type.json; never clone scoring into the landing page.
3. Author headline, benefits, media, steps, FAQs, CTA. Validate each module against the registry schema.
4. Bind CTAs to first-question route, subject to assessment lifecycle/permissions; no dead public link.
5. Reuse approved email templates and consent rules; adapt copy separately; set no-send by default.
6. Save draft and preview via editor/admin SSR; noindex, no live public collection.
7. Review founder/clinical/systems scope; test with synthetic outcomes and devices; confirm published dependencies and verified paid flows.
8. Authorize release gates separately, publish versioned content with rollback and audit trail.
9. Compare A/B by result views, verified purchases and contribution; preserve prior copy/version and repeat one change at a time.

## Desired next-generation editor capability
Add dedicated Campaign Landing admin that exposes a landingSlug and assessmentSlug selector, uses existing ModuleContentPanel, module order/enable controls and shared runtime registry, can save/version/duplicate/archive drafts, preview guarded, and publish independently with validation and audit. Preserve all campaign-to-assessment links and historical attribution. Do NOT create a second scoring/assessment system.

## Review implementation source
- data/compositions/discover-your-nutrition-type.json
- pages/admin/funnels/eating-typology/index.tsx
- pages/admin/funnels/eating-typology/emails.tsx
- lib/marketing/eatingTypologyFunnelEmails.ts
- pages/admin/assessments/eating-typology/start.tsx (existing protected factory preview)

## Current blockers
Real public assessment activation is not approved; the preview is editor-only. Campaign editor is code-managed V1. VSL assets, verified checkout/trial URLs, email brand design, secure results-link delivery and n8n/Resend reconciliation remain separate tasks, not live.

References: docs/design/MODULE-REGISTRY-RECONCILIATION.md; docs/email/EMAIL-OPERATIONS.md; Campaign & Offer Brief Second Brain 1aa52252-8aef-4a75-8668-9727829d2c2b; assessment PR #257.
