import type { NextApiRequest, NextApiResponse } from 'next';
import { z } from 'zod';

import { requireRoleFromApi } from '@/lib/authServer';
import { AdSpendValidationError } from '@/lib/commercial/adSpend';
import { adSpendEnabled, previewAdSpend, storeAdSpend } from '@/lib/commercial/adSpendStore';
import { isJsonRequest } from '@/lib/marketing/requestPolicy';

export const config = { api: { bodyParser: { sizeLimit: '160kb' } } };

const schema = z.object({
  mode: z.enum(['preview', 'import']),
  platform: z.enum(['google', 'meta']),
  accountId: z.string().min(1).max(24),
  exportedAt: z.iso.datetime(),
  csv: z.string().min(1).max(128 * 1024),
  reviewKey: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();

function isAdminPost(req: NextApiRequest): boolean {
  const contentType = req.headers['content-type'];
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (typeof origin !== 'string' || !host || typeof contentType !== 'string') return false;
  if (!isJsonRequest(new Headers({ 'content-type': contentType }))) return false;
  const scheme = process.env.NODE_ENV === 'development' && /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host) ? 'http' : 'https';
  return origin === `${scheme}://${host}` && req.headers['sec-fetch-site'] === 'same-origin';
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  const user = await requireRoleFromApi(req, res, ['admin']);
  if (!user) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed.' });
  }
  if (!isAdminPost(req)) return res.status(403).json({ error: 'Forbidden.' });
  if (!adSpendEnabled()) return res.status(503).json({ error: 'Advertising expenditure imports are off.' });
  const input = schema.safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: 'Check the export fields and file size.' });

  try {
    const { preview, rows } = previewAdSpend(input.data);
    if (input.data.mode === 'preview') return res.status(200).json({ preview });
    if (preview.reviewKey !== input.data.reviewKey) {
      return res.status(409).json({ error: 'Preview the current file before importing.' });
    }
    return res.status(200).json({ preview, result: await storeAdSpend(preview, rows, user.id) });
  } catch (error) {
    if (error instanceof AdSpendValidationError) return res.status(422).json({ error: error.message });
    return res.status(503).json({ error: 'The advertising expenditure store is unavailable.' });
  }
}
