import type { PantryOnHandItem } from '@/lib/plans/types';

import { MemoryConfirmationStore } from '../confirmationStore';
import { MemberApiError, notFound } from '../errors';
import { createMemberApi, type MemberContext, type MemberFood } from '../foodLogService';
import {
  commitGroceryPantryTransfer,
  inspectGroceryPantryTransfer,
  type GroceryTransferPort,
  type TransferGroceryItem,
} from '../groceryPantryTransfer';
import type { MemberPlanDayView, PlannedAttachment, ReconciledGroceryList } from '../householdActions';
import { addDaysToDateKey } from '@/lib/plans/planDateRange';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PLAN = '11111111-1111-4111-8111-111111111111';
const DAY = '22222222-2222-4222-8222-222222222222';
const SLOT = '33333333-3333-4333-8333-333333333333';
const MEAL = '44444444-4444-4444-8444-444444444444';
const PLANNED = '55555555-5555-4555-8555-555555555555';
const EATEN = '66666666-6666-4666-8666-666666666666';
const FOOD = '77777777-7777-4777-8777-777777777777';
const OTHER_FOOD = '88888888-8888-4888-8888-888888888888';
const GROCERY = '99999999-9999-4999-8999-999999999999';
const MANUAL = 'abababab-abab-4bab-8bab-abababababab';
const SCOPES: MemberContext['scopes'] = [
  'food.read',
  'food.write',
  'journal.read',
  'journal.write',
  'plan.read',
  'plan.write',
  'pantry.read',
  'pantry.write',
  'grocery.read',
  'grocery.write',
];

function ctx(personId: string, scopes: MemberContext['scopes'] = SCOPES): MemberContext {
  return {
    authUserId: `auth-${personId}`,
    personId,
    connectionId: 'test',
    scopes,
    grantSource: 'entitlement',
  };
}

function food(): MemberFood {
  return {
    id: FOOD,
    name: 'Oats',
    brandName: null,
    servingSizeG: 40,
    servingUnit: 'g',
    measures: [],
    calories: 150,
    proteinG: 5,
    carbsG: 27,
    fatG: 3,
    fiberG: 4,
    sourceType: 'common',
    sourceProvider: 'usda',
    confidence: 'high',
    verified: true,
    updatedAt: '2026-06-01T00:00:00.000Z',
  };
}

function day(date: string, meals: MemberPlanDayView['meals']): MemberPlanDayView {
  return { planId: PLAN, date, dayId: DAY, meals };
}

