export interface PublicOauthClient {
  client_id: string;
  redirect_uris: string[];
  grant_types: ['authorization_code', 'refresh_token'];
  response_types: ['code'];
  token_endpoint_auth_method: 'none';
  application_type: 'native';
}

const CLIENT_ID = /^[A-Za-z0-9._-]{1,128}$/;

function isLoopbackHttp(url: URL): boolean {
  return url.protocol === 'http:'
    && (url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]');
}

function exactRedirect(value: unknown): string {
  if (typeof value !== 'string' || value.includes('*') || value.includes('#') || value.includes(' ')) {
    throw new Error('Member OAuth redirect URIs must be exact.');
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Member OAuth redirect URIs must be absolute.');
  }
  if (url.href !== value || url.username || url.password) {
    throw new Error('Member OAuth redirect URIs must be exact.');
  }
  if (url.protocol !== 'https:' && !isLoopbackHttp(url)) {
    throw new Error('Member OAuth redirect URIs must be https or loopback http.');
  }
  return value;
}

/**
 * Operator allowlist. An empty value registers no clients. Open dynamic
 * registration is not accepted here. Clients are public: PKCE S256 is the
 * credential, and a client secret is refused.
 */
export function parseClientAllowlist(raw: string | undefined): PublicOauthClient[] {
  if (raw == null || raw.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Member OAuth client allowlist is not valid JSON.');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('Member OAuth client allowlist must be a JSON array.');
  }
  const seen = new Set<string>();
  return parsed.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Member OAuth client allowlist contains an invalid client.');
    }
    const record = entry as Record<string, unknown>;
    if ('client_secret' in record || 'clientSecret' in record) {
      throw new Error('Member OAuth clients are public and cannot include a client secret.');
    }
    const clientId = record.client_id;
    if (typeof clientId !== 'string' || !CLIENT_ID.test(clientId)) {
      throw new Error('Member OAuth client_id is invalid.');
    }
    if (seen.has(clientId)) throw new Error('Member OAuth client_id is duplicated.');
    seen.add(clientId);
    const redirects = record.redirect_uris;
    if (!Array.isArray(redirects) || redirects.length < 1 || redirects.length > 8) {
      throw new Error('Member OAuth redirect_uris are required.');
    }
    return {
      client_id: clientId,
      redirect_uris: redirects.map(exactRedirect),
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      application_type: 'native',
    };
  });
}
