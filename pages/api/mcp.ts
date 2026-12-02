import type { NextApiRequest, NextApiResponse } from 'next';

import { looksLikeSupabaseCredential } from '@/lib/memberApi/oauth/containment';
import { productionMemberMcpDecision } from '@/lib/memberApi/v1/productionMcpGate';
import { closedMcpHeader, qaChallengeHeader, qaMemberMcpDecision } from '@/lib/memberApi/v1/qaMcpGate';

/**
 * Closed unless the QA preview gate or the production gate is open. Those
 * gates are mutually exclusive. A closed route returns 401 with no
 * resource_metadata and does not dispatch tools.
 */
export const config = {
  api: {
    bodyParser: false,
  },
};

function bearer(req: NextApiRequest): string {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return '';
  const [scheme, value] = header.split(' ');
  if (scheme !== 'Bearer' || !value) return '';
  return value.trim();
}

function writeClosed(req: NextApiRequest, res: NextApiResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('WWW-Authenticate', closedMcpHeader());
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.status(401).json({ error: 'member_mcp_unavailable' });
}

export default function handler(req: NextApiRequest, res: NextApiResponse): void | Promise<void> {
  const qa = qaMemberMcpDecision(process.env);
  const production = productionMemberMcpDecision(process.env);
  if (qa.open && production.open) {
    writeClosed(req, res);
    return;
  }
  const decision = qa.open ? qa : production.open ? production : null;
  if (!decision) {
    writeClosed(req, res);
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const presented = bearer(req);
  res.setHeader('WWW-Authenticate', qaChallengeHeader(decision.metadataUrl));
  if (!presented || looksLikeSupabaseCredential(presented)) {
    res.status(401).json({ error: 'invalid_token' });
    return;
  }
  return dispatchQaMemberMcp(req, res);
}

async function dispatchQaMemberMcp(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  try {
    const { qaMcpDependencies } = await import('@/lib/memberApi/v1/qaMcpRuntime');
    const { serveGatedMemberMcp } = await import('@/lib/memberApi/v1/gatedMcpTransport');
    const deps = await qaMcpDependencies();
    await serveGatedMemberMcp(deps, req, res);
  } catch {
    if (!res.headersSent) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(401).json({ error: 'invalid_token' });
    }
  }
}
