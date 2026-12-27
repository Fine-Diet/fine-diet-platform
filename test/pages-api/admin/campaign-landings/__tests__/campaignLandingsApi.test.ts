import { existsSync, readdirSync } from 'fs';
import { resolve } from 'path';
import type { NextApiRequest, NextApiResponse } from 'next';
import { createEmptyEmailSequence } from '@/lib/campaigns/campaignLandingTypes';

/**
 * This suite lives outside pages/. Next.js treats files under pages/ as
 * routes, so a colocated Jest file is compiled by `next build`.
 */

const mockRequireRole = jest.fn();
const mockList = jest.fn();
const mockCreate = jest.fn();
const mockClone = jest.fn();
const mockGetBundle = jest.fn();
const mockSaveLanding = jest.fn();
const mockGetLanding = jest.fn();
const mockGetComposition = jest.fn();
const mockSaveComposition = jest.fn();
const mockGetEmails = jest.fn();
const mockSaveEmails = jest.fn();
const mockPublishLanding = jest.fn();
const mockUnpublishLanding = jest.fn();

jest.mock('@/lib/authServer', () => ({
  requireRoleFromApi: (...args: unknown[]) => mockRequireRole(...args),
}));

jest.mock('@/lib/campaigns/campaignPublishApi', () => ({
  publishCampaignLanding: (...args: unknown[]) => mockPublishLanding(...args),
  unpublishCampaignLanding: (...args: unknown[]) => mockUnpublishLanding(...args),
  getPublishedCampaignSnapshot: jest.fn(),
}));

jest.mock('@/lib/campaigns/campaignLandingApi', () => ({
  listCampaignLandings: (...args: unknown[]) => mockList(...args),
  createCampaignDraft: (...args: unknown[]) => mockCreate(...args),
  cloneCampaignDraft: (...args: unknown[]) => mockClone(...args),
  getCampaignDraftBundle: (...args: unknown[]) => mockGetBundle(...args),
  saveCampaignLandingDraft: (...args: unknown[]) => mockSaveLanding(...args),
  getCampaignLandingDraft: (...args: unknown[]) => mockGetLanding(...args),
  getCampaignCompositionForEditing: (...args: unknown[]) => mockGetComposition(...args),
  saveCampaignCompositionDraft: (...args: unknown[]) => mockSaveComposition(...args),
  getCampaignEmailsDraft: (...args: unknown[]) => mockGetEmails(...args),
  saveCampaignEmailsDraft: (...args: unknown[]) => mockSaveEmails(...args),
}));

import listHandler from '@/pages/api/admin/campaign-landings/index';
import landingHandler from '@/pages/api/admin/campaign-landings/[landingSlug]/index';
import compositionHandler from '@/pages/api/admin/campaign-landings/[landingSlug]/composition';
import emailsHandler from '@/pages/api/admin/campaign-landings/[landingSlug]/emails';
import publishHandler from '@/pages/api/admin/campaign-landings/[landingSlug]/publish';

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
  };
  return response;
}

async function invoke(
  handler: (req: NextApiRequest, res: NextApiResponse) => Promise<unknown>,
  req: Partial<NextApiRequest>,
) {
  const response = createResponse();
  await handler(req as NextApiRequest, response as unknown as NextApiResponse);
  return response;
}

const originalPublishFlag = process.env.CAMPAIGN_PUBLISH_ENABLED;

beforeEach(() => {
  jest.resetAllMocks();
  mockRequireRole.mockResolvedValue({ id: 'admin-fixture', role: 'admin' });
  delete process.env.CAMPAIGN_PUBLISH_ENABLED;
});

afterAll(() => {
  if (originalPublishFlag === undefined) delete process.env.CAMPAIGN_PUBLISH_ENABLED;
  else process.env.CAMPAIGN_PUBLISH_ENABLED = originalPublishFlag;
});

