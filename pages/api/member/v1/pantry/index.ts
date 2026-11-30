import type { NextApiRequest, NextApiResponse } from 'next';

import { memberApiReadsEnabled, memberApiWritesEnabled } from '@/lib/memberApi/v1/flags';
import { rejectBearerCredential } from '@/lib/memberApi/v1/bearerRefusal';
import { sendMemberError } from '@/pages/api/member/v1/foods/search';

export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  const reading = req.method === 'GET';
  const writing = req.method === 'POST';
  if ((reading && !memberApiReadsEnabled()) || (writing && !memberApiWritesEnabled()) || (!reading && !writing)) {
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
    const api = memberApiForRequest();
    const result = reading
      ? await api.listPantry(ctx)
      : await api.previewSetPantry(ctx, req.body ?? {});
    res.status(200).json(result);
  } catch (error) {
    sendMemberError(res, error);
  }
}
