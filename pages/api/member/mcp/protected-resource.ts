import type { NextApiRequest, NextApiResponse } from 'next';

import { productionMemberMcpDecision } from '@/lib/memberApi/v1/productionMcpGate';
import { qaMemberMcpDecision } from '@/lib/memberApi/v1/qaMcpGate';

/**
 * Protected-resource metadata for an open QA preview or the production gate.
 * Every other environment gets 404 and no document.
 */
export default function handler(req: NextApiRequest, res: NextApiResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  const qa = qaMemberMcpDecision(process.env);
  const production = productionMemberMcpDecision(process.env);
  const decision = qa.open && !production.open ? qa : production.open && !qa.open ? production : null;
  if (!decision) {
    res.status(404).json({ error: 'not_found' });
    return;
  }
  res.status(200).json(decision.metadata);
}
