import type { NextApiRequest, NextApiResponse } from 'next';

import { rejectBearerCredential } from '@/lib/memberApi/v1/bearerRefusal';
import { confirmTokenMatches } from '@/lib/memberApi/v1/confirmCsrf';
import { memberApiWritesEnabled } from '@/lib/memberApi/v1/flags';
import { sendMemberError } from '@/pages/api/member/v1/foods/search';

/**
 * Confirms a preview only when the first-party page issued a matching CSRF
 * cookie. A session cookie alone is not confirmation.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST' || !memberApiWritesEnabled()) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (rejectBearerCredential(req, res)) return;
  const body = (req.body ?? {}) as { preview_id?: unknown; csrf_token?: unknown };
  const previewId = typeof body.preview_id === 'string' ? body.preview_id : '';
  if (!confirmTokenMatches(req.cookies?.fd_member_confirm, previewId, body.csrf_token)) {
    res.status(403).json({ error: 'not_authorized', message: 'Confirmation must come from the review page.' });
    return;
  }
  try {
    const { getCurrentUserWithRoleFromApi } = await import('@/lib/authServer');
    const { memberApiForRequest, memberContextFromAuthUser } = await import('@/lib/memberApi/v1/runtime');
    const user = await getCurrentUserWithRoleFromApi(req, res);
    if (!user) {
      res.status(401).json({ error: 'not_authorized', message: 'Not authorized.' });
      return;
    }
    const ctx = await memberContextFromAuthUser(user.id);
    const result = await memberApiForRequest().confirmSignedInPreview(ctx, body.preview_id);
    res.status(200).json(result);
  } catch (error) {
    sendMemberError(res, error);
  }
}
