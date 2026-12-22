import type { NextApiRequest, NextApiResponse } from 'next';
import { requireRoleFromApi } from '@/lib/authServer';
import { isCampaignPublishEnabled } from '@/lib/campaigns/campaignPublishGate';
import { handleCampaignPublishRequest } from '@/lib/campaigns/campaignPublishHandler';

/**
 * Campaign publish/unpublish.
 *
 * Default-off: unless CAMPAIGN_PUBLISH_ENABLED=true, editor/admin callers
 * still receive HTTP 403. Currently deployed environments omit that flag.
 * When the gate is on, the atomic RPC handler runs and is admin-only.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (!isCampaignPublishEnabled()) {
    const user = await requireRoleFromApi(req, res, ['editor', 'admin']);
    if (!user) return;

    if (req.method !== 'POST') {
      return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    return res.status(403).json({
      success: false,
      error:
        'Campaign publishing is held. Drafts stay unpublished until a distinct public assessment, landing, email, and checkout release is authorized.',
    });
  }

  return handleCampaignPublishRequest(req, res);
}
