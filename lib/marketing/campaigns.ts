/**
 * Registered campaign keys. A utm_campaign value is stored only if it exactly
 * matches an active entry for the running environment; any other non-empty
 * value is stored as UNREGISTERED_CAMPAIGN, so untracked campaigns are visible
 * without their free text (or any PII typed into a URL) reaching storage.
 *
 * Operator process (reviewed change, no runtime admin write):
 * 1. Choose a key: lowercase letters, digits, "_" or "-", at most 64
 *    characters, no names, emails or other personal data.
 * 2. Add an entry below with a label, the environments it may be recorded in,
 *    and the day it was registered. Use utm_campaign=<key> in links.
 * 3. To stop recording a campaign, set status to 'retired'. Never reuse or
 *    rename a key: stored rows keep the key they were recorded with.
 * lib/marketing/__tests__/campaigns.test.ts enforces the key shape, uniqueness
 * and the reserved keys.
 */

export type CampaignEnvironment = 'production' | 'preview' | 'development';

export type AdPlatform = 'google' | 'meta';

export interface ProviderCampaignMapping {
  platform: AdPlatform;
  accountId: string;
  campaignId: string;
}

export interface CampaignEntry {
  key: string;
  label: string;
  status: 'active' | 'retired';
  environments: readonly CampaignEnvironment[];
  registeredOn: string;
  /** Reviewed exact provider IDs. Retired keys remain readable for reconciliation. */
  adCampaigns?: readonly ProviderCampaignMapping[];
}

export const UNREGISTERED_CAMPAIGN = 'unregistered';
export const RESERVED_CAMPAIGN_KEYS: readonly string[] = [UNREGISTERED_CAMPAIGN, 'none'];
/** Matches the campaign_key CHECK in 012. */
export const CAMPAIGN_KEY_SHAPE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const CAMPAIGN_REGISTRY: readonly CampaignEntry[] = [
  {
    key: 'fd-staging-proof',
    label: 'Staging measurement proof',
    status: 'active',
    environments: ['preview', 'development'],
    registeredOn: '2026-12-07',
  },
];

export function currentCampaignEnvironment(env: NodeJS.ProcessEnv = process.env): CampaignEnvironment {
  if (env.VERCEL_ENV === 'production') return 'production';
  if (env.VERCEL_ENV === 'preview') return 'preview';
  if (env.VERCEL_ENV === 'development') return 'development';
  return env.NODE_ENV === 'production' ? 'production' : 'development';
}

/**
 * The stored campaign key for a raw utm_campaign value: a registered key,
 * UNREGISTERED_CAMPAIGN for any other non-empty value, or null when absent.
 */
export function campaignKeyFor(
  raw: string | null | undefined,
  environment: CampaignEnvironment = currentCampaignEnvironment(),
  registry: readonly CampaignEntry[] = CAMPAIGN_REGISTRY,
): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().toLowerCase();
  if (!value) return null;
  const entry = registry.find((candidate) => candidate.key === value);
  if (entry && entry.status === 'active' && entry.environments.includes(environment) && !RESERVED_CAMPAIGN_KEYS.includes(entry.key)) {
    return entry.key;
  }
  return UNREGISTERED_CAMPAIGN;
}

export function campaignLabel(key: string): string {
  if (key === UNREGISTERED_CAMPAIGN) return 'Unregistered campaign';
  if (key === 'none') return 'No campaign';
  return CAMPAIGN_REGISTRY.find((entry) => entry.key === key)?.label ?? key;
}
