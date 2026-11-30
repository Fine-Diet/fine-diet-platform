import type { NextApiRequest, NextApiResponse } from 'next';

import { qaMemberMcpDecision } from '@/lib/memberApi/v1/qaMcpGate';

/**
 * Protected-resource metadata for a private QA preview. Production and every
 * other environment get 404 and no document.
 */
export default function handler(req: NextApiRequest, res: NextApiResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const decision = qaMemberMcpDecision(process.env);
  if (!decision.open) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.status(200).json(decision.metadata);
}
