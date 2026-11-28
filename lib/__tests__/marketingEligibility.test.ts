import { hasMarketingConsent } from '../emailMarketingPolicy';

const optedIn = {
  email_marketing_opt_in: true,
  status: 'marketing_only',
  metadata: {},
};
const confirmed = {
  double_opt_in_confirmed_at: '2026-11-01T00:00:00.000Z',
  unsubscribe_all_at: null,
  product_updates: true,
  nutrition_insights: true,
  program_offers: false,
  early_access: false,
};

describe('default-deny marketing eligibility', () => {
  it('allows only a confirmed, active, topic-selected recipient', () => {
    expect(hasMarketingConsent(optedIn, confirmed, true, 'nutritionInsights')).toBe(true);
    expect(hasMarketingConsent(optedIn, confirmed, true, 'programOffers')).toBe(false);
  });

  it('denies missing confirmation, unsubscribe, suppression, and inactive subscription', () => {
    expect(hasMarketingConsent(optedIn, { ...confirmed, double_opt_in_confirmed_at: null }, true, 'nutritionInsights')).toBe(false);
    expect(hasMarketingConsent(optedIn, { ...confirmed, unsubscribe_all_at: '2026-11-02T00:00:00.000Z' }, true, 'nutritionInsights')).toBe(false);
    expect(hasMarketingConsent({ ...optedIn, metadata: { emailSuppression: { reason: 'complained' } } }, confirmed, true, 'nutritionInsights')).toBe(false);
    expect(hasMarketingConsent(optedIn, confirmed, false, 'nutritionInsights')).toBe(false);
  });
});