function harness() {
  const meals = new Map<string, { personId: string; title: string }>([
    [MEAL, { personId: A, title: 'Oat bowl' }],
  ]);
  const attachments = new Map<string, PlannedAttachment & { personId: string }>([
    [PLANNED, {
      personId: A,
      plannedMealId: PLANNED,
      planId: PLAN,
      planDayId: DAY,
      savedMealId: MEAL,
      executionState: 'pending',
    }],
    [EATEN, {
      personId: A,
      plannedMealId: EATEN,
      planId: PLAN,
      planDayId: DAY,
      savedMealId: MEAL,
      executionState: 'eaten',
    }],
  ]);
  const pantry = new Map<string, PantryOnHandItem>();
  const grocery = new Map<string, TransferGroceryItem>([
    [GROCERY, {
      id: GROCERY,
      name: 'Oats',
      foodObjectId: FOOD,
      quantity: 2,
      unit: 'cup',
      status: 'pending',
    }],
  ]);
  const transfers = new Set<string>();
  let journalWrites = 0;
  let attachWrites = 0;
  const list: ReconciledGroceryList = {
    listId: 'list-1',
    pendingMealCount: 1,
    derivedItemCount: 1,
    batchItemIds: ['batch-1'],
    items: [
      {
        id: 'batch-1',
        name: 'Oats',
        quantity: 2,
        unit: 'cup',
        foodObjectId: FOOD,
        status: 'bought',
        sourceType: 'planned_meal',
        sourcePlannedMealIds: [PLANNED],
      },
      {
        id: MANUAL,
        name: 'Soap',
        quantity: 1,
        unit: 'item',
        foodObjectId: null,
        status: 'bought',
        sourceType: 'manual',
        sourcePlannedMealIds: [],
      },
    ],
  };
  const port: GroceryTransferPort = {
    loadItem: async (personId, itemId) => (personId === A ? grocery.get(itemId) ?? null : null),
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
    markBought: async (_personId, itemId) => {
      const item = grocery.get(itemId);
      if (!item) throw new Error('missing grocery item');
      item.status = 'bought';
    },
  };
  const api = createMemberApi({
    now: () => new Date('2026-06-02T15:00:00.000Z'),
    lookupGrant: async (personId) => ({ allowed: personId === A || personId === B }),
    searchFoods: async () => [],
    getFood: async (id, personId) => (personId === A && id === FOOD ? food() : null),
    commitDraft: async () => {
      journalWrites += 1;
      throw new Error('journal commit');
    },
    listIntakeDay: async () => [],
    getEntry: async () => null,
    updateEntry: async () => null,
    deleteEntry: async () => {
      journalWrites += 1;
      return false;
    },
    logMealDocument: async () => {
      journalWrites += 1;
      throw new Error('meal log');
    },
    getMealDocument: async (personId, mealId) => {
      const meal = meals.get(mealId);
      if (!meal || meal.personId !== personId) return null;
      return { id: mealId, title: meal.title, servings: 1 };
    },
    readPlanDay: async (personId, planId, date) => {
      if (personId !== A || planId !== PLAN) return null;
      return day(date, [{
        plannedMealId: PLANNED,
        savedMealId: MEAL,
        name: 'Oat bowl',
        mealType: 'breakfast',
        slotId: SLOT,
        executionState: 'pending',
      }, {
        plannedMealId: EATEN,
        savedMealId: MEAL,
        name: 'Oat bowl',
        mealType: 'lunch',
        slotId: SLOT,
        executionState: 'eaten',
      }]);
    },
    readPlanWeek: async (personId, planId, startDate) => {
      if (personId !== A || planId !== PLAN) return null;
      const dates = Array.from({ length: 7 }, (_, index) => addDaysToDateKey(startDate, index));
      return {
        planId,
        startDate: dates[0] ?? startDate,
        endDate: dates[6] ?? startDate,
        days: dates.map((date, index) => day(date, index === 0 ? [{
          plannedMealId: PLANNED,
          savedMealId: MEAL,
          name: 'Oat bowl',
          mealType: 'breakfast',
          slotId: SLOT,
          executionState: 'pending',
        }] : [])),
      };
    },
    getPlannedAttachment: async (personId, plannedMealId) => {
      const row = attachments.get(plannedMealId);
      if (!row || row.personId !== personId) return null;
      return row;
    },
    attachSavedMeal: async (personId, input) => {
      const meal = meals.get(input.mealId);
      if (!meal || meal.personId !== personId) throw Object.assign(new Error('missing'), { code: 'not_found' });
      attachWrites += 1;
      return { plannedMealId: PLANNED, savedMealId: input.mealId, reused: false };
    },
    removeSavedMeal: async (personId, input) => {
      const row = attachments.get(input.plannedMealId);
      if (!row || row.personId !== personId || row.savedMealId !== input.mealId) throw notFound();
      if (row.executionState !== 'pending') {
        throw new MemberApiError(
          'conflict',
          'This planned meal was already handled. Actual consumption stays on the food log.',
          409,
        );
      }
      attachments.delete(input.plannedMealId);
      return { removed: true };
    },
    listPantry: async (personId) => (personId === A ? Array.from(pantry.values()) : []),
    getPantryItem: async (personId, key) => (personId === A ? pantry.get(key) ?? null : null),
    setPantryItem: async (personId, input) => {
      if (personId !== A) throw Object.assign(new Error('Not found.'), { code: 'not_found' });
      const key = `${input.foodObjectId}::${input.unit ?? ''}`;
      const item: PantryOnHandItem = {
        key,
        food_object_id: input.foodObjectId,
        name: 'Oats',
        quantity: input.quantity,
        unit: input.unit,
        updated_at: '2026-06-02T15:00:00.000Z',
      };
      pantry.set(key, item);
      return item;
    },
    removePantryItem: async (personId, key) => {
      if (personId !== A || !pantry.has(key)) return { removed: false };
      pantry.delete(key);
      return { removed: true };
    },
    deriveGroceryRequirements: async (personId, planId) => {
      if (personId !== A || planId !== PLAN) {
        return { items: [], pantry: [], sourceMealCount: 0, pendingMealCount: 0, emptyReason: 'no_plan_days_in_range' };
      }
      return {
        sourceMealCount: 2,
        pendingMealCount: 1,
        emptyReason: null,
        pantry: [
          { key: `${FOOD}::cup`, food_object_id: FOOD, name: 'Oats', quantity: 1, unit: 'cup', updated_at: '2026-06-01T00:00:00.000Z' },
          { key: `${OTHER_FOOD}::cup`, food_object_id: OTHER_FOOD, name: 'Rice', quantity: 1, unit: 'g', updated_at: '2026-06-01T00:00:00.000Z' },
        ],
        items: [
          {
            name: 'Oats',
            quantity: 2,
            unit: 'cup',
            foodObjectId: FOOD,
            sourcePlannedMealIds: [PLANNED],
            notes: null,
          },
          {
            name: 'Rice',
            quantity: 2,
            unit: 'cup',
            foodObjectId: OTHER_FOOD,
            sourcePlannedMealIds: [PLANNED],
            notes: null,
          },
          {
            name: 'Mystery',
            quantity: 1,
            unit: 'item',
            foodObjectId: null,
            sourcePlannedMealIds: [PLANNED],
            notes: null,
          },
        ],
      };
    },
    reconcileGroceryList: async () => list,
    inspectGroceryAcquisition: (personId, itemId) => inspectGroceryPantryTransfer(port, personId, itemId),
    acquireGroceryIntoPantry: (personId, itemId) => commitGroceryPantryTransfer(port, personId, itemId),
    store: new MemoryConfirmationStore(),
  });
  return { api, pantry, grocery, attachments, counts: () => ({ journalWrites, attachWrites }) };
}

