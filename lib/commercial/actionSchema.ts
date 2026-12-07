import { z } from 'zod';

const category = z.enum([
  'Nutrition OS',
  'Integrative Care',
  'Innovative Care',
  'Media & Sponsorships',
  'Affiliate, Commerce & Partnerships',
]);

const acceptance = z.enum(['draft', 'under_review', 'accepted', 'rejected']);
const deployment = z.enum(['not_deployed', 'submitted', 'verified_available', 'withdrawn']);
const onboarding = z.enum([
  'invited',
  'applied',
  'in_review',
  'approved',
  'onboarding',
  'active',
  'paused',
  'terminated',
]);

const measuredMetric = z.enum([
  'checkout_completion',
  'renewal_rate',
  'collected_cash_cents',
  'refund_rate',
  'practitioner_replacement_cents',
]);

const kpiTarget = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    comparator: z.enum(['between', 'at_least', 'below']),
    low: z.number().nullable(),
    high: z.number().nullable(),
    unit: z.enum(['ratio', 'count', 'usd']),
    metric: measuredMetric.optional(),
  })
  .strict();

const dayKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const syntheticSession = z.string().regex(/^synthetic_cs_[a-z0-9-]{1,48}$/);
const acquisitionSource = z.enum(['organic', 'direct', 'email', 'social', 'affiliate', 'unknown']);
const accessChannel = z.enum(['web', 'native', 'ai_agent', 'unknown']);

const packageKey = z.string().regex(/^(entitlement|offer):[a-z0-9][a-z0-9_-]{0,80}$/);

export const commercialActionSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('create_offer'),
      name: z.string(),
      category,
      cmsOfferKey: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('add_price_version'),
      offerId: z.string().min(1),
      name: z.string(),
      interval: z.enum(['annual', 'quarterly', 'monthly_held', 'one_time', 'package']),
      amountCents: z.number().int().nonnegative(),
      trialDays: z.number().int().nonnegative(),
      packageKeys: z.array(packageKey).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('record_governed_cost'),
      kind: z.enum(['processing', 'delivery', 'trial', 'overhead', 'practitioner_replacement']),
      amountCents: z.number().int().nonnegative(),
      note: z.string().min(1),
      effectiveOn: dayKey.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('recruit_partner'),
      displayName: z.string().min(1),
      kind: z.enum(['person', 'organization']),
      partnership: z.enum(['affiliate', 'non_commission']),
    })
    .strict(),
  z
    .object({
      type: z.literal('assign_partner'),
      partnerId: z.string().min(1),
      offerKey: z.string().min(1),
    })
    .strict(),
  z
    .object({
      type: z.literal('record_checkout_fact'),
      sessionId: syntheticSession,
      eventType: z.enum(['checkout_started', 'checkout_completed', 'checkout_failed']),
      occurredAt: z.string().min(1),
      offerKey: z.string().min(1),
      acquisitionSource,
      accessChannel,
      placement: z.string().min(1).nullable(),
      journey: z.enum(['direct', 'assisted', 'unknown']),
    })
    .strict(),
  z
    .object({
      type: z.literal('record_amount_fact'),
      stripeObjectId: z.string().regex(/^synthetic_(ch|re|dp)_[a-z0-9-]{1,48}$/),
      checkoutSessionId: syntheticSession,
      kind: z.enum(['charge', 'refund', 'dispute']),
      amountCents: z.number().int().positive(),
      occurredAt: z.string().min(1),
    })
    .strict(),
  z
    .object({
      type: z.literal('record_renewal_fact'),
      offerKey: z.string().min(1),
      termStartedAt: z.string().min(1),
      renewed: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal('record_page_view'),
      route: z.string().min(1),
      occurredAt: z.string().min(1),
      acquisitionSource,
      accessChannel,
    })
    .strict(),
  z
    .object({
      type: z.literal('record_landing'),
      route: z.string().min(1),
      offerKey: z.string().min(1),
      classification: z.enum(['issue-led', 'offer-led', 'product-for-prospects', 'resource', 'program']),
      objective: z.enum(['assessment', 'trial', 'enrollment', 'waitlist', 'resource']),
    })
    .strict(),
  z
    .object({
      type: z.literal('record_assessment_observation'),
      occurredAt: z.string().min(1),
      status: z.enum(['completed', 'abandoned']),
      questionIndex: z.number().int().nonnegative().nullable(),
    })
    .strict(),
  z.object({ type: z.literal('set_acceptance'), offerId: z.string().min(1), acceptance }).strict(),
  z
    .object({
      type: z.literal('record_deployment'),
      offerId: z.string().min(1),
      deployment,
      channelAvailable: z.boolean(),
      waitlistOnly: z.boolean(),
      note: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal('set_kpi_targets'),
      offerId: z.string().min(1),
      targets: z.array(kpiTarget),
    })
    .strict(),
  z.object({ type: z.literal('set_onboarding'), partnerId: z.string().min(1), onboarding }).strict(),
  z
    .object({
      type: z.literal('add_agreement_version'),
      partnerId: z.string().min(1),
      title: z.string(),
      body: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal('record_signoff'),
      agreementVersionId: z.string().min(1),
      documentSha256: z.string(),
    })
    .strict(),
  z.object({ type: z.literal('add_resource'), partnerId: z.string().min(1), title: z.string() }).strict(),
  z.object({ type: z.literal('activate_live_price'), offerId: z.string().min(1) }).strict(),
  z.object({ type: z.literal('send_partner_message'), partnerId: z.string().min(1), template: z.string() }).strict(),
  z.object({ type: z.literal('execute_payout'), partnerId: z.string().min(1) }).strict(),
]);

export type CommercialAction = z.infer<typeof commercialActionSchema>;

export type CommercialActorRole = 'user' | 'editor' | 'admin' | 'staff' | 'coach';

/** The signed-in session. Request JSON cannot supply this. */
export interface CommercialActor {
  id: string;
  role: CommercialActorRole;
}

const ROLES = new Set<CommercialActorRole>(['user', 'editor', 'admin', 'staff', 'coach']);

export function isCommercialActor(value: CommercialActor | undefined): value is CommercialActor {
  return Boolean(value && value.id.trim() && ROLES.has(value.role));
}

export function parseCommercialAction(
  input: unknown,
): { ok: true; action: CommercialAction } | { ok: false; code: 'ACTION_INVALID'; message: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {
      ok: false,
      code: 'ACTION_INVALID',
      message: 'The commercial action must be an object. Nothing was written.',
    };
  }
  const source: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (key === 'actor' || key === 'actorId') continue;
    source[key] = value;
  }
  const parsed = commercialActionSchema.safeParse(source);
  if (!parsed.success) {
    return {
      ok: false,
      code: 'ACTION_INVALID',
      message: 'The commercial action did not match a known shape. Nothing was written.',
    };
  }
  return { ok: true, action: parsed.data };
}
