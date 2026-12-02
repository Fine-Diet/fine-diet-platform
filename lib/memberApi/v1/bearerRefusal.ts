import type { NextApiRequest, NextApiResponse } from 'next';

/** Cookie routes refuse a bearer. The Authorization header is not a session. */
export function rejectBearerCredential(req: NextApiRequest, res: NextApiResponse): boolean {
  const authorization = req.headers?.authorization;
  if (typeof authorization !== 'string' || authorization.trim() === '') return false;
  res.setHeader('Cache-Control', 'no-store');
  res.status(401).json({ error: 'not_authorized', message: 'Not authorized.' });
  return true;
}
