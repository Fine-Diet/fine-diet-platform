import type { NextApiRequest, NextApiResponse } from 'next';

import { mcpExternalExposureAllowed } from '@/lib/memberApi/v1/oauthContainment';

/**
 * Streamable HTTP entry for Member MCP. Tool execution stays unwired:
 * Supabase OAuth tokens are not resource-contained, and this route does not
 * accept a browser session or a Supabase user token.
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
