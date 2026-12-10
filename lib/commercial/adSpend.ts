import {
  CAMPAIGN_REGISTRY,
  RESERVED_CAMPAIGN_KEYS,
  type AdPlatform,
  type CampaignEntry,
  type CampaignEnvironment,
} from '@/lib/marketing/campaigns';
import { chicagoDay } from './reportingPeriod';

export const AD_SPEND_ZONE = 'America/Chicago';
export const AD_SPEND_CURRENCY = 'USD';
export const MAX_AD_SPEND_BYTES = 128 * 1024;
const MAX_ROWS = 2000;
const MAX_COST_CENTS = 1_000_000_000_000;

export const AD_SPEND_PLATFORMS = {
  google: { label: 'Google Ads', metric: 'Clicks' },
  meta: { label: 'Meta Ads', metric: 'Link clicks' },
} as const;

export interface AdSpendInput {
  platform: AdPlatform;
  accountId: string;
  exportedAt: string;
  csv: string;
}

export interface AdSpendRow {
  day: string;
  campaignId: string;
  campaignKey: string;
  costCents: number;
  impressions: number;
  clicks: number;
}

export type AdSpendPreview = Pick<AdSpendInput, 'platform' | 'accountId' | 'exportedAt'> & {
  rows: number;
  from: string;
  to: string;
  costCents: number;
  impressions: number;
  clicks: number;
  sha256: string;
  reviewKey: string;
};

export interface AdSpendReportRow {
  platform: AdPlatform;
  accountId: string;
  campaignId: string;
  campaignKey: string;
  costCents: string;
  impressions: string;
  clicks: string;
  reportedDays: number;
  from: string;
  to: string;
  exportedAt: string;
}

export interface AdSpendReceipt {
  platform: AdPlatform;
  accountId: string;
  sha256: string;
  exportedAt: string;
  from: string;
  to: string;
  rows: number;
}

export type AdSpendReport =
  | { status: 'disabled' | 'unavailable' }
  | {
      status: 'ready';
      from: string;
      to: string;
      days: number;
      rows: AdSpendReportRow[];
      receipts: AdSpendReceipt[];
      activeMappings: number;
    };

export class AdSpendValidationError extends Error {}

const HEADERS: Record<AdPlatform, Record<string, string>> = {
  google: {
    Day: 'day',
    'Campaign ID': 'campaign',
    Cost: 'cost',
    'Impr.': 'impressions',
    Impressions: 'impressions',
    Clicks: 'clicks',
    'Currency code': 'currency',
    'Customer ID': 'account',
  },
  meta: {
    'Reporting starts': 'day',
    'Reporting ends': 'end',
    'Campaign ID': 'campaign',
    'Amount spent (USD)': 'cost',
    Impressions: 'impressions',
    'Link clicks': 'clicks',
    'Account ID': 'account',
  },
};

function fail(message: string): never {
  throw new AdSpendValidationError(message);
}

export function calendarAdDay(value: string): boolean {
  return /^(19|20)\d\d-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString().slice(0, 10) === value;
}

function readLine(line: string): string[] {
  const fields: string[] = [];
  const cell = /^(?:"(?:[^"]|"")*"|[^",]*)/;
  let start = 0;
  while (start <= line.length) {
    const value = cell.exec(line.slice(start))?.[0] ?? '';
    const end = start + value.length;
    if (end < line.length && line[end] !== ',') {
      fail('Invalid CSV quoting. Use one line per daily campaign row.');
    }
    fields.push((value.startsWith('"') ? value.slice(1, -1).replaceAll('""', '"') : value).trim());
    start = end + 1;
  }
  return fields;
}

function exactAccount(platform: AdPlatform, id: string): string {
  if (platform === 'google' && /^\d{3}-\d{3}-\d{4}$/.test(id)) return id.replaceAll('-', '');
  return id;
}

export function listedAdMappings(environment: CampaignEnvironment, registry = CAMPAIGN_REGISTRY) {
  return registry
    .filter((entry) => entry.environments.includes(environment) && !RESERVED_CAMPAIGN_KEYS.includes(entry.key))
    .flatMap((entry) => (entry.adCampaigns ?? []).map((mapping) => ({
      ...mapping, campaignKey: entry.key, active: entry.status === 'active',
    })));
}

