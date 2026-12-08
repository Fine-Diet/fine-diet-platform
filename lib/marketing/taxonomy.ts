/**
 * Coarse public-route and acquisition categories for consented measurement.
 * Everything a client sends is reduced to these enums before storage; raw
 * paths, queries, referrers and UTM text are never persisted.
 */

export const ROUTE_KEYS = ['home', 'start', 'assessment', 'programs', 'shop', 'other_public'] as const;
export type RouteKey = (typeof ROUTE_KEYS)[number];

export const SOURCES = ['organic', 'direct', 'email', 'social', 'affiliate', 'referral', 'paid', 'unknown'] as const;
export type MarketingSource = (typeof SOURCES)[number];

export const CHANNELS = ['web', 'native', 'ai_agent', 'unknown'] as const;
export type MarketingChannel = (typeof CHANNELS)[number];

export const REFERRER_CATEGORIES = ['none', 'internal', 'search', 'social', 'email', 'ai_agent', 'other'] as const;
export type ReferrerCategory = (typeof REFERRER_CATEGORIES)[number];

export const CTA_KEYS = ['start_trial', 'start_assessment', 'checkout', 'join_waitlist', 'newsletter', 'learn_more'] as const;
export type CtaKey = (typeof CTA_KEYS)[number];

/**
 * Campaign keys must be registered here before they are stored. Anything else
 * is recorded as no campaign, so free text (and any PII typed into a UTM
 * parameter) never reaches the database.
 */
export const CAMPAIGN_KEYS: readonly string[] = [];

export interface RouteClassification {
  routeKey: RouteKey;
  landingSlug: string | null;
  probe: boolean;
}

const LANDING_SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;

const EXCLUDED_PREFIXES = [
  '/admin',
  '/app',
  '/partner',
  '/dev',
  '/api',
  '/results',
  '/gut-pattern-breakdown',
  '/account',
  '/member',
  '/journal',
  '/login',
  '/signup',
  '/create-account',
  '/checkout',
  '/buy',
  '/upgrade',
  '/unsubscribe',
  '/style-guide',
  '/button-demo',
  '/component-test',
  '/typography-test',
  '/_next',
];

function matchesPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * Classifies a same-origin path. Returns null for routes that are never
 * measured: signed-in, admin, partner, results, auth, checkout and dev surfaces.
 */
export function classifyRoute(rawPath: string): RouteClassification | null {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.length > 512 || !rawPath.startsWith('/') || rawPath.startsWith('//')) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(rawPath, 'https://measure.invalid');
  } catch {
    return null;
  }
  if (url.origin !== 'https://measure.invalid') return null;
  const pathname = url.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const probe = url.searchParams.get('fd_probe') === '1';

  if (EXCLUDED_PREFIXES.some((prefix) => matchesPrefix(pathname, prefix))) return null;

  if (pathname === '/' || pathname === '/home') return { routeKey: 'home', landingSlug: null, probe };
  if (pathname === '/start') return { routeKey: 'start', landingSlug: null, probe };
  if (pathname.startsWith('/start/')) {
    const slug = pathname.slice('/start/'.length);
    return { routeKey: 'start', landingSlug: LANDING_SLUG.test(slug) ? slug : null, probe };
  }
  if (matchesPrefix(pathname, '/assessments') || matchesPrefix(pathname, '/gut-check') || matchesPrefix(pathname, '/lp')) {
    return { routeKey: 'assessment', landingSlug: null, probe };
  }
  if (matchesPrefix(pathname, '/programs')) return { routeKey: 'programs', landingSlug: null, probe };
  if (matchesPrefix(pathname, '/shop') || matchesPrefix(pathname, '/integrative-care')) {
    return { routeKey: 'shop', landingSlug: null, probe };
  }
  return { routeKey: 'other_public', landingSlug: null, probe };
}

const SEARCH_HOSTS = /(^|\.)(google|bing|duckduckgo|yahoo|ecosia|baidu|yandex|brave)\.[a-z.]+$/;
const SOCIAL_HOSTS = /(^|\.)(facebook|instagram|t\.co|twitter|x|linkedin|pinterest|reddit|tiktok|youtube|threads|lnkd\.in)(\.[a-z.]+)?$/;
const EMAIL_HOSTS = /(^|\.)(mail\.google|outlook\.live|mail\.yahoo|outlook\.office)\.[a-z.]+$/;
const AI_HOSTS = /(^|\.)(chatgpt|openai|perplexity|claude|gemini\.google|gemini|copilot\.microsoft)\.[a-z.]+$/;
const HOST = /^[a-z0-9.-]{1,253}$/;