async function commit(api: ReturnType<typeof createMemberApi>, person: MemberContext, previewId: string, key: string) {
  await api.confirmPreview(person, previewId);
  return api.commitFoodLog(person, { preview_id: previewId, idempotency_key: key });
}

describe('member plans, pantry, and groceries', () => {
  it('reads a day and a week as planned meals and keeps logged meals distinct', async () => {
    const { api } = harness();
    const today = await api.getPlanDay(ctx(A), PLAN, '2026-06-02');
    expect(today.consumption).toBe('planned');
    expect(today.actual_consumption).toBe('not_included');
    expect(today.meals.map((meal) => meal.logged)).toEqual([false, true]);
    expect(today.meals[0]).toMatchObject({ saved_meal_id: MEAL, consumption: 'planned' });
    const week = await api.getPlanWeek(ctx(A), PLAN, '2026-06-01');
    expect(week.days).toHaveLength(7);
    expect(week.end_date).toBe('2026-06-07');
    expect(week.days[0]?.meals).toHaveLength(1);
    expect(week.days[1]?.meals).toEqual([]);
    await expect(api.getPlanDay(ctx(B), PLAN, '2026-06-02')).rejects.toMatchObject({ code: 'not_found' });
    await expect(api.getPlanDay(ctx(A, ['journal.read']), PLAN, '2026-06-02')).rejects.toMatchObject({ code: 'not_authorized' });
  });

  it('attaches and removes a saved meal without logging consumption', async () => {
    const { api, counts } = harness();
    await expect(api.previewAttachSavedMeal(ctx(A), {
      plan_id: PLAN,
      plan_day_id: DAY,
      plan_slot_id: SLOT,
      meal_type: 'breakfast',
      meal_id: MEAL,
      occurred_at: '2026-06-02T12:00:00',
    })).rejects.toMatchObject({ code: 'invalid' });
    const preview = await api.previewAttachSavedMeal(ctx(A), {
      plan_id: PLAN,
      plan_day_id: DAY,
      plan_slot_id: SLOT,
      meal_type: 'breakfast',
      meal_id: MEAL,
    });
    expect(preview.summary).toContain('planned consumption only');
    const attached = await commit(api, ctx(A), preview.preview_id, 'attach-key-01') as {
      consumption: string;
      saved_meal_id: string;
    };
    expect(attached).toMatchObject({ status: 'attached', consumption: 'planned', actual_consumption: 'not_included' });
    expect(counts()).toEqual({ journalWrites: 0, attachWrites: 1 });
    await expect(api.previewAttachSavedMeal(ctx(B), {
      plan_id: PLAN,
      plan_day_id: DAY,
      plan_slot_id: SLOT,
      meal_type: 'breakfast',
      meal_id: MEAL,
    })).rejects.toMatchObject({ code: 'not_found' });

    await expect(api.previewRemoveSavedMeal(ctx(A), {
      planned_meal_id: EATEN,
      meal_id: MEAL,
    })).rejects.toMatchObject({ code: 'conflict' });
    const removal = await api.previewRemoveSavedMeal(ctx(A), {
      planned_meal_id: PLANNED,
      meal_id: MEAL,
    });
    const removed = await commit(api, ctx(A), removal.preview_id, 'remove-key-01') as { status: string };
    expect(removed.status).toBe('removed');
    expect(counts().journalWrites).toBe(0);
  });

  it('releases a commit claim when the planned meal was handled before removal', async () => {
    const { api, attachments } = harness();
    const preview = await api.previewRemoveSavedMeal(ctx(A), {
      planned_meal_id: PLANNED,
      meal_id: MEAL,
    });
    await api.confirmPreview(ctx(A), preview.preview_id);
    const row = attachments.get(PLANNED);
    if (!row) throw new Error('missing attachment');
    row.executionState = 'eaten';
    await expect(api.commitFoodLog(ctx(A), {
      preview_id: preview.preview_id,
      idempotency_key: 'remove-race-01',
    })).rejects.toMatchObject({ code: 'conflict' });
    row.executionState = 'pending';
    const retried = await api.commitFoodLog(ctx(A), {
      preview_id: preview.preview_id,
      idempotency_key: 'remove-race-01',
    }) as { status: string };
    expect(retried.status).toBe('removed');
  });

  it('sets and removes pantry inventory explicitly for the owner', async () => {
    const { api } = harness();
    await expect(api.previewSetPantry(ctx(A), { food_id: FOOD, quantity: -1 })).rejects.toMatchObject({ code: 'invalid' });
    await expect(api.previewSetPantry(ctx(A), { person_id: B, food_id: FOOD, quantity: 1 })).rejects.toMatchObject({ code: 'invalid' });
    const first = await api.previewSetPantry(ctx(A), { food_id: FOOD, quantity: 2, unit: 'cup' });
    await commit(api, ctx(A), first.preview_id, 'pantry-key-01');
    const second = await api.previewSetPantry(ctx(A), { food_id: FOOD, quantity: 5, unit: 'cup' });
    const updated = await commit(api, ctx(A), second.preview_id, 'pantry-key-02') as { key: string; quantity: number };
    const listed = await api.listPantry(ctx(A));
    expect(listed.items).toEqual([expect.objectContaining({ key: updated.key, quantity: 5 })]);
    expect(await api.listPantry(ctx(B))).toEqual({ items: [] });
    const removal = await api.previewRemovePantry(ctx(A), { key: updated.key });
    await commit(api, ctx(A), removal.preview_id, 'pantry-key-03');
    expect(await api.listPantry(ctx(A))).toEqual({ items: [] });
  });

  it('derives planned grocery needs with the existing pantry deduction policy', async () => {
    const { api } = harness();
    const needs = await api.getGroceryRequirements(ctx(A), PLAN, '2026-06-01', '2026-06-07');
    expect(needs).toMatchObject({
      consumption: 'planned',
      actual_consumption: 'not_included',
      deduction: 'existing_pantry_policy',
      source_meal_count: 2,
      pending_meal_count: 1,
    });
    expect(needs.items[0]?.still_to_buy).toMatchObject({ state: 'safe', quantity: 1 });
    expect(needs.items[1]?.still_to_buy.state).toBe('unsafe');
    expect(needs.items[2]?.still_to_buy.state).toBe('unsafe');
    await expect(api.getGroceryRequirements(ctx(A), PLAN, '2026-06-08', '2026-06-01')).rejects.toMatchObject({ code: 'invalid' });
  });

  it('reconciles grocery demand without dropping manual items or their statuses', async () => {
    const { api } = harness();
    await expect(api.previewReconcileGroceries(ctx(A), {
      plan_id: PLAN,
      date_start: '2026-06-01',
      date_end: '2026-06-07',
      force_regenerate: true,
    })).rejects.toMatchObject({ code: 'invalid' });
    const preview = await api.previewReconcileGroceries(ctx(A), {
      plan_id: PLAN,
      date_start: '2026-06-01',
      date_end: '2026-06-07',
    });
    expect(preview.summary).toContain('Manual items and existing statuses stay');
    const reconciled = await commit(api, ctx(A), preview.preview_id, 'reconcile-key') as {
      items: Array<{ id: string; status: string; source_type: string | null }>;
      batch_item_ids: string[];
    };
    const manual = reconciled.items.find((item) => item.id === MANUAL);
    expect(manual).toMatchObject({ status: 'bought', source_type: 'manual' });
    expect(reconciled.batch_item_ids).not.toContain(MANUAL);
    const planned = reconciled.items.find((item) => item.id === 'batch-1');
    expect(planned?.status).toBe('bought');
  });

  it('acquires a grocery item into pantry once across separate commits', async () => {
    const { api, pantry, grocery, counts } = harness();
    const preview = await api.previewAcquireGrocery(ctx(A), { grocery_item_id: GROCERY });
    expect(preview.summary).toContain('once');
    const first = await commit(api, ctx(A), preview.preview_id, 'acquire-key-01') as {
      quantity_added: number;
      already_transferred: boolean;
    };
    expect(first).toMatchObject({
      status: 'acquired',
      quantity_added: 2,
      already_transferred: false,
      grocery_status: 'bought',
      planned_consumption: 'not_changed',
      actual_consumption: 'not_included',
    });
    const again = await api.previewAcquireGrocery(ctx(A), { grocery_item_id: GROCERY });
    expect(again.summary).toContain('already acquired');
    const second = await commit(api, ctx(A), again.preview_id, 'acquire-key-02') as { quantity_added: number };
    expect(second.quantity_added).toBe(0);
    expect(pantry.get(`${FOOD}::cup`)?.quantity).toBe(2);
    expect(grocery.get(GROCERY)?.status).toBe('bought');
    expect(counts().journalWrites).toBe(0);
    await expect(api.previewAcquireGrocery(ctx(A, ['grocery.write']), { grocery_item_id: GROCERY })).rejects.toMatchObject({
      code: 'not_authorized',
    });
  });
});