export function parseAdSpend(
  input: AdSpendInput,
  environment: CampaignEnvironment,
  now: Date,
  registry: readonly CampaignEntry[] = CAMPAIGN_REGISTRY,
): { accountId: string; rows: AdSpendRow[] } {
  const accountId = exactAccount(input.platform, input.accountId);
  const accountAllowed = input.platform === 'google'
    ? /^\d{10}$/.test(accountId) && accountId !== '8060419635'
    : accountId === '533815471008019';
  if (!accountAllowed) fail('Choose an approved Fine Diet provider account.');
  const exportedAt = new Date(input.exportedAt);
  if (!Number.isFinite(exportedAt.getTime()) || exportedAt > now || input.exportedAt !== exportedAt.toISOString()) {
    fail('Provide the actual report export time using the date and time fields.');
  }
  const exportDay = chicagoDay(input.exportedAt);
  if (new TextEncoder().encode(input.csv).byteLength > MAX_AD_SPEND_BYTES) fail('The CSV is larger than 128 KiB.');
  const lines = input.csv.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  if (lines.length < 2 || lines.length > MAX_ROWS + 1) fail('A report must have 1 to 2,000 daily campaign rows.');

  const header = readLine(lines[0]).map((column) => Object.hasOwn(HEADERS[input.platform], column)
    ? HEADERS[input.platform][column] : null);
  const required = ['day', 'campaign', 'cost', 'impressions', 'clicks'];
  if (input.platform === 'meta') required.push('end');
  if (header.includes(null) || new Set(header).size !== header.length || required.some((column) => !header.includes(column))) {
    fail('Use the documented provider columns and remove summary rows and extra dimensions.');
  }

  const candidates = listedAdMappings(environment, registry)
    .filter((mapping) => mapping.platform === input.platform && mapping.accountId === accountId);
  const seen = new Set<string>();
  const rows = lines.slice(1).map((line, index): AdSpendRow => {
    const lineNumber = index + 2;
    const values = readLine(line);
    if (values.length !== header.length) fail(`Line ${lineNumber} does not match the report columns.`);
    const value = (key: string) => values[header.indexOf(key)];
    const day = value('day');
    const campaignId = value('campaign');
    if (!calendarAdDay(day) || day >= exportDay || (input.platform === 'meta' && day !== value('end'))) {
      fail(`Line ${lineNumber} must describe one finished day in the account timezone.`);
    }
    if (header.includes('account') && exactAccount(input.platform, value('account')) !== accountId) {
      fail(`Line ${lineNumber} belongs to a different account.`);
    }
    if (header.includes('currency') && value('currency') !== AD_SPEND_CURRENCY) {
      fail(`Line ${lineNumber} must be reported in USD.`);
    }
    const matches = candidates.filter((mapping) => mapping.campaignId === campaignId);
    if (!/^\d{1,24}$/.test(campaignId) || matches.length !== 1 || !matches[0].active) {
      fail(`Line ${lineNumber} has no approved active Fine Diet campaign mapping.`);
    }
    const rowKey = `${campaignId}:${day}`;
    if (seen.has(rowKey)) fail(`Line ${lineNumber} duplicates a campaign day. Remove totals or extra breakdowns.`);
    seen.add(rowKey);
    const cost = /^(?:USD\s+|\$)?(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(value('cost'));
    const cents = cost ? Number(cost[1].replaceAll(',', '')) * 100 + Number((cost[2] ?? '').padEnd(2, '0')) : NaN;
    if (!Number.isSafeInteger(cents) || cents > MAX_COST_CENTS) fail(`Line ${lineNumber} has an invalid USD cost.`);
    function count(field: string): number {
      const raw = value(field);
      const number = Number(raw.replaceAll(',', ''));
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(raw) || number > 2_147_483_647) {
        fail(`Line ${lineNumber} has an invalid impressions or clicks count.`);
      }
      return number;
    }
    return { day, campaignId, campaignKey: matches[0].campaignKey, costCents: cents, impressions: count('impressions'), clicks: count('clicks') };
  });
  return { accountId, rows };
}
