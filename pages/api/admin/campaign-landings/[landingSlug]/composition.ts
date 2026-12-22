import type { NextApiRequest, NextApiResponse } from 'next';
import { requireRoleFromApi } from '@/lib/authServer';
import {
  getCampaignCompositionForEditing,
  getCampaignLandingDraft,
  saveCampaignCompositionDraft,
} from '@/lib/campaigns/campaignLandingApi';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const user = await requireRoleFromApi(req, res, ['editor', 'admin']);
  if (!user) return;

  const landingSlug = String(req.query.landingSlug ?? '');
  const landing = await getCampaignLandingDraft(landingSlug);
  if (!landing) return res.status(404).json({ success: false, error: 'Not found' });

  if (req.method === 'GET') {
    const composition = await getCampaignCompositionForEditing(landingSlug);
    return res.status(200).json({
      success: true,
      composition: composition?.data ?? { key: landing.data.compositionKey, version: 1, modules: [] },
      updatedAt: composition?.updatedAt ?? null,
    });
  }

  if (req.method === 'PUT') {
    const result = await saveCampaignCompositionDraft({
      landingSlug,
      composition: req.body?.composition ?? req.body,
      actorId: user.id,
      expectedUpdatedAt: typeof req.body?.expectedUpdatedAt === 'string' ? req.body.expectedUpdatedAt : null,
    });
    if (!result.success) {
      return res.status(result.conflict ? 409 : 400).json(result);
    }
    return res.status(200).json({ success: true, updatedAt: result.updatedAt });
  }

  return res.status(405).json({ success: false, error: 'Method not allowed' });
}
