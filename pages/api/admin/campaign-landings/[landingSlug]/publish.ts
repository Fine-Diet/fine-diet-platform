import type { NextApiRequest, NextApiResponse } from 'next';
import { requireRoleFromApi } from '@/lib/authServer';

/**
 * Campaign publish is intentionally held. Draft editing and preview do not
 * confer public landing, assessment, email, or checkout activation.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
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
