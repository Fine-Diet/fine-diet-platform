import { readFileSync } from 'fs';
import { resolve } from 'path';

describe('campaign publish CMS controls', () => {
  it('prepares confirmation, version tokens, and unpublish in the admin editor', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'pages/admin/campaign-landings/[landingSlug]/index.tsx'),
      'utf8',
    );
    expect(source).toMatch(/expectedLandingUpdatedAt/);
    expect(source).toMatch(/expectedCompositionUpdatedAt/);
    expect(source).toMatch(/expectedPublishedLandingUpdatedAt/);
    expect(source).toMatch(/expectedPublishedCompositionUpdatedAt/);
    expect(source).toMatch(/confirmed: true/);
    expect(source).toMatch(/action: 'publish'|action === 'publish'/);
    expect(source).toMatch(/unpublish/);
    expect(source).toMatch(/isCampaignPublishEnabled/);
    expect(source).toMatch(/Publishing is admin-only/);
    expect(source).toMatch(/Reload this page to refresh the composition version token/);
  });

  it('holds disallowed modules in draft preview and limits the campaign module picker', () => {
    const preview = readFileSync(
      resolve(process.cwd(), 'pages/admin/campaign-landings/[landingSlug]/preview.tsx'),
      'utf8',
    );
    const composition = readFileSync(
      resolve(process.cwd(), 'pages/admin/campaign-landings/[landingSlug]/composition.tsx'),
      'utf8',
    );
    expect(preview).toMatch(/filterCampaignPublicModules/);
    expect(preview).toMatch(/campaign-modules-held/);
    expect(composition).toMatch(/CAMPAIGN_PUBLIC_MODULE_ALLOWLIST/);
    expect(composition).toMatch(/held from campaign publish/);
  });
});
