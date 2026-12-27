import type { NextApiRequest, NextApiResponse } from 'next';
import { createEmptyEmailSequence } from '@/lib/campaigns/campaignLandingTypes';
import { newDesign } from '@/lib/campaigns/emailDesign';
import { proofConfig } from '@/lib/campaigns/emailProof';
import handler from '@/pages/api/admin/campaign-landings/[landingSlug]/email-proof';

const mockAuth = jest.fn(),
  mockDraft = jest.fn(),
  mockFrom = jest.fn();
jest.mock('@/lib/authServer', () => ({ requireRoleFromApi: (...a: unknown[]) => mockAuth(...a) }));
jest.mock('@/lib/campaigns/campaignLandingApi', () => ({
  getCampaignEmailsDraft: () => mockDraft(),
  getCampaignLandingDraft: async () => ({ data: { assessmentSlug: 'demo' } }),
}));
jest.mock('@/lib/supabaseServerClient', () => ({
  supabaseAdmin: { from: (table: string) => mockFrom(table) },
}));

const original = process.env;
const originalFetch = global.fetch;
const fetchMock = jest.fn();
const command = { key: 'E1', confirm: true, expectedUpdatedAt: 'v1', recipient: 'owner@example.com' };
const db = {
  insert: jest.fn().mockReturnThis(),
  select: jest.fn().mockReturnThis(),
  eq: jest.fn().mockReturnThis(),
  update: jest.fn().mockReturnThis(),
  single: jest.fn(),
  in: jest.fn(),
  order: jest.fn().mockReturnThis(),
  limit: jest.fn(),
};
async function run(body: unknown = command, origin = 'https://test.example', method = 'POST') {
  const req = {
    method,
    query: { landingSlug: 'example', key: 'E1' },
    headers: { host: 'test.example', origin, 'content-type': 'application/json' },
    body,
  };
  const res = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), json: jest.fn() };
  await handler(req as unknown as NextApiRequest, res as unknown as NextApiResponse);
  return res.status.mock.calls[0]?.[0];
}
beforeEach(() => {
  jest.clearAllMocks();
  process.env = {
    ...original,
    VERCEL_ENV: 'preview',
    VERCEL_PROJECT_ID: 'prj_rMGC2Hzptg0LiY6uQkTFFJqrIXBt',
    NEXT_PUBLIC_SUPABASE_URL: 'https://kifelefcrypszqmelokc.supabase.co',
    CAMPAIGN_PUBLIC_LANDING_ENABLED: 'false',
    CAMPAIGN_PUBLISH_ENABLED: 'false',
    CAMPAIGN_PROOF_RESEND_KEY: 'fake',
    CAMPAIGN_PROOF_RECIPIENT: 'owner@example.com',
  };
  global.fetch = fetchMock;
  mockAuth.mockResolvedValue({ id: 'editor', role: 'editor' });
  mockFrom.mockReturnValue(db);
  const data = createEmptyEmailSequence('example', 'demo');
  const design = newDesign();
  design.modules.push({
    type: 'image',
    id: 'art',
    asset: { path: 'misc/test.png', width: 1200, height: 300 },
    surface: 'theme',
    top: 0,
    bottom: 0,
    inset: 0,
    decorative: false,
    alt: 'Read',
    transcript: 'Description',
  });
  data.emails[1].design = design;
  mockDraft.mockResolvedValue({ updatedAt: 'v1', data });
  db.single.mockResolvedValue({ data: { id: 'test-id' } });
  db.in.mockResolvedValue({
    data: [
      {
        path: 'misc/test.png',
        public_url:
          process.env.NEXT_PUBLIC_SUPABASE_URL + '/storage/v1/object/public/assets/misc/test.png',
        mime_type: 'image/png',
      },
    ],
  });
  db.limit.mockResolvedValue({ data: [] });
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ id: 'receipt' }) });
});
afterEach(() => {
  process.env = original;
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});
it('rejects configuration pointing to a different inbox', async () => {
  expect(proofConfig()).toBeNull();
  expect(await run()).toBe(404);
  expect(fetchMock).not.toHaveBeenCalled();
});
describe('isolated sender', () => {
  beforeEach(() => {
    // Substitute the fixture mailbox digest only. No personal address or live key in tests.
    const crypto = jest.requireActual('crypto');
    const normal = crypto.createHash;
    jest.spyOn(crypto, 'createHash').mockImplementation((...args: unknown[]) => {
      const hash = normal(...args);
      const update = hash.update.bind(hash);
      hash.update = (value: string) =>
        value === 'owner@example.com'
          ? { digest: () => '002d715bd2875a8c9c7bd299efe4b4438625eefcc003a14a70da77b1d6263f91' }
          : update(value);
      return hash;
    });
  });
  describe('controlled production authoring', () => {
    beforeEach(() => {
      process.env.VERCEL_ENV = 'production';
      process.env.VERCEL_PROJECT_ID = 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I';
      process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://tssvlflebugqhtogqdfs.supabase.co';
      process.env.CAMPAIGN_PROOF_PRODUCTION_ENABLED = 'true';
      delete process.env.CAMPAIGN_PUBLISH_ENABLED;
      delete process.env.CAMPAIGN_PUBLIC_LANDING_ENABLED;
    });
    it('allows the dedicated proof configuration with publishing held', () => {
      expect(proofConfig()).toEqual({ recipient: 'owner@example.com', token: 'fake' });
    });
    it.each([
      ['VERCEL_ENV', 'preview'],
      ['VERCEL_PROJECT_ID', 'wrong'],
      ['NEXT_PUBLIC_SUPABASE_URL', 'https://kifelefcrypszqmelokc.supabase.co'],
      ['CAMPAIGN_PROOF_PRODUCTION_ENABLED', 'false'],
      ['CAMPAIGN_PUBLISH_ENABLED', 'true'],
      ['CAMPAIGN_PUBLIC_LANDING_ENABLED', 'true'],
    ])('fails closed for %s=%s', async (key, value) => {
      process.env[key] = value;
      expect(await run()).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
    });
    it('does not fall back to the existing application sender key', () => {
      delete process.env.CAMPAIGN_PROOF_RESEND_KEY;
      process.env.RESEND_API_KEY = 'unrelated';
      expect(proofConfig()).toBeNull();
    });
    it('requires an explicit production proof opt-in', () => {
      delete process.env.CAMPAIGN_PROOF_PRODUCTION_ENABLED;
      expect(proofConfig()).toBeNull();
    });
  });
  it.each([
    'VERCEL_ENV',
    'VERCEL_PROJECT_ID',
    'CAMPAIGN_PROOF_RESEND_KEY',
    'NEXT_PUBLIC_SUPABASE_URL',
    'CAMPAIGN_PUBLISH_ENABLED',
    'CAMPAIGN_PUBLIC_LANDING_ENABLED',
  ])('fails closed without %s', async (name) => {
    delete process.env[name];
    expect(await run()).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([
    { to: 'other@example.com' },
    { recipient: 'not-an-email' },
    { recipient: 'owner@example.com,other@example.com' },
    { recipient: 'owner@example.com\nother@example.com' },
    { recipient: ['owner@example.com', 'other@example.com'] },
    { bcc: 'other@example.com' },
    { key: 'T0' },
    { confirm: false },
    { html: 'override' },
  ])('rejects invalid command %j', async (extra) => {
    expect(await run({ ...command, ...extra })).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('checks role, origin, version and assets before reserving a send', async () => {
    mockAuth.mockResolvedValueOnce(null);
    await run();
    expect(mockAuth.mock.calls[0][2]).toEqual(['admin', 'editor']);
    expect(mockDraft).not.toHaveBeenCalled();
    expect(await run(command, 'https://other.example')).toBe(403);
    expect(await run({ ...command, expectedUpdatedAt: 'v0' })).toBe(409);
    db.in.mockResolvedValueOnce({ data: [] });
    expect(await run()).toBe(409);
    expect(db.insert).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('reads history with no side effects', async () => {
    expect(await run(command, '', 'GET')).toBe(200);
    expect(db.insert).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('sends only one test from stored content and records provider acceptance', async () => {
    expect(await run()).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(JSON.parse(init.body)).toEqual({
      from: 'Fine Diet Preview <preview@email.myfinediet.com>',
      to: ['owner@example.com'],
      subject: '[TEST] E1 draft subject',
      html: expect.stringContaining('<img'),
      text: expect.stringContaining('Description'),
    });
    expect(db.update).toHaveBeenCalledWith({ status: 'accepted', provider_id: 'receipt' });
    expect(mockFrom.mock.calls.map((c) => c[0])).toEqual([
      'media_assets',
      'campaign_email_proofs',
      'campaign_email_proofs',
    ]);
  });
  it('allows an admin to choose exactly one different inbox', async () => {
    mockAuth.mockResolvedValueOnce({ id: 'admin', role: 'admin' });
    expect(await run({ ...command, recipient: '  other@example.com  ' })).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).to).toEqual(['other@example.com']);
  });
  it('rejects a recipient change by an editor before claiming or sending', async () => {
    expect(await run({ ...command, recipient: 'other@example.com' })).toBe(403);
    expect(db.insert).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('never retries unknown responses or bypasses the minute limit', async () => {
    db.single.mockResolvedValueOnce({ error: { code: '23505' } });
    expect(await run()).toBe(429);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRejectedValueOnce(new Error('timeout'));
    expect(await run()).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(db.update).toHaveBeenCalledWith({ status: 'unknown', provider_id: null });
  });
});
