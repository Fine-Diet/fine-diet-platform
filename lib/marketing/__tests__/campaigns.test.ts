import {
  CAMPAIGN_KEY_SHAPE,
  CAMPAIGN_REGISTRY,
  RESERVED_CAMPAIGN_KEYS,
  campaignKeyFor,
  currentCampaignEnvironment,
  type CampaignEntry,
} from '@/lib/marketing/campaigns';

describe('campaign registry', () => {
  it('holds unique, well-formed, non-reserved keys with a label and registration day', () => {
    const keys = CAMPAIGN_REGISTRY.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of CAMPAIGN_REGISTRY) {
      expect(entry.key).toMatch(CAMPAIGN_KEY_SHAPE);
      expect(RESERVED_CAMPAIGN_KEYS).not.toContain(entry.key);
      expect(entry.key).not.toMatch(/@|\d{6,}/);
      expect(entry.label.trim().length).toBeGreaterThan(0);
      expect(entry.registeredOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.environments.length).toBeGreaterThan(0);
    }
  });

  it('keeps the staging proof campaign out of production', () => {
    const proof = CAMPAIGN_REGISTRY.find((entry) => entry.key === 'fd-staging-proof');
    expect(proof?.environments).not.toContain('production');
  });

  it('records retired or reserved keys as unregistered', () => {
    const registry: CampaignEntry[] = [
      { key: 'old-launch', label: 'Old launch', status: 'retired', environments: ['production'], registeredOn: '2026-01-01' },
      { key: 'none', label: 'Bad', status: 'active', environments: ['production'], registeredOn: '2026-01-01' },
    ];
    expect(campaignKeyFor('old-launch', 'production', registry)).toBe('unregistered');
    expect(campaignKeyFor('none', 'production', registry)).toBe('unregistered');
    expect(campaignKeyFor('   ', 'production', registry)).toBeNull();
  });

  it('derives the environment from the deployment, defaulting a production build to production', () => {
    expect(currentCampaignEnvironment({ VERCEL_ENV: 'preview', NODE_ENV: 'production' } as unknown as NodeJS.ProcessEnv)).toBe('preview');
    expect(currentCampaignEnvironment({ NODE_ENV: 'production' } as unknown as NodeJS.ProcessEnv)).toBe('production');
    expect(currentCampaignEnvironment({ NODE_ENV: 'development' } as unknown as NodeJS.ProcessEnv)).toBe('development');
  });
});
