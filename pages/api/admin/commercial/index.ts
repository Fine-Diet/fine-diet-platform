import type { NextApiRequest, NextApiResponse } from 'next';

import { requireRoleFromApi } from '@/lib/authServer';
import { buildOperationalView } from '@/lib/commercial/operationalView';
import { applyCommercialAction, type CommercialAction } from '@/lib/commercial/workspace';

const BLOCKED_FIELDS = ['stripePriceId', 'activate', 'send', 'payout', 'amountOwed'];

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const user = await requireRoleFromApi(req, res, ['admin']);
  if (!user) return;

  if (req.method === 'GET') {
    return res.status(200).json({
      persistence: 'process_fixture',
      productionWrite: false,
      view: buildOperationalView({}, new Date().toISOString()),
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  if (BLOCKED_FIELDS.some((field) => field in body)) {
    return res.status(403).json({
      ok: false,
      code: 'FORBIDDEN_FIELD',
      message: 'This workspace cannot activate a price, send a partner message, or record an amount owed.',
      productionWrite: false,
    });
  }

  const result = applyCommercialAction(body as CommercialAction, new Date().toISOString());
  if (!result.ok) {
    return res.status(400).json({ ...result, productionWrite: false, persistence: 'process_fixture' });
  }
  return res.status(200).json({
    ...result,
    persistence: 'process_fixture',
    productionWrite: false,
    view: buildOperationalView({}, new Date().toISOString()),
  });
}
