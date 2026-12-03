import type { IncomingMessage, ServerResponse } from 'http';

import { OAUTH_MOUNT_PATH } from './constants';
import type { OauthProvider } from './provider';

const AUTHORIZATION_SERVER_METADATA = '/.well-known/oauth-authorization-server';

/**
 * Public RFC 8414 path for an issuer that itself has a path.
 * `https://host/api/member/oauth` is published at
 * `https://host/.well-known/oauth-authorization-server/api/member/oauth`.
 */
export function authorizationServerMetadataPath(prefix = OAUTH_MOUNT_PATH): string {
  return `${AUTHORIZATION_SERVER_METADATA}${prefix}`;
}

function splitUrl(url: string): { path: string; query: string } {
  const noHash = url.split('#')[0] ?? url;
  const queryAt = noHash.indexOf('?');
  if (queryAt === -1) return { path: noHash, query: '' };
  return { path: noHash.slice(0, queryAt), query: noHash.slice(queryAt) };
}

export function mountOauthRequest(req: IncomingMessage, prefix = OAUTH_MOUNT_PATH): void {
  const url = req.url ?? '/';
  const { path, query } = splitUrl(url);
  const trimmed = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  if (trimmed === authorizationServerMetadataPath(prefix)) {
    (req as IncomingMessage & { originalUrl?: string }).originalUrl =
      `${prefix}${AUTHORIZATION_SERVER_METADATA}${query}`;
    req.url = `${AUTHORIZATION_SERVER_METADATA}${query}`;
    return;
  }
  if (url === prefix || url.startsWith(`${prefix}/`) || url.startsWith(`${prefix}?`)) {
    (req as IncomingMessage & { originalUrl?: string }).originalUrl = url;
    const next = url.slice(prefix.length);
    req.url = next.startsWith('/') ? next : `/${next}`;
  }
}

export function dispatchMountedOauth(
  provider: OauthProvider,
  req: IncomingMessage,
  res: ServerResponse,
  prefix = OAUTH_MOUNT_PATH,
): void {
  mountOauthRequest(req, prefix);
  provider.callback()(req, res);
}
