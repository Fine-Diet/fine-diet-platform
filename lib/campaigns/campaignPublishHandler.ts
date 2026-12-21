/**
 * Admin publish/unpublish request handler.
 *
 * The live route imports this module only when CAMPAIGN_PUBLISH_ENABLED=true.
 * Currently deployed environments omit that flag, so the live route still
 * returns HTTP 403. When enabled, this handler is admin-only and requires
 * explicit confirmation plus version tokens.
 */

import type { NextApiRequest, NextApiResponse } from 'next';
import { requireRoleFromApi } from '@/lib/authServer';
import { campaignPublicPath } from './campaignPublicRoute';
import {
  publishCampaignLanding,
  unpublishCampaignLanding,
} from './campaignPublishApi';

type Action = 'publish' | 'unpublish';

async function revalidatePublicRoute(res: NextApiResponse, landingSlug: string) {
  try {
    await res.revalidate(campaignPublicPath(landingSlug));
  } catch {
    // Public route is SSR. Revalidate is best-effort; the next request reads
    // published rows directly and 404s after unpublish.
  }
}

export async function handleCampaignPublishRequest(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  const user = await requireRoleFromApi(req, res, ['admin']);
  if (!user) return;

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const landingSlug = String(req.query.landingSlug ?? '');
  const action = req.body?.action as Action | undefined;
  if (action !== 'publish' && action !== 'unpublish') {
    return res.status(400).json({
      success: false,
      error: 'action must be "publish" or "unpublish"',
    });
  }
  if (req.body?.confirmed !== true) {
    return res.status(400).json({
      success: false,
      error: 'Explicit admin confirmation is required',
    });
  }

  if (action === 'publish') {
    const result = await publishCampaignLanding({
      landingSlug,
      actorId: user.id,
      confirmed: true,
      approvalNote: typeof req.body?.approvalNote === 'string' ? req.body.approvalNote : null,
      expectedLandingUpdatedAt:
        typeof req.body?.expectedLandingUpdatedAt === 'string'
          ? req.body.expectedLandingUpdatedAt
          : null,
      expectedCompositionUpdatedAt:
        typeof req.body?.expectedCompositionUpdatedAt === 'string'
          ? req.body.expectedCompositionUpdatedAt
          : null,
    });
    if (!result.success) {
      const status = result.conflict ? 409 : result.notFound ? 404 : result.invalid ? 422 : 500;
      return res.status(status).json({ success: false, error: result.error });
    }
    await revalidatePublicRoute(res, landingSlug);
    return res.status(200).json({
      success: true,
      publicationId: result.publicationId,
      publishedLandingUpdatedAt: result.publishedLandingUpdatedAt,
      publishedCompositionUpdatedAt: result.publishedCompositionUpdatedAt,
    });
  }

  const result = await unpublishCampaignLanding({
    landingSlug,
    actorId: user.id,
    confirmed: true,
    expectedPublishedLandingUpdatedAt:
      typeof req.body?.expectedPublishedLandingUpdatedAt === 'string'
        ? req.body.expectedPublishedLandingUpdatedAt
        : null,
    expectedPublishedCompositionUpdatedAt:
      typeof req.body?.expectedPublishedCompositionUpdatedAt === 'string'
        ? req.body.expectedPublishedCompositionUpdatedAt
        : null,
  });
  if (!result.success) {
    const status = result.conflict ? 409 : result.notFound ? 404 : result.invalid ? 422 : 500;
    return res.status(status).json({ success: false, error: result.error });
  }
  await revalidatePublicRoute(res, landingSlug);
  return res.status(200).json({ success: true, publicationId: result.publicationId });
}
