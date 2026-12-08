import { ctaAttributes, ctaKeyForHref } from '@/lib/marketing/cta';

describe('CTA keys from destinations', () => {
  it.each([
    ['/assessments/gut-check/start', 'start_assessment'],
    ['/gut-check', 'start_assessment'],
    ['/buy/fd-program?price=annual', 'checkout'],
    ['/start/gut-reset', 'start_trial'],
    ['/programs/baseline', 'learn_more'],
    ['#waitlist', 'join_waitlist'],
    ['/journal-waitlist', 'join_waitlist'],
    ['https://partner.example/offer?email=jane@example.com', 'learn_more'],
  ])('%s is %s', (href, key) => {
    expect(ctaKeyForHref(href)).toBe(key);
  });

  it.each([[''], ['#'], [null], ['javascript:alert(1)'], ['mailto:hello@example.com']])('does not tag %p', (href) => {
    expect(ctaAttributes(href as string | null)).toEqual({});
  });

  it('uses an explicit key when given', () => {
    expect(ctaAttributes(null, 'checkout')).toEqual({ 'data-analytics-cta': 'checkout' });
  });
});
