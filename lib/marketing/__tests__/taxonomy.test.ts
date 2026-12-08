import { classifyAcquisition, classifyRoute, categorizeReferrer, isAutomatedUserAgent } from '@/lib/marketing/taxonomy';

describe('classifyRoute', () => {
  it.each([
    ['/', 'home', null],
    ['/home', 'home', null],
    ['/start', 'start', null],
    ['/start/gut-reset', 'start', 'gut-reset'],
    ['/start/Gut-Reset/', 'start', 'gut-reset'],
    ['/assessments/gut-check', 'assessment', null],
    ['/lp/gut-check', 'assessment', null],
    ['/programs/series-a', 'programs', null],
    ['/shop', 'shop', null],
    ['/privacy', 'other_public', null],
  ])('%s is %s', (path, routeKey, landingSlug) => {
    expect(classifyRoute(path)).toEqual({ routeKey, landingSlug, probe: false });
  });

  it.each([
    '/admin/commercial', '/app/log', '/partner/x', '/dev/tool', '/results/abc', '/gut-pattern-breakdown',
    '/account', '/journal', '/login', '/checkout/success', '/buy/offer', '/api/analytics/events',
    'https://evil.example/start', '//evil.example/start', 'start', '', '/'.padEnd(600, 'a'),
  ])('%s is never measured', (path) => {
    expect(classifyRoute(path)).toBeNull();
  });

  it('drops the query and fragment and keeps only the probe flag', () => {
    expect(classifyRoute('/start/gut-reset?email=a@b.co&utm_campaign=x#frag')).toEqual({ routeKey: 'start', landingSlug: 'gut-reset', probe: false });
    expect(classifyRoute('/?fd_probe=1')).toEqual({ routeKey: 'home', landingSlug: null, probe: true });
  });

  it('refuses a landing slug that is not a plain token', () => {
    expect(classifyRoute('/start/a%40b.co')?.landingSlug).toBeNull();
    expect(classifyRoute('/start/x/y')?.landingSlug).toBeNull();
  });
});

describe('classifyAcquisition', () => {
  const site = 'finediet.com';
  it('uses UTM medium first, then the referrer category', () => {
    expect(classifyAcquisition({ utmMedium: 'cpc', referrerHost: 'google.com', siteHost: site }).source).toBe('paid');
    expect(classifyAcquisition({ utmMedium: 'email', siteHost: site }).source).toBe('email');
    expect(classifyAcquisition({ referrerHost: 'www.google.com', siteHost: site }).source).toBe('organic');
    expect(classifyAcquisition({ referrerHost: 'l.instagram.com', siteHost: site }).source).toBe('social');
    expect(classifyAcquisition({ referrerHost: null, siteHost: site }).source).toBe('direct');
    expect(classifyAcquisition({ referrerHost: 'www.finediet.com', siteHost: site }).source).toBe('direct');
    expect(classifyAcquisition({ referrerHost: 'someblog.example', siteHost: site }).source).toBe('referral');
    expect(classifyAcquisition({ utmMedium: 'weird value with spaces', siteHost: site }).source).toBe('direct');
    expect(classifyAcquisition({ utmMedium: 'banner', siteHost: site }).source).toBe('unknown');
  });

  it('marks AI assistants as the ai_agent channel', () => {
    expect(classifyAcquisition({ referrerHost: 'chatgpt.com', siteHost: site })).toMatchObject({ channel: 'ai_agent', referrerCategory: 'ai_agent' });
  });

  it('stores a registered campaign key and reduces anything else to unregistered', () => {
    expect(classifyAcquisition({ utmCampaign: 'FD-Staging-Proof', siteHost: site, environment: 'preview' }).campaignKey).toBe('fd-staging-proof');
    expect(classifyAcquisition({ utmCampaign: 'fd-staging-proof', siteHost: site, environment: 'production' }).campaignKey).toBe('unregistered');
    expect(classifyAcquisition({ utmCampaign: 'spring', siteHost: site, environment: 'preview' }).campaignKey).toBe('unregistered');
    expect(classifyAcquisition({ utmCampaign: 'jane.doe@example.com', siteHost: site }).campaignKey).toBe('unregistered');
    expect(classifyAcquisition({ siteHost: site }).campaignKey).toBeNull();
  });

  it('classifies webmail and Google AI hosts before generic search', () => {
    expect(categorizeReferrer('mail.google.com', site)).toBe('email');
    expect(categorizeReferrer('outlook.live.com', site)).toBe('email');
    expect(categorizeReferrer('gemini.google.com', site)).toBe('ai_agent');
    expect(categorizeReferrer('www.google.com', site)).toBe('search');
  });

  it('reduces malformed referrer hosts to other', () => {
    expect(categorizeReferrer('user:pass@host', site)).toBe('other');
    expect(categorizeReferrer('', site)).toBe('none');
  });
});

describe('isAutomatedUserAgent', () => {
  it('drops crawlers, scripts and missing agents', () => {
    expect(isAutomatedUserAgent(null)).toBe(true);
    expect(isAutomatedUserAgent('Googlebot/2.1')).toBe(true);
    expect(isAutomatedUserAgent('curl/8.4.0')).toBe(true);
    expect(isAutomatedUserAgent('Mozilla/5.0 (Macintosh) HeadlessChrome/120')).toBe(true);
    expect(isAutomatedUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Safari/605.1.15')).toBe(false);
  });
});
