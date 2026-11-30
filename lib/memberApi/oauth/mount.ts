import type { IncomingMessage, ServerResponse } from 'http';

import { OAUTH_MOUNT_PATH } from './constants';
import type { OauthProvider } from './provider';

export function mountOauthRequest(req: IncomingMessage, prefix = OAUTH_MOUNT_PATH): void {
  const url = req.url ?? '/';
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
