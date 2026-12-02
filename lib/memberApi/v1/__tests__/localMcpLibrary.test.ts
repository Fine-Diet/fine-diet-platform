import { MemoryConfirmationStore } from '../confirmationStore';
import { createMemberApi, type MemberContext, type MemberFood } from '../foodLogService';
import { connectLocalMemberMcp, startLocalMemberMcp } from '../localMcp';

const PERSON = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function api() {
  const foods = new Map<string, MemberFood>();
  return createMemberApi({
    now: () => new Date('2026-06-02T15:00:00.000Z'),
    lookupGrant: async () => ({ allowed: true }),
    searchFoods: async () => [],
    getFood: async (id) => foods.get(id) ?? null,
    commitDraft: async () => { throw new Error('flat commit'); },
    listIntakeDay: async () => [],
    getEntry: async () => null,
    updateEntry: async () => null,
    deleteEntry: async () => false,
    createPersonalFood: async (_personId, input) => {
      const food: MemberFood = {
        id: input.id,
        name: input.name,
        brandName: null,
        servingSizeG: input.servingG,
        servingUnit: 'g',
        measures: [],
        calories: input.calories,
        proteinG: input.proteinG,
        carbsG: input.carbsG,
        fatG: input.fatG,
        fiberG: input.fiberG,
        sourceType: 'user',
        sourceProvider: 'fine_diet',
        confidence: 'low',
        verified: false,
        updatedAt: '2026-06-02T15:00:00.000Z',
      };
      foods.set(food.id, food);
      return { id: food.id, name: food.name };
    },
    store: new MemoryConfirmationStore(),
  });
}

const ctx: MemberContext = {
  authUserId: 'auth-a',
  personId: PERSON,
  connectionId: 'test',
  scopes: ['food.read', 'food.write', 'journal.read', 'journal.write'],
  grantSource: 'entitlement',
};

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  const block = result.content.find((item) => item.type === 'text');
  return block?.text ?? '';
}

describe('local MCP SDK harness for A2', () => {
  it('previews a personal food and refuses an unconfirmed commit on loopback', async () => {
    const local = await startLocalMemberMcp(api(), ctx, { library: true });
    const client = await connectLocalMemberMcp(local.url);
    try {
      const listed = await client.listTools();
      const names = listed.tools.map((tool) => tool.name).sort();
      expect(names).toEqual([
        'commit_food_log',
        'correct_food_log_entry',
        'correct_saved_meal_log',
        'create_personal_food',
        'get_food_log',
        'log_saved_meal',
        'preview_food_log',
        'save_saved_meal',
        'search_foods',
        'undo_food_log_entry',
      ]);
      const preview = await client.callTool({
        name: 'create_personal_food',
        arguments: {
          name: 'Oat bowl',
          serving_g: 100,
          origin: 'member',
          evidence_class: 'manual',
          nutrients: { calories: 180, protein_g: 6, carbs_g: 30, fat_g: 4 },
        },
      });
      const previewText = textOf(preview as { content: Array<{ type: string; text?: string }> });
      const body = JSON.parse(previewText.slice(previewText.indexOf('{'))) as {
        confirmation?: { path?: string };
        preview_id?: string;
      };
      expect(body.confirmation?.path).toContain('/app/log/confirm/');
      const denied = await client.callTool({
        name: 'commit_food_log',
        arguments: { preview_id: body.preview_id, idempotency_key: 'mcp-a2-key' },
      });
      expect(textOf(denied as { content: Array<{ type: string; text?: string }> })).toMatch(/not confirmed/i);
    } finally {
      await client.close();
      await local.close();
    }
  });
});
