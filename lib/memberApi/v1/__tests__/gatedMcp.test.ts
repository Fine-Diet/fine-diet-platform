import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import type { OauthProvider } from '@/lib/memberApi/oauth/provider';

import { MemoryConfirmationStore } from '../confirmationStore';
import { externalToolNames } from '../externalTools';
import { createMemberApi } from '../foodLogService';
import { startGatedMemberMcp } from '../gatedMcpTransport';

const RESOURCE = 'https://member.example.test/api/mcp';
const PERSON_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PERSON_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function token(scope: string, accountId: string, aud: string = RESOURCE) {
  return {
    accountId,
    clientId: 'synthetic-public',
    grantId: `grant-${accountId}`,
    scope,
    aud,
    isExpired: false,
  };
}

function provider(): OauthProvider {
  const rows = new Map<string, ReturnType<typeof token>>([
    ['opaque-food-a', token('food.read', 'auth-a')],
    ['opaque-journal-b', token('journal.write', 'auth-b')],
    ['opaque-food-write', token('food.write', 'auth-a')],
    ['opaque-other', token('food.read', 'auth-a', 'https://member.example.test/api/other')],
  ]);
  return {
    AccessToken: {
      async find(presented: string) {
        return rows.get(presented);
      },
    },
  } as unknown as OauthProvider;
}

describe('gated member MCP transport', () => {
  it('keeps external tools inside the token scopes and the token person', () => {
    expect(externalToolNames(['food.read'])).toEqual(['search_foods']);
    expect(externalToolNames(['journal.write'])).toEqual([
      'preview_food_log',
      'commit_food_log',
      'correct_food_log_entry',
      'undo_food_log_entry',
    ]);
    expect(externalToolNames(['food.read', 'food.write', 'plan.write', 'grocery.write'])).toEqual(['search_foods']);
  });

  it('serves only the permitted manifest and refuses another account, a JWT, and food.write', async () => {
    const seen: string[] = [];
    const api = createMemberApi({
      now: () => new Date('2026-06-02T15:00:00.000Z'),
      lookupGrant: async () => ({ allowed: true }),
      searchFoods: async (_query, personId) => {
        seen.push(personId);
        return [];
      },
      getFood: async () => null,
      commitDraft: async () => { throw new Error('unused'); },
      listIntakeDay: async () => [],
      getEntry: async () => null,
      updateEntry: async () => null,
      deleteEntry: async () => false,
      store: new MemoryConfirmationStore(),
    });
    const gated = await startGatedMemberMcp({
      api,
      provider: provider(),
      resource: RESOURCE,
      resolvePerson: async (authUserId) => ({
        personId: authUserId === 'auth-a' ? PERSON_A : authUserId === 'auth-b' ? PERSON_B : null,
      }),
      resolveJournal: async () => ({ allowed: true, grantSource: 'entitlement' }),
    });
    const connect = async (bearer: string) => {
      const client = new Client({ name: 'gated-test', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(gated.url), {
        requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
      });
      await client.connect(transport);
      return client;
    };
    try {
      const cookieOnly = await fetch(gated.url, { headers: { cookie: 'sb-access-token=session' } });
      expect(cookieOnly.status).toBe(401);
      const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.signature';
      const jwtResponse = await fetch(gated.url, { headers: { Authorization: `Bearer ${jwt}` } });
      expect(jwtResponse.status).toBe(401);

      const food = await connect('opaque-food-a');
      const listed = await food.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(['search_foods']);
      await food.callTool({
        name: 'search_foods',
        arguments: { q: 'oats', person_id: PERSON_B },
      });
      expect(seen).toEqual([PERSON_A]);

      const journal = await connect('opaque-journal-b');
      const journalTools = await journal.listTools();
      expect(journalTools.tools.map((tool) => tool.name)).not.toContain('search_foods');
      expect(journalTools.tools.map((tool) => tool.name)).not.toContain('create_personal_food');
      await expect(connect('opaque-food-write')).rejects.toThrow();
      await expect(connect('opaque-other')).rejects.toThrow();
      await food.close();
      await journal.close();
    } finally {
      await gated.close();
    }
  });
});
