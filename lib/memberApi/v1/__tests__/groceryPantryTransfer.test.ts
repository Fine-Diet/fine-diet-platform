import type { PantryOnHandItem } from '@/lib/plans/types';

import { groceryTransferKey } from '@/lib/plans/groceryTransferIdentity';

import {
  commitGroceryPantryTransfer,
  type GroceryTransferPort,
  type TransferGroceryItem,
} from '../groceryPantryTransfer';

const PERSON = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const FOOD = '11111111-1111-4111-8111-111111111111';
const ITEM = '22222222-2222-4222-8222-222222222222';

function memoryPort(seed: TransferGroceryItem[]) {
  const items = new Map(seed.map((item) => [`${PERSON}\n${item.id}`, item]));
  const pantry = new Map<string, PantryOnHandItem>();
  const transfers = new Set<string>();
  const ledger = new Map<string, number>();
  const needByItem = new Map<string, string>();
  let failMark = false;
  const itemKey = (personId: string, itemId: string) => `${personId}\n${itemId}`;
  const needKey = (personId: string, transferKey: string) => `need\n${personId}\n${transferKey}`;
  const port: GroceryTransferPort = {
    loadItem: async (personId, itemId) => items.get(itemKey(personId, itemId)) ?? null,
    loadPantry: async (_personId, key) => pantry.get(key) ?? null,
    hasTransfer: async (personId, itemId, transferKey) => (
      transfers.has(itemKey(personId, itemId))
      || Boolean(transferKey && transfers.has(needKey(personId, transferKey)))
    ),
    findTransfer: async (personId, itemId, transferKey) => {
      const amount = ledger.get(itemKey(personId, itemId))
        ?? (transferKey ? ledger.get(needKey(personId, transferKey)) : undefined);
      return amount == null ? null : { quantityAdded: amount };
    },
    insertTransfer: async (input) => {
      const key = itemKey(input.personId, input.itemId);
      const need = input.transferKey ? needKey(input.personId, input.transferKey) : null;
      if (transfers.has(key) || (need && transfers.has(need))) return 'duplicate';
      transfers.add(key);
      ledger.set(key, input.quantityAdded);
      if (need) {
        transfers.add(need);
        ledger.set(need, input.quantityAdded);
        needByItem.set(key, need);
      }
      return 'inserted';
    },
    deleteTransfer: async (personId, itemId) => {
      const key = itemKey(personId, itemId);
      const need = needByItem.get(key);
      transfers.delete(key);
      ledger.delete(key);
      if (need) {
        transfers.delete(need);
        ledger.delete(need);
        needByItem.delete(key);
      }
    },
    savePantry: async (_personId, item) => {
      pantry.set(item.key, item);
    },
    deletePantry: async (_personId, key) => {
      pantry.delete(key);
    },
    markBought: async (personId, itemId) => {
      if (failMark) throw new Error('status write failed');
      const item = items.get(`${personId}\n${itemId}`);
      if (!item) throw new Error('missing item');
      item.status = 'bought';
    },
  };
  return {
    port,
    pantry,
    transfers,
    failNextMark() {
      failMark = true;
    },
    allowMark() {
      failMark = false;
    },
    replace(itemId: string, next: TransferGroceryItem) {
      items.delete(`${PERSON}\n${itemId}`);
      items.set(`${PERSON}\n${next.id}`, next);
    },
  };
}

