import type { NextApiRequest, NextApiResponse } from 'next';

import { rejectBearerCredential } from '@/lib/memberApi/v1/bearerRefusal';
import { confirmTokenMatches } from '@/lib/memberApi/v1/confirmCsrf';
import { MemberApiError } from '@/lib/memberApi/v1/errors';
import { canaryAccountAllowed } from '@/lib/memberApi/oauth/canaryAccount';
import { memberApiWritesEnabled } from '@/lib/memberApi/v1/flags';
import { sendMemberError } from '@/pages/api/member/v1/foods/search';

const PREVIEW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Confirms a preview only when the first-party page issued a matching CSRF
 * cookie. A session cookie alone is not confirmation. A browser form returns
 * to the review page. JSON clients keep the status codes and bodies.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  if (req.method !== 'POST') {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (!memberApiWritesEnabled()) {
    const { getCurrentUserWithRoleFromApi } = await import('@/lib/authServer');
    const signedIn = await getCurrentUserWithRoleFromApi(req, res);
    if (!canaryAccountAllowed(signedIn?.id)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
  }
  if (rejectBearerCredential(req, res)) return;
  const body = (req.body ?? {}) as { preview_id?: unknown; csrf_token?: unknown; response?: unknown };
  const previewId = typeof body.preview_id === 'string' ? body.preview_id : '';
  const page = wantsPage(req, body.response);
  if (!confirmTokenMatches(req.cookies?.fd_member_confirm, previewId, body.csrf_token)) {
    if (page && PREVIEW_ID.test(previewId)) {
      sendPage(res, previewId, 'reload');
      return;
    }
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
    if (page && PREVIEW_ID.test(result.preview_id)) {
      sendPage(res, result.preview_id, 'approved');
      return;
    }
    res.status(200).json(result);
  } catch (error) {
    if (page && error instanceof MemberApiError && error.code === 'expired' && PREVIEW_ID.test(previewId)) {
      sendPage(res, previewId, 'expired');
      return;
    }
    sendMemberError(res, error);
  }
}

function wantsPage(req: NextApiRequest, response: unknown): boolean {
  if (response === 'page') return true;
  const accept = req.headers?.accept;
  const value = Array.isArray(accept) ? accept.join(',') : String(accept ?? '');
  return value.includes('text/html');
}

function sendPage(res: NextApiResponse, previewId: string, result: 'approved' | 'expired' | 'reload'): void {
  const location = `/app/log/confirm/${previewId}?result=${result}`;
  res.redirect(303, location);
}
