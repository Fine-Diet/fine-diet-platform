import { isCampaignPublishEnabled } from '../campaignPublishGate';

const originalFlag = process.env.CAMPAIGN_PUBLISH_ENABLED;

afterEach(() => {
  if (originalFlag === undefined) delete process.env.CAMPAIGN_PUBLISH_ENABLED;
  else process.env.CAMPAIGN_PUBLISH_ENABLED = originalFlag;
});

describe('campaign publish activation gate', () => {
  it('stays off unless the env flag is exactly true', () => {
    delete process.env.CAMPAIGN_PUBLISH_ENABLED;
    expect(isCampaignPublishEnabled()).toBe(false);

    process.env.CAMPAIGN_PUBLISH_ENABLED = 'false';
    expect(isCampaignPublishEnabled()).toBe(false);

    process.env.CAMPAIGN_PUBLISH_ENABLED = 'TRUE';
    expect(isCampaignPublishEnabled()).toBe(false);

    process.env.CAMPAIGN_PUBLISH_ENABLED = 'true';
    expect(isCampaignPublishEnabled()).toBe(true);
  });
});
