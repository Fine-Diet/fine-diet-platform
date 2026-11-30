import type { NextApiRequest, NextApiResponse } from 'next';

import { mcpExternalExposureAllowed } from '@/lib/memberApi/v1/oauthContainment';

/**
 * Public Member MCP stays closed. It does not dispatch tools, read a session,
 * or accept a bearer. The OAuth verifier is connected only from
 * `startGatedMemberMcp`, which binds 127.0.0.1 for an isolated synthetic proof.
 * `mcpExternalExposureAllowed()` stays false, and this response does not
 * publish resource metadata.
 */
export default function handler(req: NextApiRequest, res: NextApiResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('WWW-Authenticate', 'Bearer realm="fine-diet-member", error="invalid_token"');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  if (mcpExternalExposureAllowed()) {
    res.status(401).json({ error: 'member_mcp_unavailable' });
    return;
  }
  res.status(401).json({ error: 'member_mcp_unavailable' });
}
