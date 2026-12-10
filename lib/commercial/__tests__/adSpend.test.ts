import { describe, expect, test } from '@jest/globals';

import { parseAdSpend, type AdSpendInput } from '@/lib/commercial/adSpend';
import type { CampaignEntry } from '@/lib/marketing/campaigns';

const campaignId = '12345678901234567890';
const googleAccount = '1234567890';
const metaAccount = '533815471008019';
const registry: CampaignEntry[] = [{
  key: 'test-neutral', label: 'Local fixture', status: 'active', environments: ['development'], registeredOn: '2026-12-01',
  adCampaigns: [
    { platform: 'google', accountId: googleAccount, campaignId },
    { platform: 'meta', accountId: metaAccount, campaignId },
  ],
}];
const exportedAt = '2026-12-09T14:00:00.000Z';
const now = new Date('2026-12-10T14:00:00Z');
const header = 'Day,Customer ID,Campaign ID,Cost,Impr.,Clicks,Currency code';
const row = `2026-12-08,123-456-7890,${campaignId},"1,234.51","2,000",6,USD`;

function parse(csv: string, overrides: Partial<AdSpendInput> = {}) {
  return parseAdSpend({ platform: 'google', accountId: googleAccount, exportedAt, csv, ...overrides }, 'development', now, registry);
}

describe('scoped native ad exports', () => {
  test('keeps long campaign IDs and minor units exact under Google CSV quoting', () => {
    expect(parse(`\uFEFF${header}\r\n${row}\r\n`)).toEqual({
      accountId: googleAccount, rows: [{
        day: '2026-12-08', campaignId, campaignKey: 'test-neutral', costCents: 123451, impressions: 2000, clicks: 6,
      }],
    });
  });

  test('accepts Meta Link clicks and observed zeros on a closed single day', () => {
    expect(parse(
      `Reporting starts,Reporting ends,Campaign ID,Amount spent (USD),Impressions,Link clicks\n2026-12-08,2026-12-08,${campaignId},0,0,0`,
      { platform: 'meta', accountId: metaAccount },
    ).rows[0]).toMatchObject({ campaignId, costCents: 0, impressions: 0, clicks: 0 });
  });

  test.each([
    ['implied mixed currency', `${header}\n${row.replace('USD', 'EUR')}`],
    ['duplicate day', `${header}\n${row}\n${row}`],
    ['invalid date', `${header}\n${row.replace('2026-12-08', '2026-11-31')}`],
    ['unfinished day', `${header}\n${row.replace('2026-12-08', '2026-12-09')}`],
    ['scientific ID', `${header}\n${row.replace(campaignId, '1.234E+19')}`],
    ['unmapped campaign', `${header}\n${row.replace(campaignId, '1234')}`],
    ['wrong embedded account', `${header}\n${row.replace('123-456-7890', '000-111-2222')}`],
    ['summary total', `${header}\n${row}\nTotal: account,,0,1,1,USD`],
    ['extra dimension', `${header},Email\n${row},person@example.test`],
    ['blank click count', `${header}\n${row.replace(',6,USD', ',,USD')}`],
    ['invalid quote', `${header}\n${row.replace('"2,000"', '"2,000"garbage')}`],
    ['fractional cents', `${header}\n${row.replace('1,234.51', '1,234.511')}`],
  ])('rejects %s across the whole report', (_label, csv) => {
    expect(() => parse(csv)).toThrow();
  });

  test('does not import a local mapping in production or the canceled Ads customer', () => {
    const input: AdSpendInput = { platform: 'google', accountId: googleAccount, exportedAt, csv: `${header}\n${row}` };
    expect(() => parseAdSpend(input, 'production', now, registry)).toThrow(/no approved active/);
    expect(() => parse(input.csv, { accountId: '806-041-9635' })).toThrow(/approved Fine Diet provider account/);
    expect(() => parse(input.csv, { exportedAt: '2026-12-11T14:00:00.000Z' })).toThrow(/actual report export time/);
    expect(() => parseAdSpend(input, 'development', now, [{ ...registry[0], status: 'retired' }])).toThrow(/no approved active/);
  });
});
