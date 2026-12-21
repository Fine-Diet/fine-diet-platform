import { MODULE_CONTENT_SCHEMAS } from '@/lib/modules/schema';
import {
  CAMPAIGN_DISALLOWED_MODULE_TYPES,
  CAMPAIGN_PUBLIC_MODULE_ALLOWLIST,
  campaignAllowlistError,
  filterCampaignPublicModules,
  findDisallowedCampaignModules,
  isCampaignPublicModuleType,
} from '../campaignModuleAllowlist';

describe('campaign public module allowlist', () => {
  it('classifies every registered module as allowed or explicitly disallowed', () => {
    const registered = Object.keys(MODULE_CONTENT_SCHEMAS).sort();
    const classified = [...CAMPAIGN_PUBLIC_MODULE_ALLOWLIST, ...CAMPAIGN_DISALLOWED_MODULE_TYPES].sort();
    expect(classified).toEqual(registered);
  });

  it('keeps the four Strategy-named interactive families off the public allowlist', () => {
    for (const type of [
      'cta.program-offer.v1',
      'grid.program-collections-rail.v1',
      'lead.waitlist-capture.v1',
      'access.code-gate.v1',
    ]) {
      expect(isCampaignPublicModuleType(type)).toBe(false);
    }
  });

  it('allows content-only and authored-link modules used by campaign drafts', () => {
    expect(isCampaignPublicModuleType('hero.standard.v1')).toBe(true);
    expect(isCampaignPublicModuleType('faq.accordion.v1')).toBe(true);
    expect(isCampaignPublicModuleType('persuasion.simple-cta.v1')).toBe(true);
  });

  it('returns a publish error and preview hold list for disallowed modules', () => {
    const modules = [
      { id: 'hero', type: 'hero.standard.v1' },
      { id: 'offer', type: 'cta.program-offer.v1' },
      { id: 'waitlist', type: 'lead.waitlist-capture.v1' },
    ];
    expect(findDisallowedCampaignModules(modules).map((mod) => mod.type)).toEqual([
      'cta.program-offer.v1',
      'lead.waitlist-capture.v1',
    ]);
    expect(campaignAllowlistError(modules)).toMatch(/cta\.program-offer\.v1/);
    expect(filterCampaignPublicModules(modules).allowed.map((mod) => mod.type)).toEqual(['hero.standard.v1']);
    expect(filterCampaignPublicModules(modules).held.map((mod) => mod.type)).toEqual([
      'cta.program-offer.v1',
      'lead.waitlist-capture.v1',
    ]);
  });
});
