import { supabaseAdmin } from './supabaseServerClient';
import { hasMarketingConsent, type MarketingTopic } from './emailMarketingPolicy';
export { hasMarketingConsent } from './emailMarketingPolicy';
export type { MarketingTopic } from './emailMarketingPolicy';

/**
 * Shared default-deny check used immediately before any marketing delivery.
 * Transactional results, login, billing, and waitlist confirmations must not
 * call this helper.
 */
export async function isPersonEligibleForMarketing(
  personId: string,
  topic: MarketingTopic,
): Promise<boolean> {
  const [personResult, preferencesResult, subscriptionResult] = await Promise.all([
    supabaseAdmin
      .from('people')
      .select('email_marketing_opt_in, status, metadata')
      .eq('id', personId)
      .maybeSingle(),
    supabaseAdmin
      .from('email_preferences')
      .select('double_opt_in_confirmed_at, unsubscribe_all_at, product_updates, nutrition_insights, program_offers, early_access')
      .eq('person_id', personId)
      .maybeSingle(),
    supabaseAdmin
      .from('subscriptions')
      .select('id')
      .eq('person_id', personId)
      .eq('subscription_type', topic === 'productUpdates' ? 'product_updates' : 'email_marketing')
      .eq('is_active', true)
      .maybeSingle(),
  ]);

  if (personResult.error || preferencesResult.error || subscriptionResult.error) return false;
  const person = personResult.data;
  const preferences = preferencesResult.data;
  return hasMarketingConsent(person, preferences, Boolean(subscriptionResult.data), topic);
}
