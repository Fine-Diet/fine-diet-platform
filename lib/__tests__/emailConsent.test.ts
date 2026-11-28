import { createEmailConsentToken, hashEmailConsentToken, verifyEmailConsentToken } from '../emailConsent';

describe('email double opt-in tokens', () => {
  const priorSecret = process.env.EMAIL_MANAGEMENT_SECRET;
  beforeEach(() => { process.env.EMAIL_MANAGEMENT_SECRET = 'offline-test-secret'; });
  afterAll(() => {
    if (priorSecret === undefined) delete process.env.EMAIL_MANAGEMENT_SECRET;
    else process.env.EMAIL_MANAGEMENT_SECRET = priorSecret;
  });

  it('normalizes email and verifies a signed, expiring token', () => {
    const token = createEmailConsentToken({
      personId: 'person-1', email: ' FOUNDER@Example.com ', source: 'footer_newsletter',
      eventType: 'newsletter_signup', preferences: { productUpdates: true, nutritionInsights: false, programOffers: false, earlyAccess: false }, now: 1000,
    });
    const verified = verifyEmailConsentToken(token, 1001);
    expect(verified.ok).toBe(true);
    if (verified.ok) expect(verified.payload.email).toBe('founder@example.com');
    expect(verifyEmailConsentToken(token, 1000 + 48 * 60 * 60 * 1000).ok).toBe(false);
  });

  it('rejects token tampering and produces a stable replay key', () => {
    const token = createEmailConsentToken({
      personId: 'person-1', email: 'founder@example.com', source: 'footer_newsletter',
      eventType: 'newsletter_signup', preferences: { productUpdates: true, nutritionInsights: false, programOffers: false, earlyAccess: false }, now: 1000,
    });
    expect(verifyEmailConsentToken(`${token}x`).ok).toBe(false);
    expect(hashEmailConsentToken(token)).toBe(hashEmailConsentToken(token));
  });
});
