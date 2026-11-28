import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  upsertPerson,
} from '@/lib/peopleService';
import { beginEmailConsent } from '@/lib/emailConsentService';
import { hasAnyEmailTopic, normalizeEmailTopicPreferences } from '@/lib/emailConsent';
import { checkPublicAcquisitionRateLimit, isTrustedAcquisitionIngress, readBoundedJson, verifyTurnstileToken } from '@/lib/security/publicAcquisition';

// ============================================================================
// Validation schema
// ============================================================================

const newsletterSchema = z.object({
  email: z.string().email('Invalid email address'),
  firstName: z.string().optional().nullable(),
  lastName: z.string().optional().nullable(),

  /**
   * Where the opt-in originated.
   * Records the signup origin. Consent topics are taken only from explicit
   * preferences and activated after the confirmation link is used.
   * Defaults to 'footer_newsletter' for callers that identify no source.
   */
  source: z
    .enum([
      'footer_newsletter',
      'home_fine_print',
      'landing_the_fine_print',
      'checkout_opt_in',
      'journal_onboarding_opt_in',
    ])
    .default('footer_newsletter'),

  /**
   * Explicit intent override.
   * 'product_updates' → platform/company comms (footer-style)
   * 'nurture_marketing' → nutrition insights, nurture content, offers
   * When absent, intent is inferred from `source`.
   */
  intent: z.enum(['product_updates', 'nurture_marketing']).optional(),

  /**
   * Explicit per-topic preference overrides.
   * When absent, all topics default to false.
   */
  preferences: z
    .object({
      productUpdates: z.boolean().optional(),
      nutritionInsights: z.boolean().optional(),
      programOffers: z.boolean().optional(),
      earlyAccess: z.boolean().optional(),
    })
    .optional(),
  consentAccepted: z.boolean().optional(),
  turnstileToken: z.string().max(2048).optional(),

  // Attribution
  utmSource: z.string().optional().nullable(),
  utmMedium: z.string().optional().nullable(),
  utmCampaign: z.string().optional().nullable(),
});

type NewsletterData = z.infer<typeof newsletterSchema>;

// ============================================================================
// Source → subscription + preference mapping
// ============================================================================

interface SourceConfig {
  resolvedPrefs: {
    productUpdates: boolean;
    nutritionInsights: boolean;
    programOffers: boolean;
    earlyAccess: boolean;
  };
  eventType: 'newsletter_signup' | 'fine_print_signup';
}

function resolveSourceConfig(data: NewsletterData): SourceConfig {
  const { source, intent, preferences } = data;

  const isNurture =
    intent === 'nurture_marketing' ||
    source === 'home_fine_print' ||
    source === 'landing_the_fine_print';

  // Signup origin does not imply a marketing subscription.
  // No topic is enabled by default. A visitor must explicitly select topics.
  const resolvedPrefs = {
    productUpdates: preferences?.productUpdates ?? false,
    nutritionInsights: preferences?.nutritionInsights ?? false,
    programOffers: preferences?.programOffers ?? false,
    earlyAccess: preferences?.earlyAccess ?? false,
  };

  const eventType: 'newsletter_signup' | 'fine_print_signup' = isNurture ? 'fine_print_signup' : 'newsletter_signup';

  return { resolvedPrefs, eventType };
}

// ============================================================================
// Route handler
// ============================================================================

/**
 * POST /api/people/newsletter
 *
 * Unified newsletter / marketing opt-in handler.
 *
 * Every marketing topic must be explicit and confirmed through double opt-in.
 *
 * Legacy callers without consent and challenge proof are rejected.
 */
export async function POST(request: NextRequest) {
  try {
    const ingress = isTrustedAcquisitionIngress(request.headers);
    if (!ingress.ok) {
      return NextResponse.json({ error: 'Secure signup is temporarily unavailable.' }, { status: ingress.reason === 'not_configured' ? 503 : 403 });
    }
    const body = await readBoundedJson(request);
    if (!body.ok) {
      return NextResponse.json({ error: body.reason === 'too_large' ? 'Request too large.' : 'Invalid JSON body.' }, { status: 400 });
    }
    const validationResult = newsletterSchema.safeParse(body.value);

    if (!validationResult.success) {
      return NextResponse.json(
        { error: 'Invalid payload', details: validationResult.error.issues },
        { status: 400 },
      );
    }

    const data: NewsletterData = validationResult.data;
    const { resolvedPrefs, eventType } = resolveSourceConfig(data);
    if (data.consentAccepted !== true || !hasAnyEmailTopic(normalizeEmailTopicPreferences(resolvedPrefs))) {
      return NextResponse.json({ error: 'Select at least one email topic and confirm your consent.' }, { status: 400 });
    }

    const limit = checkPublicAcquisitionRateLimit(request, data.email, Date.now(), true);
    if (!limit.allowed) {
      return NextResponse.json({ error: 'Too many signup attempts. Please try again shortly.' }, {
        status: 429,
        headers: { 'Retry-After': String(limit.retryAfterSeconds) },
      });
    }

    const challenge = await verifyTurnstileToken(data.turnstileToken, 'email_newsletter');
    if (!challenge.ok) {
      const status = challenge.reason === 'not_configured' || challenge.reason === 'unavailable' ? 503 : 400;
      return NextResponse.json({ error: status === 503 ? 'Secure signup is temporarily unavailable.' : 'Please complete the security check.' }, { status });
    }

    // Creating a People record does not grant email consent. The service
    // defaults new records to marketing opt-out; confirmation activates later.
    const person = await upsertPerson({
      email: data.email,
      firstName: data.firstName || null,
      lastName: data.lastName || null,
      status: 'marketing_only',
      source: data.source,
      utmSource: data.utmSource || null,
      utmMedium: data.utmMedium || null,
      utmCampaign: data.utmCampaign || null,
    });

    const consentResult = await beginEmailConsent({
      personId: person.id,
      email: person.email,
      source: data.source,
      eventType,
      preferences: resolvedPrefs,
    });

    return NextResponse.json({ ok: true, confirmationRequired: consentResult.queued }, { status: 200 });
  } catch (error) {
    console.error('Newsletter API error:', error);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
