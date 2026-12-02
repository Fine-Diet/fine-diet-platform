import type { NextApiRequest, NextApiResponse } from 'next';

import { rejectBearerCredential } from '@/lib/memberApi/v1/bearerRefusal';
import { memberOauthEnabled } from '@/lib/memberApi/oauth/flags';

/**
 * Finishes a consent interaction for the signed-in member. The account id
 * comes from the existing Supabase cookie session. The Supabase tokens are
 * not returned to the client.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST' || !memberOauthEnabled()) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (rejectBearerCredential(req, res)) return;
  try {
    const { getCurrentUserWithRoleFromApi } = await import('@/lib/authServer');
    const { getMemberOauthRuntime } = await import('@/lib/memberApi/oauth/runtime');
    const { applyMemberConsent } = await import('@/lib/memberApi/oauth/provider');
    const user = await getCurrentUserWithRoleFromApi(req, res);
    if (!user) {
      res.status(401).json({ error: 'not_authorized', message: 'Not authorized.' });
      return;
    }
    const body = (req.body ?? {}) as { scopes?: unknown; uid?: unknown };
    const rawScopes = body.scopes;
    const approved = (Array.isArray(rawScopes) ? rawScopes : typeof rawScopes === 'string' ? [rawScopes] : [])
      .filter((scope): scope is string => typeof scope === 'string' && scope.length > 0);
    const runtime = await getMemberOauthRuntime();
    const details = await runtime.provider.interactionDetails(req, res);
    if (typeof body.uid !== 'string' || body.uid !== details.uid) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    await applyMemberConsent(runtime.provider, req, res, {
      accountId: user.id,
      approvedScopes: approved,
      resource: runtime.resource,
    });
  } catch {
    if (!res.headersSent) {
      res.status(400).json({ error: 'invalid_request' });
    }
  }
}
