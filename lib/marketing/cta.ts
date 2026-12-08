import type { CtaKey } from '@/lib/marketing/taxonomy';

/**
 * The supported way to make a public CTA measurable. The key is derived from
 * the destination route category only; the label, the full URL and its query
 * are never read, so CMS-authored copy and links cannot reach storage.
 *
 *   <Link href={href} {...ctaAttributes(href)}>...</Link>
 *
 * Pass an explicit key when the destination does not describe the action
 * (for example a button that starts checkout through an API call).
 */
export function ctaKeyForHref(href: string | null | undefined): CtaKey | null {
  if (typeof href !== 'string') return null;
  const value = href.trim();
  if (!value || value === '#') return null;
  let url: URL;
  try {
    url = new URL(value, 'https://cta.invalid');
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const path = url.pathname.toLowerCase();
  const hash = url.hash.toLowerCase();
  const under = (prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

  if (hash.includes('waitlist') || path.includes('waitlist')) return 'join_waitlist';
  if (hash.includes('newsletter') || under('/newsletter')) return 'newsletter';
  if (url.origin !== 'https://cta.invalid') return 'learn_more';
  if (under('/assessments') || under('/gut-check') || under('/lp')) return 'start_assessment';
  if (under('/buy') || under('/checkout') || under('/upgrade')) return 'checkout';
  if (under('/start')) return 'start_trial';
  return 'learn_more';
}

export function ctaAttributes(href: string | null | undefined, explicit?: CtaKey): { 'data-analytics-cta'?: CtaKey } {
  const key = explicit ?? ctaKeyForHref(href);
  return key ? { 'data-analytics-cta': key } : {};
}
