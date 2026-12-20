import type { NextApiRequest, NextApiResponse } from 'next';
import { requireRoleFromApi } from '@/lib/authServer';
import {
  getCampaignEmailsDraft,
  getCampaignLandingDraft,
  saveCampaignEmailsDraft,
} from '@/lib/campaigns/campaignLandingApi';
import { campaignEmailSequenceSchema } from '@/lib/campaigns/campaignLandingTypes';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const user = await requireRoleFromApi(req, res, ['editor', 'admin']);
  if (!user) return;

  const landingSlug = String(req.query.landingSlug ?? '');
  const landing = await getCampaignLandingDraft(landingSlug);
  if (!landing) return res.status(404).json({ success: false, error: 'Not found' });

  if (req.method === 'GET') {
    const emails = await getCampaignEmailsDraft(landingSlug);
    if (!emails) return res.status(404).json({ success: false, error: 'Email drafts not found' });
    return res.status(200).json({ success: true, emails: emails.data, updatedAt: emails.updatedAt });
  }

  if (req.method === 'PUT') {
    const parsed = campaignEmailSequenceSchema.safeParse({
      ...(req.body?.sequence ?? req.body ?? {}),
      landingSlug,
      assessmentSlug: landing.data.assessmentSlug,
      activation: 'disabled',
      deliveryStatus: 'not-configured',
      senderVerified: false,
    });
    if (!parsed.success) {
      return res.status(400).json({ success: false, error: parsed.error.message });
    }

    const result = await saveCampaignEmailsDraft({
      sequence: parsed.data,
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
