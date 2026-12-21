import type { NextApiRequest, NextApiResponse } from 'next';

const mockRequireRole = jest.fn();
const mockPublish = jest.fn();
const mockUnpublish = jest.fn();

jest.mock('@/lib/authServer', () => ({
  requireRoleFromApi: (...args: unknown[]) => mockRequireRole(...args),
}));

jest.mock('@/lib/campaigns/campaignPublishApi', () => ({
  publishCampaignLanding: (...args: unknown[]) => mockPublish(...args),
  unpublishCampaignLanding: (...args: unknown[]) => mockUnpublish(...args),
}));

import { handleCampaignPublishRequest } from '../campaignPublishHandler';
import { readFileSync } from 'fs';
import { resolve } from 'path';

function createResponse() {
  const response = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      response.statusCode = code;
      return response;
    },
    json(body: unknown) {
      response.body = body;
      return response;
    },
    revalidate: jest.fn().mockResolvedValue(undefined),
  };
  return response;
}

async function invoke(req: Partial<NextApiRequest>) {
  const response = createResponse();
  await handleCampaignPublishRequest(req as NextApiRequest, response as unknown as NextApiResponse);
  return response;
}

beforeEach(() => {
  jest.resetAllMocks();
  mockRequireRole.mockResolvedValue({ id: 'admin-fixture', role: 'admin' });
});

describe('campaign publish handler', () => {
  it('requires admin authorization', async () => {
    mockRequireRole.mockImplementation(async (_req, res) => {
      res.status(403).json({ error: 'Forbidden' });
      return null;
    });

    const response = await invoke({
      method: 'POST',
      query: { landingSlug: 'qa-campaign-alpha' },
      body: { action: 'publish', confirmed: true },
    });
    expect(response.statusCode).toBe(403);
    expect(mockPublish).not.toHaveBeenCalled();
    expect(mockRequireRole).toHaveBeenCalledWith(expect.anything(), expect.anything(), ['admin']);
  });

  it('requires explicit confirmation and versioned publish', async () => {
    const missingConfirm = await invoke({
      method: 'POST',
      query: { landingSlug: 'qa-campaign-alpha' },
      body: { action: 'publish' },
    });
    expect(missingConfirm.statusCode).toBe(400);
    expect(mockPublish).not.toHaveBeenCalled();

    mockPublish.mockResolvedValue({
      success: true,
      publicationId: 'pub-1',
      publishedLandingUpdatedAt: '2026-12-20T08:00:00.000Z',
      publishedCompositionUpdatedAt: '2026-12-20T08:00:00.000Z',
    });

    const published = await invoke({
      method: 'POST',
      query: { landingSlug: 'qa-campaign-alpha' },
      body: {
        action: 'publish',
        confirmed: true,
        approvalNote: 'ok',
        expectedLandingUpdatedAt: '2026-12-20T07:00:00.000Z',
        expectedCompositionUpdatedAt: '2026-12-20T07:01:00.000Z',
      },
    });
    expect(published.statusCode).toBe(200);
    expect(mockPublish).toHaveBeenCalledWith(
      expect.objectContaining({
        landingSlug: 'qa-campaign-alpha',
        actorId: 'admin-fixture',
        confirmed: true,
        approvalNote: 'ok',
      }),
    );
  });

  it('maps stale unpublish tokens to 409', async () => {
    mockUnpublish.mockResolvedValue({
      success: false,
      conflict: true,
      error: 'This campaign changed since it was loaded. Reload and try again.',
    });

    const response = await invoke({
      method: 'POST',
      query: { landingSlug: 'qa-campaign-alpha' },
      body: {
        action: 'unpublish',
        confirmed: true,
        expectedPublishedLandingUpdatedAt: '2026-12-20T08:00:00.000Z',
        expectedPublishedCompositionUpdatedAt: '2026-12-20T08:00:00.000Z',
      },
    });
    expect(response.statusCode).toBe(409);
  });

  it('maps stale publish tokens to 409', async () => {
    mockPublish.mockResolvedValue({
      success: false,
      conflict: true,
      error: 'This campaign changed since it was loaded. Reload and try again.',
    });

    const response = await invoke({
      method: 'POST',
      query: { landingSlug: 'qa-campaign-alpha' },
      body: {
        action: 'publish',
        confirmed: true,
        expectedLandingUpdatedAt: '2026-12-19T00:00:00.000Z',
        expectedCompositionUpdatedAt: '2026-12-20T07:01:00.000Z',
      },
    });
    expect(response.statusCode).toBe(409);
  });

  it('forbids editor, user, and staff publishing when the handler is reached', async () => {
    for (const role of ['editor', 'user', 'staff'] as const) {
      mockRequireRole.mockImplementation(async (_req, res, allowed: string[]) => {
        expect(allowed).toEqual(['admin']);
        if (!allowed.includes(role)) {
          res.status(403).json({ error: 'Forbidden' });
          return null;
        }
        return { id: `${role}-fixture`, role };
      });
      const response = await invoke({
        method: 'POST',
        query: { landingSlug: 'qa-campaign-alpha' },
        body: {
          action: 'publish',
          confirmed: true,
          expectedLandingUpdatedAt: '2026-12-20T07:00:00.000Z',
          expectedCompositionUpdatedAt: '2026-12-20T07:01:00.000Z',
        },
      });
      expect(response.statusCode).toBe(403);
      expect(mockPublish).not.toHaveBeenCalled();
    }
  });

  it('wires the live publish route behind a default-off activation gate', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'pages/api/admin/campaign-landings/[landingSlug]/publish.ts'),
      'utf8',
    );
    expect(source).toMatch(/isCampaignPublishEnabled/);
    expect(source).toMatch(/handleCampaignPublishRequest/);
    expect(source).toMatch(/status\(403\)/);
    expect(source).toMatch(/CAMPAIGN_PUBLISH_ENABLED/);
  });
});
