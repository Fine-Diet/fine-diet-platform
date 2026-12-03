import { EXTERNAL_SCOPES } from '@/lib/memberApi/oauth/constants';

import { parseClientAllowlist, type PublicOauthClient } from './clients';

/**
 * Configuration the production ChatGPT client must meet when an operator
 * registers it later. This module does not register a client and does not
 * read or write MEMBER_OAUTH_CLIENTS.
 */
export const PRODUCTION_CHATGPT_CLIENT_ID = 'chatgpt-production';
export const PRODUCTION_CHATGPT_REDIRECT_URI = 'https://chatgpt.com/connector_platform_oauth_redirect';

export const PRODUCTION_CHATGPT_OAUTH_CLIENT_REQUIREMENTS = {
  application_type: 'native',
  token_endpoint_auth_method: 'none',
  redirect_uris: [PRODUCTION_CHATGPT_REDIRECT_URI],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  scopes: EXTERNAL_SCOPES,
} as const;

/** Allowlist JSON for an operator-chosen public client id. Not a registration. */
export function productionChatGptAllowlistEntry(clientId: string): PublicOauthClient {
  const [client] = parseClientAllowlist(JSON.stringify([
    {
      client_id: clientId,
      redirect_uris: [PRODUCTION_CHATGPT_REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      application_type: 'native',
    },
  ]));
  return client;
}
