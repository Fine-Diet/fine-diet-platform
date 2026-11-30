import type { PantryOnHandItem } from '@/lib/plans/types';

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
  let failMark = false;
  const port: GroceryTransferPort = {
    loadItem: async (personId, itemId) => items.get(`${personId}\n${itemId}`) ?? null,
    loadPantry: async (_personId, key) => pantry.get(key) ?? null,
    hasTransfer: async (personId, itemId) => transfers.has(`${personId}\n${itemId}`),
    insertTransfer: async (input) => {
      const key = `${input.personId}\n${input.itemId}`;
      if (transfers.has(key)) return 'duplicate';
      transfers.add(key);
      return 'inserted';
    },
    deleteTransfer: async (personId, itemId) => {
      transfers.delete(`${personId}\n${itemId}`);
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
});
