import type { NextApiRequest, NextApiResponse } from 'next';

import { requireRoleFromApi } from '@/lib/authServer';
import { parseCommercialAction } from '@/lib/commercial/actionSchema';
import { buildOperationalView } from '@/lib/commercial/operationalView';
import { applyCommercialAction, commercialPersistence } from '@/lib/commercial/workspace';

async function persistenceFields() {
  const persistence = await commercialPersistence();
  return {
    persistence: persistence.kind,
    durable: persistence.durable,
    localFile: false as const,
    productionWrite: false as const,
    hostedDatabaseWrite: false as const,
    blocked: persistence.blocked,
  };
}

const BLOCKED_FIELDS = ['stripePriceId', 'activate', 'send', 'payout', 'amountOwed'];

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const user = await requireRoleFromApi(req, res, ['admin']);
  if (!user) return;

  if (req.method === 'GET') {
    return res.status(200).json({
      ...(await persistenceFields()),
      view: await buildOperationalView({}, new Date().toISOString()),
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

  const parsed = parseCommercialAction(body);
  if (!parsed.ok) {
    return res.status(400).json({ ...parsed, productionWrite: false, hostedDatabaseWrite: false });
  }
  const result = await applyCommercialAction(parsed.action, new Date().toISOString(), {
    id: user.id,
    role: user.role,
  });
  if (!result.ok) {
    return res.status(400).json({ ...result, ...(await persistenceFields()) });
  }
  return res.status(200).json({
    ...result,
    ...(await persistenceFields()),
    view: await buildOperationalView({}, new Date().toISOString()),
  });
}
