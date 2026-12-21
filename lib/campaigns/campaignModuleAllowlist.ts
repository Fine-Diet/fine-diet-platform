/**
 * Campaign Builder V1 public module allowlist.
 *
 * Public campaign landings may render only content-only modules and modules
 * whose destinations are authored hrefs that the CTA guard can rewrite.
 * Resolver-driven, checkout, waitlist, access-code, and billing-adjacent
 * modules stay off the public surface even if their stored JSON is valid.
 *
 * Shared ModuleRenderer and existing program pages are unchanged.
 */

export const CAMPAIGN_PUBLIC_MODULE_ALLOWLIST = [
  'process.timed-steps.v1',
  'process.numbered-cards.v1',
  'process.slide-stack.v1',
  'system.cards-scroller.v1',
  'ambient.marquee-strip.v1',
  'case-study.scroll-cards.v1',
  'faq.accordion.v1',
  'faq.accordion.v2',
  'comparison.table.v1',
  'feature.icon-tiles.v1',
  'hero.standard.v1',
  'feature.split-media.v1',
  'grid.cards.v1',
  'cta.band.v1',
  'persuasion.simple-cta.v1',
  'feature.reasons-split.v1',
] as const;

export type CampaignPublicModuleType = (typeof CAMPAIGN_PUBLIC_MODULE_ALLOWLIST)[number];

export const CAMPAIGN_DISALLOWED_MODULE_TYPES = [
  'cta.program-offer.v1',
  'grid.program-collections-rail.v1',
  'grid.program-cards.v1',
  'nav.program-pathway.v1',
  'lead.waitlist-capture.v1',
  'access.code-gate.v1',
  'pricing.tiers.v1',
  'hero.offer-blur.v1',
] as const;

const ALLOWLIST = new Set<string>(CAMPAIGN_PUBLIC_MODULE_ALLOWLIST);

export function isCampaignPublicModuleType(type: string): type is CampaignPublicModuleType {
  return ALLOWLIST.has(type);
}

export function uniqueCampaignModuleTypes(modules: Array<{ type: string }>): string[] {
  const types: string[] = [];
  for (const mod of modules) {
    if (!types.includes(mod.type)) types.push(mod.type);
  }
  return types;
}

export function findDisallowedCampaignModules(
  modules: Array<{ id?: string; type: string }>,
): Array<{ id: string; type: string }> {
  return modules
    .filter((mod) => !isCampaignPublicModuleType(mod.type))
    .map((mod) => ({ id: mod.id ?? '', type: mod.type }));
}

export function campaignAllowlistError(
  modules: Array<{ id?: string; type: string }>,
): string | null {
  const disallowed = findDisallowedCampaignModules(modules);
  if (disallowed.length === 0) return null;
  const types = uniqueCampaignModuleTypes(disallowed).join(', ');
  return `Cannot publish: campaign landings cannot use ${types}. Remove resolver, checkout, waitlist, access-code, and billing modules before publishing.`;
}

export function filterCampaignPublicModules<T extends { type: string }>(
  modules: T[],
): { allowed: T[]; held: T[] } {
  const allowed: T[] = [];
  const held: T[] = [];
  for (const mod of modules) {
    if (isCampaignPublicModuleType(mod.type)) allowed.push(mod);
    else held.push(mod);
  }
  return { allowed, held };
}