describe('campaign landings API gates', () => {
  it('requires an authenticated editor before listing or creating', async () => {
    mockRequireRole.mockImplementation(async (_req, res) => {
      res.status(401).json({ error: 'Unauthorized' });
      return null;
    });

    const listed = await invoke(listHandler, { method: 'GET' });
    expect(listed.statusCode).toBe(401);
    expect(mockList).not.toHaveBeenCalled();

    const created = await invoke(listHandler, {
      method: 'POST',
      body: { landingSlug: 'qa-campaign-alpha', assessmentSlug: 'gut-check', title: 'QA' },
    });
    expect(created.statusCode).toBe(401);
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('rejects create and clone payloads that omit required slugs', async () => {
    const missingCreate = await invoke(listHandler, { method: 'POST', body: { title: 'QA' } });
    expect(missingCreate.statusCode).toBe(400);
    expect(mockCreate).not.toHaveBeenCalled();

    const missingClone = await invoke(listHandler, {
      method: 'POST',
      body: { action: 'clone', landingSlug: 'qa-campaign-beta' },
    });
    expect(missingClone.statusCode).toBe(400);
    expect(mockClone).not.toHaveBeenCalled();
  });

  it('returns 409 when a landing save hits a version conflict', async () => {
    mockSaveLanding.mockResolvedValue({
      success: false,
      conflict: true,
      error: 'This draft changed since it was loaded. Reload and try again.',
    });

    const response = await invoke(landingHandler, {
      method: 'PUT',
      query: { landingSlug: 'qa-campaign-alpha' },
      body: {
        record: {
          landingSlug: 'qa-campaign-alpha',
          assessmentSlug: 'gut-check',
          title: 'QA',
          destinationMode: 'first-question',
        },
        expectedUpdatedAt: '2026-12-19T00:00:00.000Z',
      },
    });

    expect(response.statusCode).toBe(409);
  });

  it('rejects invalid landing metadata before save', async () => {
    const response = await invoke(landingHandler, {
      method: 'PUT',
      query: { landingSlug: 'qa-campaign-alpha' },
      body: { record: { title: '' } },
    });
    expect(response.statusCode).toBe(400);
    expect(mockSaveLanding).not.toHaveBeenCalled();
  });

  it('forces email saves to remain no-send', async () => {
    mockGetLanding.mockResolvedValue({
      data: {
        landingSlug: 'qa-campaign-alpha',
        assessmentSlug: 'gut-check',
        title: 'QA',
        status: 'draft',
        destinationMode: 'first-question',
      },
    });
    mockSaveEmails.mockResolvedValue({ success: true, updatedAt: '2026-12-20T02:00:00.000Z' });

    const sequence = createEmptyEmailSequence('qa-campaign-alpha', 'gut-check');
    const response = await invoke(emailsHandler, {
      method: 'PUT',
      query: { landingSlug: 'qa-campaign-alpha' },
      body: {
        sequence: {
          ...sequence,
          activation: 'enabled',
          deliveryStatus: 'ready',
          senderVerified: true,
        },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(mockSaveEmails).toHaveBeenCalledWith(
      expect.objectContaining({
        sequence: expect.objectContaining({
          activation: 'disabled',
          deliveryStatus: 'not-configured',
          senderVerified: false,
        }),
      }),
    );
  });

  it('holds publish even for an authenticated admin', async () => {
    const response = await invoke(publishHandler, {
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
    expect(response.body).toMatchObject({ success: false });
    expect(String((response.body as { error: string }).error)).toMatch(/held/i);
    expect(mockPublishLanding).not.toHaveBeenCalled();
  });

  it('holds publish for editor, user, and staff while the activation gate is off', async () => {
    for (const role of ['editor', 'user', 'staff'] as const) {
      mockRequireRole.mockImplementation(async (_req, res, allowed: string[]) => {
        if (!allowed.includes(role)) {
          res.status(403).json({ error: 'Forbidden' });
          return null;
        }
        return { id: `${role}-fixture`, role };
      });
      const response = await invoke(publishHandler, {
        method: 'POST',
        query: { landingSlug: 'qa-campaign-alpha' },
        body: { action: 'publish', confirmed: true },
      });
      expect(response.statusCode).toBe(403);
      expect(mockPublishLanding).not.toHaveBeenCalled();
    }
  });

  it('rejects non-POST publish attempts', async () => {
    const response = await invoke(publishHandler, {
      method: 'GET',
      query: { landingSlug: 'qa-campaign-alpha' },
    });
    expect(response.statusCode).toBe(405);
  });

  it('forbids editor, user, and staff publishing when the activation gate is on', async () => {
    process.env.CAMPAIGN_PUBLISH_ENABLED = 'true';
    for (const role of ['editor', 'user', 'staff'] as const) {
      mockRequireRole.mockImplementation(async (_req, res, allowed: string[]) => {
        expect(allowed).toEqual(['admin']);
        if (!allowed.includes(role)) {
          res.status(403).json({ error: 'Forbidden' });
          return null;
        }
        return { id: `${role}-fixture`, role };
      });
      const response = await invoke(publishHandler, {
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
      expect(mockPublishLanding).not.toHaveBeenCalled();
    }
  });

  it('publishes for an admin only after the activation gate, confirmation, and version tokens', async () => {
    process.env.CAMPAIGN_PUBLISH_ENABLED = 'true';
    mockPublishLanding.mockResolvedValue({
      success: true,
      publicationId: 'pub-1',
      publishedLandingUpdatedAt: '2026-12-20T08:00:00.000Z',
      publishedCompositionUpdatedAt: '2026-12-20T08:00:00.000Z',
    });

    const missingConfirm = await invoke(publishHandler, {
      method: 'POST',
      query: { landingSlug: 'qa-campaign-alpha' },
      body: { action: 'publish' },
    });
    expect(missingConfirm.statusCode).toBe(400);
    expect(mockPublishLanding).not.toHaveBeenCalled();

    const published = await invoke(publishHandler, {
      method: 'POST',
      query: { landingSlug: 'qa-campaign-alpha' },
      body: {
        action: 'publish',
        confirmed: true,
        approvalNote: 'staging rehearsal',
        expectedLandingUpdatedAt: '2026-12-20T07:00:00.000Z',
        expectedCompositionUpdatedAt: '2026-12-20T07:01:00.000Z',
      },
    });
    expect(published.statusCode).toBe(200);
    expect(mockPublishLanding).toHaveBeenCalledWith(
      expect.objectContaining({
        landingSlug: 'qa-campaign-alpha',
        confirmed: true,
        expectedLandingUpdatedAt: '2026-12-20T07:00:00.000Z',
        expectedCompositionUpdatedAt: '2026-12-20T07:01:00.000Z',
      }),
    );
  });

  it('returns 409 when a save omits the draft version token', async () => {
    mockSaveLanding.mockResolvedValue({
      success: false,
      conflict: true,
      error: 'This draft changed since it was loaded. Reload and try again.',
    });

    const response = await invoke(landingHandler, {
      method: 'PUT',
      query: { landingSlug: 'qa-campaign-alpha' },
      body: {
        record: {
          landingSlug: 'qa-campaign-alpha',
          assessmentSlug: 'gut-check',
          title: 'QA',
          destinationMode: 'first-question',
        },
      },
    });

    expect(response.statusCode).toBe(409);
    expect(mockSaveLanding).toHaveBeenCalledWith(
      expect.objectContaining({ expectedUpdatedAt: null }),
    );
  });

  it('has no campaign email send route', () => {
    const apiRoot = resolve(process.cwd(), 'pages/api/admin/campaign-landings');
    const landingRoutes = readdirSync(resolve(apiRoot, '[landingSlug]'));
    const sendRouteNames = ['send.ts', 'send.tsx', 'send.js', 'send.jsx'];

    expect(landingRoutes.sort()).toEqual(['composition.ts', 'email-proof.ts', 'emails.ts', 'index.ts', 'publish.ts']);
    expect(landingRoutes.filter((name) => sendRouteNames.includes(name))).toEqual([]);
    for (const name of sendRouteNames) {
      expect(existsSync(resolve(apiRoot, '[landingSlug]', name))).toBe(false);
      expect(existsSync(resolve(apiRoot, name))).toBe(false);
    }
  });
});

it.each([401, 403])('blocks unauthorized email access (%i) before reading drafts', async code => {
  mockRequireRole.mockImplementation(async (_req, res, roles) => {
    expect(roles).toEqual(['editor', 'admin']);
    res.status(code).json({});
    return null;
  });
  for (const method of ['GET', 'PUT']) {
    expect((await invoke(emailsHandler, { method })).statusCode).toBe(code);
  }
  expect(mockGetLanding).not.toHaveBeenCalled();
  expect(mockSaveEmails).not.toHaveBeenCalled();
});

it('reports stale editor email saves as 409', async () => {
  mockRequireRole.mockResolvedValue({ id: 'fixture', role: 'editor' });
  mockGetLanding.mockResolvedValue({ data: { assessmentSlug: 'gut-check' } });
  mockSaveEmails.mockResolvedValue({ success: false, conflict: true });
  const landingSlug = 'qa-campaign-alpha';
  const sequence = createEmptyEmailSequence(landingSlug, 'gut-check');
  const response = await invoke(emailsHandler, {
    method: 'PUT', query: { landingSlug }, body: { sequence, expectedUpdatedAt: 'stale' },
  });
  expect(response.statusCode).toBe(409);
});
