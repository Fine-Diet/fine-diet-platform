import type { NextApiRequest, NextApiResponse } from 'next';

import handler from './[...path]';

export const config = {
  api: {
    bodyParser: false,
  },
};

/**
 * RFC 8414 metadata for the Member OAuth issuer.
 *
 * Next's rewrite delivers
 * `/.well-known/oauth-authorization-server/api/member/oauth` here. On Vercel
 * the function still sees that public path in `req.url`, and the provider
 * only serves metadata at `/.well-known/oauth-authorization-server`. Force
 * that path before the mounted handler runs.
 */
export default function authorizationServerMetadata(
  req: NextApiRequest,
  res: NextApiResponse,
): void | Promise<void> {
  const query = req.url?.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  req.url = `/.well-known/oauth-authorization-server${query}`;
  (req as NextApiRequest & { originalUrl?: string }).originalUrl =
    `/api/member/oauth/.well-known/oauth-authorization-server${query}`;
  return handler(req, res);
}
