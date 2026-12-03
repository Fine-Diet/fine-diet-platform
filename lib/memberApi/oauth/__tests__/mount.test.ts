import type { IncomingMessage } from 'http';
import { createRequire } from 'module';

import { OAUTH_MOUNT_PATH } from '../constants';
import { authorizationServerMetadataPath, mountOauthRequest } from '../mount';

const require = createRequire(__filename);
const nextConfig = require('../../../../next.config.js') as {
  rewrites: () => Promise<Array<{ source: string; destination: string }>>;
};

function request(url: string): IncomingMessage {
  return { url } as IncomingMessage;
}

describe('oauth discovery routing', () => {
  it('publishes the canonical RFC 8414 path for the member issuer', () => {
    expect(authorizationServerMetadataPath()).toBe(
      '/.well-known/oauth-authorization-server/api/member/oauth',
    );
  });

  it('maps the public discovery path onto the provider metadata route', () => {
    const req = request('/.well-known/oauth-authorization-server/api/member/oauth');
    mountOauthRequest(req);
    expect(req.url).toBe('/.well-known/oauth-authorization-server');
    expect((req as IncomingMessage & { originalUrl?: string }).originalUrl).toBe(
      '/api/member/oauth/.well-known/oauth-authorization-server',
    );
  });

  it('keeps a query string on the public discovery path', () => {
    const req = request('/.well-known/oauth-authorization-server/api/member/oauth/?n=1');
    mountOauthRequest(req);
    expect(req.url).toBe('/.well-known/oauth-authorization-server?n=1');
  });

  it('still strips the mount prefix for the direct metadata and token routes', () => {
    const metadata = request(`${OAUTH_MOUNT_PATH}/.well-known/oauth-authorization-server`);
    mountOauthRequest(metadata);
    expect(metadata.url).toBe('/.well-known/oauth-authorization-server');

    const token = request(`${OAUTH_MOUNT_PATH}/token`);
    mountOauthRequest(token);
    expect(token.url).toBe('/token');
  });

  it('leaves an unrelated path unchanged', () => {
    const req = request('/api/mcp');
    mountOauthRequest(req);
    expect(req.url).toBe('/api/mcp');
  });

  it('rewrites the canonical route to the metadata handler', async () => {
    const rewrites = await nextConfig.rewrites();
    expect(rewrites).toEqual(expect.arrayContaining([
      {
        source: '/.well-known/oauth-authorization-server/api/member/oauth',
        destination: '/api/member/oauth/authorization-server-metadata',
      },
    ]));
  });
});
