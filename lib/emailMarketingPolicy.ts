import type { EmailTopicPreferences } from './emailConsent';

export type MarketingTopic = keyof EmailTopicPreferences;

export type MarketingPersonState = {
  email_marketing_opt_in: boolean;
  status: string;
  metadata: Record<string, unknown> | null;
};
export type MarketingPreferencesState = {
  double_opt_in_confirmed_at: string | null;
  unsubscribe_all_at: string | null;
  product_updates: boolean;
  nutrition_insights: boolean;
  program_offers: boolean;
  early_access: boolean;
};

export function hasMarketingConsent(
  person: MarketingPersonState | null,
  preferences: MarketingPreferencesState | null,
  hasActiveSubscription: boolean,
  topic: MarketingTopic,
): boolean {
  if (!person || !preferences || !hasActiveSubscription) return false;
  const topicColumn = {
    productUpdates: 'product_updates',
    nutritionInsights: 'nutrition_insights',
    programOffers: 'program_offers',
    earlyAccess: 'early_access',
  }[topic] as keyof MarketingPreferencesState;
  return person.email_marketing_opt_in === true &&
    person.status !== 'unsubscribed' && person.status !== 'blocked' &&
    !person.metadata?.emailSuppression &&
    preferences[topicColumn] === true &&
    Boolean(preferences.double_opt_in_confirmed_at) &&
    preferences.unsubscribe_all_at === null;
}
