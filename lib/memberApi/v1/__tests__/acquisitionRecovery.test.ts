import type { PantryOnHandItem } from '@/lib/plans/types';

import { MemoryConfirmationStore } from '../confirmationStore';
import { COMMIT_LEASE_MS } from '../confirmationStore';
import { createMemberApi, type MemberContext } from '../foodLogService';
import {
  commitGroceryPantryTransfer,
  inspectGroceryPantryTransfer,
  type GroceryTransferPort,
  type TransferGroceryItem,
} from '../groceryPantryTransfer';

const PERSON = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const FOOD = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';

class CrashOnceStore extends MemoryConfirmationStore {
  private crashed = false;

  async completeCommit(
    input: Parameters<MemoryConfirmationStore['completeCommit']>[0],
    claimToken: string,
    receipt: Record<string, unknown>,
  ): Promise<boolean> {
    if (!this.crashed) {
      this.crashed = true;
      throw new Error('process died after the pantry write');
    }
    return super.completeCommit(input, claimToken, receipt);
  }
}

function port(): { grocery: GroceryTransferPort; pantry: Map<string, PantryOnHandItem> } {
  const item: TransferGroceryItem = {
    id: ITEM,
    name: 'Oats',
    foodObjectId: FOOD,
    quantity: 2,
    unit: 'cup',
    status: 'pending',
  };
  const pantry = new Map<string, PantryOnHandItem>();
  const ledger = new Map<string, number>();
  const grocery: GroceryTransferPort = {
    loadItem: async () => item,
    loadPantry: async (_personId, key) => pantry.get(key) ?? null,
    hasTransfer: async (_personId, itemId) => ledger.has(itemId),
    findTransfer: async (_personId, itemId) => {
      const quantityAdded = ledger.get(itemId);
      return quantityAdded == null ? null : { quantityAdded };
    },
    insertTransfer: async (input) => {
      if (ledger.has(input.itemId)) return 'duplicate';
      ledger.set(input.itemId, input.quantityAdded);
      return 'inserted';
    },
    deleteTransfer: async (_personId, itemId) => {
      ledger.delete(itemId);
    },
    savePantry: async (_personId, next) => {
      pantry.set(next.key, next);
    },
    deletePantry: async (_personId, key) => {
      pantry.delete(key);
    },
    markBought: async () => {
      item.status = 'bought';
    },
  };
  return { grocery, pantry };
}

describe('acquisition crash recovery', () => {
  it('records the committed addition when the receipt write crashes', async () => {
    const { grocery, pantry } = port();
    const store = new CrashOnceStore();
    let now = new Date('2026-06-02T15:00:00.000Z');
    const api = createMemberApi({
      now: () => now,
      lookupGrant: async () => ({ allowed: true }),
      searchFoods: async () => [],
      getFood: async () => null,
      commitDraft: async () => { throw new Error('journal'); },
      listIntakeDay: async () => [],
      getEntry: async () => null,
      updateEntry: async () => null,
      deleteEntry: async () => false,
      inspectGroceryAcquisition: (personId, itemId) => inspectGroceryPantryTransfer(grocery, personId, itemId),
      acquireGroceryIntoPantry: (personId, itemId) => commitGroceryPantryTransfer(grocery, personId, itemId),
      store,
    });
    const member: MemberContext = {
      authUserId: 'auth-a',
      personId: PERSON,
      connectionId: 'test',
      scopes: ['grocery.read', 'grocery.write', 'pantry.read', 'pantry.write'],
      grantSource: 'entitlement',
    };
    const preview = await api.previewAcquireGrocery(member, { grocery_item_id: ITEM });
    await api.confirmPreview(member, preview.preview_id);
    await expect(api.commitFoodLog(member, {
      preview_id: preview.preview_id,
      idempotency_key: 'acquire-crash',
    })).rejects.toThrow(/process died/);
    expect(pantry.get(`${FOOD}::cup`)?.quantity).toBe(2);
    now = new Date(now.getTime() + COMMIT_LEASE_MS + 1000);
    const recovered = await api.commitFoodLog(member, {
      preview_id: preview.preview_id,
      idempotency_key: 'acquire-crash',
    }) as { status: string; quantity_added: number; already_transferred: boolean };
    expect(recovered).toMatchObject({
      status: 'acquired',
      quantity_added: 2,
      already_transferred: false,
    });
    expect(pantry.get(`${FOOD}::cup`)?.quantity).toBe(2);
  });
});