export function categorizeReferrer(rawHost: string | null | undefined, siteHost: string | null): ReferrerCategory {
  if (!rawHost) return 'none';
  const host = rawHost.trim().toLowerCase().replace(/^www\./, '');
  if (!HOST.test(host)) return 'other';
  if (siteHost && host === siteHost.toLowerCase().replace(/^www\./, '')) return 'internal';
  if (EMAIL_HOSTS.test(host)) return 'email';
  if (AI_HOSTS.test(host)) return 'ai_agent';
  if (SEARCH_HOSTS.test(host)) return 'search';
  if (SOCIAL_HOSTS.test(host)) return 'social';
  return 'other';
}

const UTM_TOKEN = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
/** Matches the marketing_events.campaign_key CHECK in 012. */
const CAMPAIGN_KEY = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function normalizeUtm(value: string | null | undefined): string | null {
  if (!value) return null;
  const token = value.trim().toLowerCase();
  return UTM_TOKEN.test(token) ? token : null;
}

/** Maps utm_medium (and utm_source as a fallback) to a source category. */
function sourceFromUtm(medium: string | null, source: string | null): MarketingSource | null {
  const m = medium ?? '';
  if (['cpc', 'ppc', 'paid', 'paid_social', 'paidsocial', 'display', 'cpm'].includes(m)) return 'paid';
  if (['email', 'newsletter', 'e-mail'].includes(m)) return 'email';
  if (['social', 'social-media', 'organic_social'].includes(m)) return 'social';
  if (['affiliate', 'partner'].includes(m)) return 'affiliate';
  if (['referral'].includes(m)) return 'referral';
  if (['organic', 'seo'].includes(m)) return 'organic';
  if (m || source) return 'unknown';
  return null;
}

export interface AcquisitionInput {
  referrerHost?: string | null;
  utmSource?: string | null;
  utmMedium?: string | null;
  utmCampaign?: string | null;
  siteHost: string | null;
}

export interface Acquisition {
  source: MarketingSource;
  channel: MarketingChannel;
  campaignKey: string | null;
  referrerCategory: ReferrerCategory;
}

export function classifyAcquisition(input: AcquisitionInput): Acquisition {
  const referrerCategory = categorizeReferrer(input.referrerHost, input.siteHost);
  const medium = normalizeUtm(input.utmMedium);
  const utmSource = normalizeUtm(input.utmSource);
  const campaign = normalizeUtm(input.utmCampaign);
  const campaignKey = campaign && CAMPAIGN_KEY.test(campaign) && CAMPAIGN_KEYS.includes(campaign) ? campaign : null;

  const fromUtm = sourceFromUtm(medium, utmSource);
  let source: MarketingSource;
  if (fromUtm) source = fromUtm;
  else if (referrerCategory === 'search') source = 'organic';
  else if (referrerCategory === 'social') source = 'social';
  else if (referrerCategory === 'email') source = 'email';
  else if (referrerCategory === 'none' || referrerCategory === 'internal') source = 'direct';
  else if (referrerCategory === 'ai_agent' || referrerCategory === 'other') source = 'referral';
  else source = 'unknown';

  const channel: MarketingChannel = referrerCategory === 'ai_agent' ? 'ai_agent' : 'web';
  return { source, channel, campaignKey, referrerCategory };
}

export function isCtaKey(value: unknown): value is CtaKey {
  return typeof value === 'string' && (CTA_KEYS as readonly string[]).includes(value);
}

const BOT_UA = /bot|crawl|spider|slurp|headless|lighthouse|pingdom|uptime|monitor|preview|curl|wget|python-requests|httpclient|go-http|axios|node-fetch|facebookexternalhit|embedly|vercel-screenshot/i;

/** Used only to drop automated traffic; the user agent is never stored. */
export function isAutomatedUserAgent(userAgent: string | null): boolean {
  if (!userAgent || userAgent.length < 10) return true;
  return BOT_UA.test(userAgent);
}
