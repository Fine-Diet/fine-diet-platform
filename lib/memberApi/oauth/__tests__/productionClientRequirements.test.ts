import { parseClientAllowlist } from '../clients';
import {
  PRODUCTION_CHATGPT_CLIENT_ID,
  PRODUCTION_CHATGPT_OAUTH_CLIENT_REQUIREMENTS,
  PRODUCTION_CHATGPT_REDIRECT_URI,
  productionChatGptAllowlistEntry,
} from '../productionClientRequirements';

describe('production ChatGPT client requirements', () => {
  it('describes a public client and does not register one', () => {
    expect(PRODUCTION_CHATGPT_OAUTH_CLIENT_REQUIREMENTS).toEqual({
      application_type: 'native',
      token_endpoint_auth_method: 'none',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scopes: ['food.read', 'journal.read', 'journal.write'],
    });
    expect(PRODUCTION_CHATGPT_REDIRECT_URI).toBe('https://chatgpt.com/connector_platform_oauth_redirect');
    expect(JSON.stringify(PRODUCTION_CHATGPT_OAUTH_CLIENT_REQUIREMENTS)).not.toContain('food.write');
    expect(process.env.MEMBER_OAUTH_CLIENTS ?? '').not.toContain(PRODUCTION_CHATGPT_REDIRECT_URI);

    const client = productionChatGptAllowlistEntry(PRODUCTION_CHATGPT_CLIENT_ID);
    expect(client).toEqual({
      client_id: 'chatgpt-production',
      redirect_uris: [PRODUCTION_CHATGPT_REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      application_type: 'native',
    });
    expect(client).not.toHaveProperty('client_secret');
  });

  it('refuses a client secret in the requirements builder path', () => {
    expect(() => parseClientAllowlist(JSON.stringify([
      {
        client_id: 'operator-chosen-id',
        client_secret: 'nope',
        redirect_uris: [PRODUCTION_CHATGPT_REDIRECT_URI],
      },
    ]))).toThrow(/secret/);
  });
});
