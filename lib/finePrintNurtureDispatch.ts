import { emitN8nWebhook } from './peopleService';
import { supabaseAdmin } from './supabaseServerClient';
import { isPersonEligibleForMarketing } from './marketingEligibility';

type FinePrintPayload = {
  personId: string;
  person: Record<string, unknown>;
  preferences: {
    productUpdates: boolean;
    nutritionInsights: boolean;
    programOffers: boolean;
    earlyAccess: boolean;
  };
  event: Record<string, unknown>;
  context: Record<string, unknown>;
};

/**
 * The admin import can request a nurture, but only a confirmed, current
 * program-offers consent may cross the marketing webhook boundary. The
 * downstream n8n send still needs its own execution-time suppression check.
 */
export async function dispatchFinePrintNurtureIfConsented(payload: FinePrintPayload): Promise<boolean> {
  if (process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED !== 'true') return false;
  if (!await isPersonEligibleForMarketing(payload.personId, 'programOffers')) return false;

  const { data: preferences, error } = await supabaseAdmin
    .from('email_preferences')
    .select('double_opt_in_confirmed_at, unsubscribe_all_at, program_offers')
    .eq('person_id', payload.personId)
    .maybeSingle();
  if (
    error || !preferences || preferences.program_offers !== true ||
    !preferences.double_opt_in_confirmed_at || preferences.unsubscribe_all_at
  ) return false;

  const { data: subscription, error: subscriptionError } = await supabaseAdmin
    .from('subscriptions')
    .select('subscription_type, program_slug, is_active')
    .eq('person_id', payload.personId)
    .eq('subscription_type', 'email_marketing')
    .eq('is_active', true)
    .maybeSingle();
  if (subscriptionError || !subscription || subscription.is_active !== true) return false;

  return emitN8nWebhook({
    kind: 'fine_print_signup',
    ...payload,
    subscriptions: [{
      subscription_type: subscription.subscription_type,
      program_slug: subscription.program_slug ?? null,
      is_active: subscription.is_active,
    }],
    marketingConsent: {
      topic: 'programOffers',
      confirmed: true,
      confirmedAt: preferences.double_opt_in_confirmed_at,
    },
  }, {
    beforeSend: async () =>
      process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED === 'true' &&
      await isPersonEligibleForMarketing(payload.personId, 'programOffers'),
  });
}
