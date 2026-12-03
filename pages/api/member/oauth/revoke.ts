import type { NextApiRequest, NextApiResponse } from 'next';

import { revokeClientGrants } from '@/lib/memberApi/oauth/adapter';
import { canaryAccountAllowed } from '@/lib/memberApi/oauth/canaryAccount';
import { memberOauthEnabled } from '@/lib/memberApi/oauth/flags';
import { rejectBearerCredential } from '@/lib/memberApi/v1/bearerRefusal';

/**
 * Revokes every grant this signed-in member issued to one allowlisted client.
 * Cookie session only. Does not accept the client's access token as proof.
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
    const user = await getCurrentUserWithRoleFromApi(req, res);
    if (!user || !canaryAccountAllowed(user.id)) {
      res.status(user ? 404 : 401).json({ error: user ? 'not_found' : 'not_authorized', message: user ? undefined : 'Not authorized.' });
      return;
    }
    const clientId = (req.body ?? {}).client_id;
    if (typeof clientId !== 'string' || !clientId) {
      res.status(400).json({ error: 'invalid_request' });
      return;
    }
    const runtime = await getMemberOauthRuntime();
    const revoked = await revokeClientGrants(runtime.store, user.id, clientId);
    res.status(200).json({ revoked });
  } catch {
    if (!res.headersSent) res.status(503).json({ error: 'unavailable' });
  }
}
