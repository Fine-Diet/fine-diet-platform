import { consumeMarketingLimit, marketingLimitBucketCount, resetMarketingLimitsForTests } from '@/lib/marketing/rateLimit';
import { checkPublicAcquisitionRateLimit, resetPublicAcquisitionRateLimitForTests } from '@/lib/security/publicAcquisition';

beforeEach(() => {
  resetMarketingLimitsForTests();
  resetPublicAcquisitionRateLimitForTests();
});

describe('marketing rate limiter', () => {
  it('limits per scope and identifier and resets after the window', () => {
    const now = 1_000_000;
    expect(consumeMarketingLimit('ip', 'a', 2, 60_000, now)).toBe(true);
    expect(consumeMarketingLimit('ip', 'a', 2, 60_000, now)).toBe(true);
    expect(consumeMarketingLimit('ip', 'a', 2, 60_000, now)).toBe(false);
    expect(consumeMarketingLimit('journey', 'a', 2, 60_000, now)).toBe(true);
    expect(consumeMarketingLimit('ip', 'a', 2, 60_000, now + 60_001)).toBe(true);
  });

  it('evicts the oldest bucket when full instead of refusing new keys', () => {
    for (let i = 0; i < 20_005; i += 1) {
      expect(consumeMarketingLimit('ip', `client-${i}`, 1, 60_000, 1)).toBe(true);
    }
    expect(marketingLimitBucketCount()).toBe(20_000);
  });

  it('never consumes the signup limiter', () => {
    const request = { headers: new Headers(), ip: '198.51.100.4' };
    for (let i = 0; i < 25_000; i += 1) consumeMarketingLimit('ip', `flood-${i}`, 1, 60_000);
    expect(checkPublicAcquisitionRateLimit(request, 'person@example.test').allowed).toBe(true);
  });
});
