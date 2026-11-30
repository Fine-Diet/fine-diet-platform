import type { NextApiRequest, NextApiResponse } from 'next';

import { rejectBearerCredential } from '@/lib/memberApi/v1/bearerRefusal';
import { memberApiWritesEnabled } from '@/lib/memberApi/v1/flags';
import { sendMemberError } from '@/pages/api/member/v1/foods/search';

async function authorizedWrite(req: NextApiRequest, res: NextApiResponse) {
  const { getCurrentUserWithRoleFromApi } = await import('@/lib/authServer');
  const { memberApiForRequest, memberContextFromAuthUser } = await import('@/lib/memberApi/v1/runtime');
  const user = await getCurrentUserWithRoleFromApi(req, res);
  if (!user) {
    res.status(401).json({ error: 'not_authorized', message: 'Not authorized.' });
    return null;
  }
  const ctx = await memberContextFromAuthUser(user.id);
  return { api: memberApiForRequest(), ctx };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST' || !memberApiWritesEnabled()) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (rejectBearerCredential(req, res)) return;
  try {
    const ready = await authorizedWrite(req, res);
    if (!ready) return;
    const result = await ready.api.previewFoodLog(ready.ctx, req.body ?? {});
    res.status(200).json(result);
  } catch (error) {
    sendMemberError(res, error);
  }
}
