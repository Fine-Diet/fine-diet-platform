/**
 * Public campaign landing route helpers.
 *
 * The SSR renderer exists in source for review. Runtime exposure stays held
 * until a distinct Strategy gate sets CAMPAIGN_PUBLIC_LANDING_ENABLED=true.
 */

import { isCampaignSlug, sanitizeCampaignSlug } from './campaignLandingTypes';

export function campaignPublicPath(landingSlug: string): string {
  return `/campaigns/${sanitizeCampaignSlug(landingSlug)}`;
}

export function isCampaignPublicLandingEnabled(): boolean {
  return process.env.CAMPAIGN_PUBLIC_LANDING_ENABLED === 'true';
}

export function parseCampaignPublicSlug(raw: unknown): string | null {
  const slug = sanitizeCampaignSlug(String(raw ?? ''));
  return isCampaignSlug(slug) ? slug : null;
}
