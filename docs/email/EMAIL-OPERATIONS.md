# Fine Diet — Email Operations Guide

---

## 1. Purpose

This guide defines how Fine Diet emails are:

* **created**
* **triggered**
* **personalized**
* **sent**
* **managed**

It ensures consistency across:

* product updates
* marketing/nurture campaigns
* assessment emails
* transactional flows

---

## 2. System Architecture (How It Works)

Fine Diet email is built on **three layers**:

### Layer 1 — App (Source of Truth)

Responsible for:

* People (`people`)
* Subscriptions (`subscriptions`)
* Preferences (`email_preferences`)
* Events (`people_events`)
* Payload creation

### Layer 2 — n8n (Orchestration)

Responsible for:

* receiving webhook events
* routing by `event_type` / `kind`
* triggering sequences
* calling Resend

### Layer 3 — Resend (Delivery)

Responsible for:

* sending emails
* managing audiences
* handling unsubscribes (via links you generate)

---

## 3. Email Categories

All emails must fall into one of these:

### 1) Product / Platform Updates

* feature launches
* system updates
* account-related information

**Audience:** `product_updates = true`
**Source:** footer, account activity

---

### 2) Marketing / Fine Print (Nurture)

* nutrition insights
* educational content
* early access offers
* campaigns

**Audience:**

* `nutrition_insights = true`
* `program_offers = true`
* `early_access = true`

**Sources:**

* home Fine Print module
* Fine Print landing page
* checkout / onboarding opt-ins

---

### 3) Waitlist

* program waitlist confirmations
* early program access

**Audience:** waitlist segment (currently "General" audience in Resend)

---

### 4) Assessment Emails

* results
* method emails
* follow-up sequences

**Triggered by:** assessment completion
**System:** webhook + outbox + n8n

---

### 5) Transactional

* login / account emails
* system notifications

**Rule:** never mixed with marketing content

---

## 4. Where Emails Are Built

### Current State

| Layer  | Responsibility       |
| ------ | -------------------- |
| App    | Data + payload       |
| n8n    | Routing + triggering |
| Resend | Template + send      |

### Recommended Practice

* Templates live in **Resend**
* Logic lives in **n8n**
* Data originates in **app**

---

## 5. Trigger Types

### Event-driven (primary)

Triggered from:

* `/api/people/newsletter`
* `/api/assessments/email-capture`
* waitlist endpoints

Examples:

* `newsletter_signup`
* `fine_print_signup`
* `waitlist_join`
* `assessment_result_ready`

---

### Manual / Campaign

* triggered manually via n8n or Resend
* uses segments / audiences

---

## 6. Merge Field Guide

### A. Core Contact Fields (always safe)

| Field            | Description                        |
| ---------------- | ---------------------------------- |
| `first_name`     | Person first name                  |
| `last_name`      | Person last name                   |
| `email`          | Email address                      |
| `status`         | marketing_only / subscribed / etc. |
| `primary_source` | first acquisition source           |
| `last_source`    | most recent source                 |
| `utm_source`     | attribution                        |
| `utm_medium`     | attribution                        |
| `utm_campaign`   | attribution                        |

---

### B. Preference Fields (segmentation + compliance)

| Field                | Description                  |
| -------------------- | ---------------------------- |
| `product_updates`    | opted into product emails    |
| `nutrition_insights` | opted into insights          |
| `program_offers`     | opted into offers            |
| `early_access`       | opted into early releases    |
| `unsubscribe_all_at` | global unsubscribe timestamp |
| `unsubscribe_url`    | signed unsubscribe link      |

---

### C. Assessment Fields (contextual only)

| Field                | Description       |
| -------------------- | ----------------- |
| `submission_id`      | assessment record |
| `assessment_type`    | type of test      |
| `assessment_version` | version           |
| `session_id`         | session           |
| `levelId`            | result level      |
| `resultsVersion`     | results config    |
| `email_type`         | result / method   |

---

## 7. Personalization Rules

* Always fallback safely:

  * `"Hey {{first_name | 'there'}}"`
* Never assume fields exist
* Never expose internal IDs in email body
* Only use assessment fields in assessment emails

---

## 8. Unsubscribe & Compliance

### Required in ALL emails

* unsubscribe link
* company identification
* reason for receiving email

### Implementation

* use `buildUnsubscribeUrl()` from `lib/emailLinks.ts`
* route: `/unsubscribe?t=<token>`

### Behavior

* sets `unsubscribe_all_at`
* disables `email_marketing`
* logs `unsubscribed` event in `people_events`

---

## 9. Sending Rules

### Do NOT:

* send marketing to product-only users
* send without unsubscribe link
* mix transactional and marketing content

### Do:

* segment by preference
* respect unsubscribe immediately
* log every send event (via n8n if applicable)

---

## 10. Sequence Design

### Fine Print (example)

1. Welcome email
2. Education email
3. Insight email
4. Soft offer

### Product Updates

* periodic updates only
* no heavy promotional content

### Waitlist

* confirmation
* reminder
* early access notification

---

## 11. n8n Responsibilities

Each workflow should:

* read `kind` or `event_type`
* route cleanly
* send to correct audience
* optionally trigger sequence

Never:

* hardcode logic that belongs in app
* duplicate preference logic

---

## 12. Resend Responsibilities

* store audiences
* send emails
* apply templates
* handle delivery

Not responsible for:

* business logic
* segmentation logic (beyond audiences)

---

