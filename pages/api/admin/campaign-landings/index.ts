import type { NextApiRequest, NextApiResponse } from 'next';
import { requireRoleFromApi } from '@/lib/authServer';
import {
  cloneCampaignDraft,
  createCampaignDraft,
  listCampaignLandings,
} from '@/lib/campaigns/campaignLandingApi';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const user = await requireRoleFromApi(req, res, ['editor', 'admin']);
  if (!user) return;

  if (req.method === 'GET') {
    try {
      const campaigns = await listCampaignLandings();
      return res.status(200).json({ success: true, campaigns });
    } catch (err) {
      return res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to list campaigns',
      });
    }
  }

  if (req.method === 'POST') {
    const { action, landingSlug, assessmentSlug, title, sourceLandingSlug } = req.body ?? {};

    if (action === 'clone') {
      if (typeof sourceLandingSlug !== 'string' || typeof landingSlug !== 'string') {
        return res.status(400).json({ success: false, error: 'sourceLandingSlug and landingSlug are required' });
      }
      const result = await cloneCampaignDraft({
        sourceLandingSlug,
        landingSlug,
        title: typeof title === 'string' ? title : undefined,
        actorId: user.id,
      });
      if (!result.success) return res.status(400).json(result);
      return res.status(201).json({ success: true, landingSlug });
    }

    if (typeof landingSlug !== 'string' || typeof assessmentSlug !== 'string') {
      return res.status(400).json({ success: false, error: 'landingSlug and assessmentSlug are required' });
    }

    const result = await createCampaignDraft({
      landingSlug,
      assessmentSlug,
      title: typeof title === 'string' ? title : landingSlug,
      actorId: user.id,
    });
    if (!result.success) return res.status(400).json(result);
    return res.status(201).json({ success: true, landingSlug });
  }

  return res.status(405).json({ success: false, error: 'Method not allowed' });
}
