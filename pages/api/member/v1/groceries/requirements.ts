import type { NextApiRequest, NextApiResponse } from 'next';

import { memberApiReadsEnabled } from '@/lib/memberApi/v1/flags';
import { rejectBearerCredential } from '@/lib/memberApi/v1/bearerRefusal';
import { sendMemberError } from '@/pages/api/member/v1/foods/search';

function one(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'GET' || !memberApiReadsEnabled()) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (rejectBearerCredential(req, res)) return;
  try {
    const { getCurrentUserWithRoleFromApi } = await import('@/lib/authServer');
    const { memberApiForRequest, memberContextFromAuthUser } = await import('@/lib/memberApi/v1/runtime');
    const user = await getCurrentUserWithRoleFromApi(req, res);
    if (!user) {
      res.status(401).json({ error: 'not_authorized', message: 'Not authorized.' });
      return;
    }
    const ctx = await memberContextFromAuthUser(user.id);
    const result = await memberApiForRequest().getGroceryRequirements(
      ctx,
      one(req.query.plan_id),
      one(req.query.date_start),
      one(req.query.date_end),
    );
    res.status(200).json(result);
  } catch (error) {
    sendMemberError(res, error);
  }
}