describe('grocery to pantry transfer', () => {
  it('adds a grounded grocery amount once and leaves a second transfer unchanged', async () => {
    const store = memoryPort([{
      id: ITEM,
      name: 'Oats',
      foodObjectId: FOOD,
      quantity: 2,
      unit: 'cup',
      status: 'pending',
    }]);
    const first = await commitGroceryPantryTransfer(store.port, PERSON, ITEM);
    const second = await commitGroceryPantryTransfer(store.port, PERSON, ITEM);
    expect(first).toMatchObject({
      alreadyTransferred: false,
      quantityAdded: 2,
      groceryStatus: 'bought',
      pantry: { quantity: 2, unit: 'cup' },
    });
    expect(second).toMatchObject({ alreadyTransferred: true, quantityAdded: 0, groceryStatus: 'bought' });
    expect(store.pantry.get(`${FOOD}::cup`)?.quantity).toBe(2);
    await expect(commitGroceryPantryTransfer(store.port, OTHER, ITEM)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('does not transfer an unresolved row and rolls back a failed status write', async () => {
    const store = memoryPort([{
      id: ITEM,
      name: 'Something',
      foodObjectId: null,
      quantity: 1,
      unit: 'item',
      status: 'pending',
    }]);
    await expect(commitGroceryPantryTransfer(store.port, PERSON, ITEM)).rejects.toMatchObject({ code: 'invalid' });
    expect(store.transfers.size).toBe(0);

    const grounded = memoryPort([{
      id: ITEM,
      name: 'Oats',
      foodObjectId: FOOD,
      quantity: 1,
      unit: 'cup',
      status: 'pending',
    }]);
    grounded.failNextMark();
    await expect(commitGroceryPantryTransfer(grounded.port, PERSON, ITEM)).rejects.toThrow('status write failed');
    expect(grounded.pantry.size).toBe(0);
    expect(grounded.transfers.size).toBe(0);
    grounded.allowMark();
    const recovered = await commitGroceryPantryTransfer(grounded.port, PERSON, ITEM);
    expect(recovered.quantityAdded).toBe(1);
    expect(grounded.pantry.get(`${FOOD}::cup`)?.quantity).toBe(1);
  });

  it('keeps both concurrent additions when they share one pantry row', async () => {
    const second = '33333333-3333-4333-8333-333333333333';
    const store = memoryPort([
      { id: ITEM, name: 'Oats', foodObjectId: FOOD, quantity: 2, unit: 'cup', status: 'pending' },
      { id: second, name: 'Oats', foodObjectId: FOOD, quantity: 3, unit: 'cup', status: 'pending' },
    ]);
    const tails = new Map<string, Promise<unknown>>();
    store.port.exclusive = (personId, key, task) => {
      const id = `${personId}\n${key}`;
      const previous = tails.get(id) ?? Promise.resolve();
      const run = previous.catch(() => undefined).then(task);
      tails.set(id, run.then(() => undefined, () => undefined));
      return run;
    };
    const save = store.port.savePantry;
    store.port.savePantry = async (personId, item) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      await save(personId, item);
    };
    const [first, other] = await Promise.all([
      commitGroceryPantryTransfer(store.port, PERSON, ITEM),
      commitGroceryPantryTransfer(store.port, PERSON, second),
    ]);
    expect(first.quantityAdded + other.quantityAdded).toBe(5);
    expect(store.pantry.get(`${FOOD}::cup`)?.quantity).toBe(5);
    expect(store.transfers.size).toBe(2);
  });

  it('retries a stale unit instead of adding the new quantity in the old unit', async () => {
    const item: TransferGroceryItem = {
      id: ITEM,
      name: 'Oats',
      foodObjectId: FOOD,
      quantity: 2,
      unit: 'cup',
      status: 'pending',
    };
    const store = memoryPort([item]);
    let calls = 0;
    store.port.acquireAtomic = async (input) => {
      calls += 1;
      if (calls === 1) {
        item.quantity = 3;
        item.unit = 'kg';
        return {
          outcome: 'stale',
          quantity: 3,
          status: 'pending',
          name: 'Oats',
          quantityAdded: 0,
          committedQuantityAdded: null,
          unit: 'kg',
          key: null,
        };
      }
      expect(input.expectedQuantity).toBe(3);
      expect(input.expectedUnit).toBe('kg');
      const key = `${FOOD}::kg`;
      store.pantry.set(key, {
        key,
        food_object_id: FOOD,
        name: 'Oats',
        quantity: 3,
        unit: 'kg',
        updated_at: '2026-06-02T00:00:00.000Z',
      });
      return {
        outcome: 'acquired',
        quantity: 3,
        status: 'bought',
        name: 'Oats',
        quantityAdded: 3,
        committedQuantityAdded: 3,
        unit: 'kg',
        key,
      };
    };
    const result = await commitGroceryPantryTransfer(store.port, PERSON, ITEM);
    expect(result).toMatchObject({ quantityAdded: 3, pantry: { quantity: 3, unit: 'kg' } });
    expect(store.pantry.has(`${FOOD}::cup`)).toBe(false);
  });

  it('does not add the same planned need after regeneration changes the row id', async () => {
    const replacement = '33333333-3333-4333-8333-333333333333';
    const transferKey = groceryTransferKey({
      planId: '44444444-4444-4444-8444-444444444444',
      dateStart: '2026-06-01',
      dateEnd: '2026-06-07',
      foodObjectId: FOOD,
      name: 'Oats',
      unit: 'cup',
    });
    const store = memoryPort([{
      id: ITEM,
      name: 'Oats',
      foodObjectId: FOOD,
      quantity: 2,
      unit: 'cup',
      status: 'pending',
      transferKey,
    }]);
    const first = await commitGroceryPantryTransfer(store.port, PERSON, ITEM);
    expect(first.quantityAdded).toBe(2);
    store.replace(ITEM, {
      id: replacement,
      name: 'Oats',
      foodObjectId: FOOD,
      quantity: 2,
      unit: 'cup',
      status: 'bought',
      transferKey,
    });
    const second = await commitGroceryPantryTransfer(store.port, PERSON, replacement);
    expect(second).toMatchObject({ alreadyTransferred: true, quantityAdded: 0 });
    expect(second.committedQuantityAdded).toBe(2);
    expect(store.pantry.get(`${FOOD}::cup`)?.quantity).toBe(2);
  });
});
