import type { NextApiRequest, NextApiResponse } from 'next';

import { memberOauthEnabled } from '@/lib/memberApi/oauth/flags';

export const config = {
  api: {
    bodyParser: false,
  },
};

/**
 * OAuth 2.1 authorization server for the Member API resource.
 * Disabled unless MEMBER_OAUTH_ENABLED is the string "true".
 * This route does not accept a Supabase session as a client credential.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  if (!memberOauthEnabled()) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  try {
    const { getMemberOauthRuntime } = await import('@/lib/memberApi/oauth/runtime');
    const { dispatchMountedOauth } = await import('@/lib/memberApi/oauth/mount');
    const runtime = await getMemberOauthRuntime();
    dispatchMountedOauth(runtime.provider, req, res);
  } catch {
    if (!res.headersSent) {
      res.status(503).json({ error: 'unavailable' });
    }
  }
}