## 13. Deployment Checklist (Before Sending Emails)

* [ ] unsubscribe link included
* [ ] correct audience selected
* [ ] merge fields tested
* [ ] test email sent
* [ ] preferences respected
* [ ] no test emails in audience

---

## 14. Future Enhancements

### Near-term

* preference management page
* topic-level opt-out
* double opt-in

### Mid-term

* unified template library
* campaign analytics dashboard
* sequence builder in n8n

---

## 15. Guiding Principle

> One contact. One system. Clear intent. Full control.

Everything should map back to:

* **who the user is**
* **why they opted in**
* **what they agreed to receive**

## 16. Source Hardening (Unreleased)

The isolated source-only email hardening patch adds:

* Turnstile Siteverify with action/hostname checks and bounded signup requests.
* Default-deny marketing enrollment with an expiring, one-use confirmation link.
* Campaign-time confirmation, topic, subscription, unsubscribe, and suppression checks.
* Verified Resend bounce/complaint suppression and a narrowly scoped DOI outbox processor.

Required runtime configuration before production use:

* `TURNSTILE_SECRET_KEY`
* `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
* `TURNSTILE_ALLOWED_HOSTNAMES` (comma-separated exact hostnames)
* `EMAIL_MANAGEMENT_SECRET` (long random secret for signed consent links)
* `ACQUISITION_EDGE_SECRET` (private shared secret injected by the
  trusted edge as `x-fd-edge-auth`; required in production for newsletter,
  waitlist, legacy waitlist, and assessment email-capture requests)

Optional sender separation settings are `RESEND_MARKETING_FROM`, `RESEND_MARKETING_REPLY_TO`,
`RESEND_TRANSACTIONAL_FROM`, and `RESEND_TRANSACTIONAL_REPLY_TO`. If absent, current
sender addresses remain in use. No DNS or provider changes are implied by these settings.
This source patch is not deployed; production configuration and sending remain separately
controlled and require explicit authorization. The rate limiter is process-local defense
in depth. The trusted edge must strip any client-supplied `x-fd-edge-auth` and
`cf-connecting-ip`, inject the secret, and overwrite the IP header from its
authenticated client connection. The application does not trust `x-real-ip` or
`x-forwarded-for`; without a platform-attested IP, only the bounded per-email
bucket applies. Configure a distributed edge/shared-store limit and block direct
origin access before production use. Missing edge secret fails closed with 503;
the required secret and edge behavior have not been configured or verified here.

Waitlist events are not sent to n8n unless the shared `programOffers` eligibility
check passes and `N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED=true` is explicitly
configured. That setting is an operator attestation that the hosted workflow checks
current persisted consent and suppression immediately before any marketing send. The
source also rechecks consent in the webhook emitter immediately before network I/O.
No hosted n8n workflow export has been reviewed, so leave the setting unset and this
dispatch remains fail-closed. Transactional assessment capture remains a separate
event path.

The unapplied migration `20261108070157_email_security_atomicity.sql` adds guarded
consent/suppression RPCs and a database trigger that preserves existing suppression
metadata. Application code expects that migration to be applied before deployment;
no hosted database was changed as part of this source task.

### R3 correction notes

The follow-up migration `20261109090000_email_security_r3_atomicity.sql` is
also unapplied and must be reviewed against a current hosted schema before any
rollout. It makes unsubscribe one transaction, invalidates pending DOI state,
and adds a transactionally inserted confirmation notification to the existing
`webhook_outbox`. It also adds DOI provider first-attempt tracking so unknown
provider outcomes are not retried outside a 23-hour safety window.

Confirmation notifications are delivered by the protected communications
outbox route. The worker uses guarded claims, bounded attempts, and a stable
`deliveryId`/`Idempotency-Key`; hosted n8n consumers must durably deduplicate
that key before triggering follow-on messages. A timeout or database failure
after a consumer accepts a notification can cause a retry, so at-least-once
delivery remains the contract.

The local assessment dispatcher requires `N8N_EMAIL_CAPTURE_WEBHOOK_TOKEN` as a
server-only Bearer credential in addition to `CRON_SECRET` and
`N8N_WEBHOOK_URL`. The paired n8n Webhook node must be configured for Header
authentication with `Authorization: Bearer <same token>` in a separately
authorized Gate 1 operation. This source contract does not configure or verify
hosted n8n credentials or publish a workflow.

Both public acquisition bodies and Resend webhook bodies are now consumed as
streams and cancelled once their byte limit is exceeded. The process-local
rate limiter still does not provide a distributed quota. Production must have
edge-authenticated ingress, direct-origin protection, and edge/shared-store
rate limits. Existing verification of hosted edge rules, n8n workflow content,
Resend account state, DNS records, and sender setup remains a launch gate.

No hosted migration, provider activation, DNS/edge/workflow change, live send,
paid upgrade, or mailbox license is included in R3.

### R4 source-only corrections

The unsubscribe endpoint now uses bounded streaming JSON parsing (8 KiB) and rejects
confirmation tokens over 4 KiB. Stale DOI rows with no `provider_first_attempt_at`
are marked failed for operator review; the worker does not resend an outcome whose
idempotency window cannot be established. The R3 migration replaces only a named,
single-column event-type check after validating its expected deparsed form, leaving
other `people_events` checks intact. RLS and both confirmation/unsubscribe lock orders
are covered by disposable PostgreSQL 17 tests. These source changes do not apply the
migrations or verify any hosted schema/workflow.
