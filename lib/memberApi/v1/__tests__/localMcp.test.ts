import { createMemberApi, type MemberContext } from '../foodLogService';
import { MemoryConfirmationStore } from '../confirmationStore';
import { connectLocalMemberMcp, startLocalMemberMcp } from '../localMcp';

const PERSON = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CHICKEN = '11111111-1111-4111-8111-111111111111';

function api() {
  return createMemberApi({
    now: () => new Date('2026-06-02T15:00:00.000Z'),
    lookupGrant: async () => ({ allowed: true }),
    searchFoods: async () => [{
      id: CHICKEN,
      name: 'Roasted chicken',
      brandName: null,
      servingSizeG: 100,
      servingUnit: 'g',
      measures: [],
      calories: 200,
      proteinG: 10,
      carbsG: 0,
      fatG: 5,
      fiberG: 0,
      sourceType: 'common',
      sourceProvider: 'usda',
      confidence: 'high',
      verified: true,
      updatedAt: '2026-01-01T00:00:00.000Z',
    }],
    getFood: async (id) => id === CHICKEN ? {
      id: CHICKEN,
      name: 'Roasted chicken',
      brandName: null,
      servingSizeG: 100,
      servingUnit: 'g',
      measures: [],
      calories: 200,
      proteinG: 10,
      carbsG: 0,
      fatG: 5,
      fiberG: 0,
      sourceType: 'common',
      sourceProvider: 'usda',
      confidence: 'high',
      verified: true,
      updatedAt: '2026-01-01T00:00:00.000Z',
    } : null,
    commitDraft: async (_personId, input) => ({
      alreadyCommitted: false,
      entries: input.entries.map((entry) => ({
        id: entry.draftEntryId,
        type: 'intake',
        occurredAt: input.occurredAt,
        updatedAt: '2026-06-01T18:00:00.000Z',
        quantityG: 150,
        payload: { ...entry.payload, quantity: 1.5 },
      })),
    }),
    listIntakeDay: async () => [],
    getEntry: async () => null,
    updateEntry: async () => null,
    deleteEntry: async () => false,
    store: new MemoryConfirmationStore(),
  });
}

const ctx: MemberContext = {
  authUserId: 'auth-a',
  personId: PERSON,
  connectionId: 'test',
  scopes: ['food.read', 'journal.read', 'journal.write'],
  grantSource: 'entitlement',
};

describe('local MCP SDK harness', () => {
  it('lists and calls the six A1 tools without opening the public route', async () => {
    const local = await startLocalMemberMcp(api(), ctx);
    const client = await connectLocalMemberMcp(local.url);
    try {
      const listed = await client.listTools();
      const names = listed.tools.map((tool) => tool.name).sort();
      expect(names).toEqual([
        'commit_food_log',
        'correct_food_log_entry',
        'get_food_log',
        'preview_food_log',
        'search_foods',
        'undo_food_log_entry',
      ]);
      const search = await client.callTool({ name: 'search_foods', arguments: { q: 'chicken', limit: 5 } });
      const searchText = JSON.parse((search.content as Array<{ text: string }>)[0].text);
      expect(searchText.results[0].id).toBe(CHICKEN);
      const preview = await client.callTool({
        name: 'preview_food_log',
        arguments: {
          items: [{ food_id: CHICKEN, quantity: 150, unit: 'g' }],
          occurred_at: '2026-06-02T03:30:00.000Z',
          time_zone: 'America/Chicago',
        },
      });
      const previewText = (preview.content as Array<{ text: string }>)[0].text;
      const previewBody = JSON.parse(previewText.slice(previewText.indexOf('{')));
      expect(previewBody.confirmation.path).toContain('/app/log/confirm/');
      const commit = await client.callTool({
        name: 'commit_food_log',
        arguments: { preview_id: previewBody.preview_id, idempotency_key: 'mcp-key-0001' },
      });
      expect(JSON.parse((commit.content as Array<{ text: string }>)[0].text).error).toMatch(/not confirmed/i);
      const day = await client.callTool({ name: 'get_food_log', arguments: { date: '2026-06-01' } });
      expect(JSON.parse((day.content as Array<{ text: string }>)[0].text).date).toBe('2026-06-01');
      const correct = await client.callTool({
        name: 'correct_food_log_entry',
        arguments: { entry_id: 'missing', expected_version: '2026-06-01T18:00:00.000Z' },
      });
      expect(JSON.parse((correct.content as Array<{ text: string }>)[0].text).error).toBe('Not found.');
      const undo = await client.callTool({
        name: 'undo_food_log_entry',
        arguments: { entry_id: 'missing', expected_version: '2026-06-01T18:00:00.000Z' },
      });
      expect(JSON.parse((undo.content as Array<{ text: string }>)[0].text).error).toBe('Not found.');
    } finally {
      await client.close();
      await local.close();
    }
  });
});
