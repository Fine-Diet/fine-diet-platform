import type { NextApiRequest, NextApiResponse } from 'next';
import { requireRoleFromApi } from '@/lib/authServer';
import {
  getCampaignDraftBundle,
  saveCampaignLandingDraft,
} from '@/lib/campaigns/campaignLandingApi';
import { campaignLandingRecordSchema } from '@/lib/campaigns/campaignLandingTypes';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const user = await requireRoleFromApi(req, res, ['editor', 'admin']);
  if (!user) return;

  const landingSlug = String(req.query.landingSlug ?? '');

  if (req.method === 'GET') {
    const bundle = await getCampaignDraftBundle(landingSlug);
    if (!bundle) return res.status(404).json({ success: false, error: 'Not found' });
    return res.status(200).json({ success: true, ...bundle });
  }

  if (req.method === 'PUT') {
    const parsed = campaignLandingRecordSchema.safeParse({
      ...(req.body?.record ?? req.body ?? {}),
      landingSlug,
      status: 'draft',
    });
    if (!parsed.success) {
      return res.status(400).json({ success: false, error: parsed.error.message });
    }

    const result = await saveCampaignLandingDraft({
      record: parsed.data,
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
