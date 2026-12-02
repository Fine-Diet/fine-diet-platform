import type { NextApiRequest, NextApiResponse } from 'next';

import { rejectBearerCredential } from '@/lib/memberApi/v1/bearerRefusal';
import { MemberApiError } from '@/lib/memberApi/v1/errors';
import { memberApiReadsEnabled } from '@/lib/memberApi/v1/flags';

export function sendMemberError(res: NextApiResponse, error: unknown): void {
  if (error instanceof MemberApiError) {
    if (error.retryAfterSeconds != null) {
      res.setHeader('Retry-After', String(error.retryAfterSeconds));
    }
    res.status(error.httpStatus).json({ error: error.code, message: error.message });
    return;
  }
  res.status(500).json({ error: 'unavailable', message: 'Request failed.' });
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
    const limit = req.query.limit == null ? undefined : Number(req.query.limit);
    const result = await memberApiForRequest().searchFoods(ctx, req.query.q, limit);
    res.status(200).json(result);
  } catch (error) {
    sendMemberError(res, error);
  }
}
