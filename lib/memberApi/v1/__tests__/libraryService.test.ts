import { validateMealDocumentForStorage } from '@/lib/meals/storage';
import type { MealDocument } from '@/lib/meals/types';

process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'http://127.0.0.1:9';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'local-test';
process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'local-test';

import { MemoryConfirmationStore } from '../confirmationStore';
import { createMemberApi, type MemberContext, type MemberFood, type MemberJournalRow } from '../foodLogService';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SCOPES: MemberContext['scopes'] = ['food.read', 'food.write', 'journal.read', 'journal.write'];

function ctx(personId: string, scopes: MemberContext['scopes'] = SCOPES): MemberContext {
  return {
    authUserId: `auth-${personId}`,
    personId,
    connectionId: 'test',
    scopes,
    grantSource: 'entitlement',
  };
}

function harness() {
  const foods = new Map<string, { personId: string; food: MemberFood }>();
  const meals = new Map<string, { personId: string; title: string; servings: number | null; document: MealDocument }>();
  const entries = new Map<string, MemberJournalRow>();
  let mealWrites = 0;
  let logWrites = 0;
  const api = createMemberApi({
    now: () => new Date('2026-06-02T15:00:00.000Z'),
    lookupGrant: async () => ({ allowed: true }),
    searchFoods: async (query, personId) => {
      const found: MemberFood[] = [];
      foods.forEach((row) => {
        if (row.personId !== personId) return;
        if (row.food.name.toLowerCase().includes(query.toLowerCase())) found.push(row.food);
      });
      return found;
    },
    getFood: async (id, personId) => {
      const row = foods.get(id);
      return row && row.personId === personId ? row.food : null;
    },
    commitDraft: async () => { throw new Error('flat commit'); },
    listIntakeDay: async () => [],
    getEntry: async (personId, entryId) => {
      const row = entries.get(entryId);
      return row && row.payload.personId === personId ? row : null;
    },
    updateEntry: async () => null,
    deleteEntry: async () => false,
    createPersonalFood: async (personId, input) => {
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
      foods.set(food.id, { personId, food });
      return { id: food.id, name: food.name };
    },
    createMealDocument: async (personId, document) => {
      const validated = validateMealDocumentForStorage(document, { personId });
      if (!validated.ok) throw new Error(validated.errors.join('; '));
      mealWrites += 1;
      const id = document.id ?? `meal-${mealWrites}`;
      meals.set(id, {
        personId,
        title: document.title,
        servings: document.recipe_yield_servings,
        document,
      });
      return { id, title: document.title, servings: document.recipe_yield_servings };
    },
    getMealDocument: async (personId, mealId) => {
      const meal = meals.get(mealId);
      if (!meal || meal.personId !== personId) return null;
      return { id: mealId, title: meal.title, servings: meal.servings };
    },
    logMealDocument: async (personId, mealId, input) => {
      const meal = meals.get(mealId);
      if (!meal || meal.personId !== personId) throw new Error('Meal document not found');
      logWrites += 1;
      const row: MemberJournalRow = {
        id: input.entryId,
        type: 'intake',
        occurredAt: input.occurredAt,
        updatedAt: '2026-06-02T15:01:00.000Z',
        quantityG: null,
        payload: {
          personId,
          meal_group: {
            source_meal_document_id: mealId,
            consumed_servings: input.consumedServings,
          },
        },
      };
      entries.set(row.id, row);
      return row;
    },
    editGroupedInstance: async (personId, entryId, patch, expectedUpdatedAt) => {
      const row = entries.get(entryId);
      if (!row || row.payload.personId !== personId) return { status: 'not_found' };
      if (row.payload.meal_group == null) return { status: 'not_grouped' };
      if (row.updatedAt !== expectedUpdatedAt) return { status: 'stale' };
      const next: MemberJournalRow = {
        ...row,
        updatedAt: '2026-06-02T15:02:00.000Z',
        payload: {
          ...row.payload,
          meal_group: {
            ...(row.payload.meal_group as Record<string, unknown>),
            consumed_servings: patch.consumed_servings,
          },
        },
      };
      entries.set(entryId, next);
      return { status: 'ok', entry: next };
    },
    store: new MemoryConfirmationStore(),
  });
  return { api, foods, meals, entries, counts: () => ({ mealWrites, logWrites }) };
}

async function commit(api: ReturnType<typeof createMemberApi>, personId: string, previewId: string, key: string) {
  await api.confirmPreview(ctx(personId), previewId);
  return api.commitFoodLog(ctx(personId), { preview_id: previewId, idempotency_key: key });
}

describe('member library A2', () => {
  it('saves an unverified LLM food the other member cannot see', async () => {
    const { api, foods } = harness();
    await expect(api.previewPersonalFood(ctx(A), {
      name: 'Oat bowl',
      serving_g: 100,
      nutrients: { calories: 180, protein_g: 6, carbs_g: 30, fat_g: 4 },
      origin: 'llm',
      evidence_class: 'label',
    })).rejects.toMatchObject({ code: 'invalid' });
    const preview = await api.previewPersonalFood(ctx(A), {
      name: 'Oat bowl',
      serving_g: 100,
      nutrients: { calories: 180, protein_g: 6, carbs_g: 30, fat_g: 4, fiber_g: null },
      origin: 'llm',
      evidence_class: 'estimated',
      uncertainty: 'about 15%',
    });
    expect(preview.summary).toContain('unverified');
    expect(preview.expires_at).toBe('2026-06-02T15:05:00.000Z');
    const saved = await commit(api, A, preview.preview_id, 'food-key-0001') as {
      food_id: string;
      verified: boolean;
      provenance: { origin: string; verification: string; evidence_class: string };
    };
    expect(saved.verified).toBe(false);
    expect(saved.provenance).toMatchObject({ origin: 'llm', evidence_class: 'estimated', verification: 'unverified' });
    expect(foods.get(saved.food_id)?.personId).toBe(A);
    expect(await api.searchFoods(ctx(B), 'Oat bowl', 5)).toEqual({ results: [] });
    await expect(api.previewSavedMeal(ctx(B), {
      title: 'Stolen',
      servings: 1,
      components: [{ food_id: saved.food_id, quantity_g: 100 }],
    })).rejects.toMatchObject({ code: 'not_found' });
  });

  it('keeps label evidence distinct and warns when calories do not match macros', async () => {
    const { api } = harness();
    const preview = await api.previewPersonalFood(ctx(A), {
      name: 'Yogurt',
      serving_g: 150,
      nutrients: { calories: 400, protein_g: 10, carbs_g: 8, fat_g: 3 },
      origin: 'member',
      evidence_class: 'label',
      evidence_reference: 'cup label',
    });
    expect(preview.warning).toMatch(/20%/);
    const saved = await commit(api, A, preview.preview_id, 'label-key-001') as {
      provenance: { origin: string; evidence_class: string; nutrient_provenance: string };
    };
    expect(saved.provenance).toMatchObject({
      origin: 'member',
      evidence_class: 'label',
      nutrient_provenance: 'label',
      verification: 'unverified',
    });
  });

  it('saves a two-serving meal, logs a fraction, and corrects only the instance', async () => {
    const { api, meals, counts } = harness();
    const foodPreview = await api.previewPersonalFood(ctx(A), {
      name: 'Rice',
      serving_g: 100,
      nutrients: { calories: 200, protein_g: 4, carbs_g: 44, fat_g: 1 },
      origin: 'member',
      evidence_class: 'manual',
    });
    const food = await commit(api, A, foodPreview.preview_id, 'rice-key-0001') as { food_id: string };
    await expect(api.previewSavedMeal(ctx(A), {
      title: 'Rice bowl',
      servings: 2,
      components: [{ food_id: '99999999-9999-4999-8999-999999999999', quantity_g: 200 }],
    })).rejects.toMatchObject({ code: 'not_found' });
    expect(counts().mealWrites).toBe(0);
    const mealPreview = await api.previewSavedMeal(ctx(A), {
      title: 'Rice bowl',
      servings: 2,
      components: [{ food_id: food.food_id, quantity_g: 200 }],
    });
    const meal = await commit(api, A, mealPreview.preview_id, 'meal-key-0001') as {
      meal_id: string;
      servings: number;
      link: string;
    };
    expect(meal.servings).toBe(2);
    expect(meal.link).toBe(`/app/food/meals?document=${encodeURIComponent(meal.meal_id)}`);
    const savedMeal = meals.get(meal.meal_id);
    expect(savedMeal?.document.recipe_yield_servings).toBe(2);
    const logPreview = await api.previewSavedMealLog(ctx(A), {
      meal_id: meal.meal_id,
      consumed_servings: 0.5,
      occurred_at: '2026-06-02T18:00:00.000Z',
      time_zone: 'America/Chicago',
    });
    const logged = await commit(api, A, logPreview.preview_id, 'log-key-00001') as {
      entry_id: string;
      link: string;
      consumed_servings: number;
    };
    expect(logged.consumed_servings).toBe(0.5);
    expect(logged.link).toBe(`/app/log/entry/${logged.entry_id}`);
    expect(counts().logWrites).toBe(1);
    const replay = await api.commitFoodLog(ctx(A), { preview_id: logPreview.preview_id, idempotency_key: 'log-key-00001' });
    expect(replay).toMatchObject({ entry_id: logged.entry_id });
    expect(counts().logWrites).toBe(1);
    const saveReplay = await api.commitFoodLog(ctx(A), { preview_id: mealPreview.preview_id, idempotency_key: 'meal-key-0001' });
    expect(saveReplay).toMatchObject({ meal_id: meal.meal_id });
    expect(counts().mealWrites).toBe(1);
    expect(meals.get(meal.meal_id)?.servings).toBe(2);
    const loaded = await api.getSavedMeal(ctx(A), meal.meal_id);
    expect(loaded.link).toContain(meal.meal_id);
    await expect(api.getSavedMeal(ctx(B), meal.meal_id)).rejects.toMatchObject({ code: 'not_found' });
    const correctPreview = await api.previewCorrectSavedMeal(ctx(A), {
      entry_id: logged.entry_id,
      expected_version: '2026-06-02T15:01:00.000Z',
      consumed_servings: 0.25,
    });
    const corrected = await commit(api, A, correctPreview.preview_id, 'fix-key-00001') as { entry_id: string };
    expect(corrected.entry_id).toBe(logged.entry_id);
    expect(meals.get(meal.meal_id)?.document.recipe_yield_servings).toBe(2);
    await expect(api.previewCorrectSavedMeal(ctx(A), {
      entry_id: logged.entry_id,
      expected_version: '2026-06-02T15:01:00.000Z',
      consumed_servings: 1,
    })).rejects.toMatchObject({ code: 'stale' });
  });

  it('does not let journal.write confirm a personal food or food.write confirm a meal log', async () => {
    const { api } = harness();
    const food = await api.previewPersonalFood(ctx(A), {
      name: 'Oat bowl',
      serving_g: 100,
      nutrients: { calories: 180, protein_g: 6, carbs_g: 30, fat_g: 4 },
      origin: 'member',
      evidence_class: 'manual',
    });
    const journalOnly = ctx(A, ['food.read', 'journal.read', 'journal.write']);
    await expect(api.confirmPreview(journalOnly, food.preview_id)).rejects.toMatchObject({ code: 'not_authorized' });
    await expect(api.commitFoodLog(journalOnly, {
      preview_id: food.preview_id,
      idempotency_key: 'scope-food',
    })).rejects.toMatchObject({ code: 'not_authorized' });

    const saved = await commit(api, A, food.preview_id, 'scope-food-ok') as { food_id: string };
    const meal = await api.previewSavedMeal(ctx(A), {
      title: 'Oats',
      servings: 1,
      components: [{ food_id: saved.food_id, quantity_g: 100 }],
    });
    const foodOnly = ctx(A, ['food.read', 'food.write', 'journal.read']);
    await expect(api.confirmPreview(foodOnly, meal.preview_id)).rejects.toMatchObject({ code: 'not_authorized' });
    await expect(api.commitFoodLog(foodOnly, {
      preview_id: meal.preview_id,
      idempotency_key: 'scope-meal',
    })).rejects.toMatchObject({ code: 'not_authorized' });
  });

  it('does not treat a matching portion as a recovered meal correction', async () => {
    const { api, entries } = harness();
    const entryId = '12121212-1212-4212-8212-121212121212';
    entries.set(entryId, {
      id: entryId,
      type: 'intake',
      occurredAt: '2026-06-02T18:00:00.000Z',
      updatedAt: '2026-06-02T15:01:00.000Z',
      quantityG: null,
      payload: {
        personId: A,
        name: 'Rice bowl',
        quantity: 1,
        calories: 200,
        macros: { protein: 4, carbs: 44, fat: 1 },
        meal_group: {
          name: 'Rice bowl',
          consumed_servings: 1,
          totals: { calories: 200, macros: { protein_g: 4, carbs_g: 44, fat_g: 1 } },
          needs_review: false,
        },
      },
    });
    const preview = await api.previewCorrectSavedMeal(ctx(A), {
      entry_id: entryId,
      expected_version: '2026-06-02T15:01:00.000Z',
      consumed_servings: 0.5,
    });
    const row = entries.get(entryId);
    if (!row) throw new Error('missing row');
    const group = row.payload.meal_group as { consumed_servings: number };
    group.consumed_servings = 0.5;
    row.updatedAt = '2026-06-02T15:30:00.000Z';
    await api.confirmPreview(ctx(A), preview.preview_id);
    await expect(api.commitFoodLog(ctx(A), {
      preview_id: preview.preview_id,
      idempotency_key: 'partial-meal',
    })).rejects.toMatchObject({ code: 'stale' });
    expect((entries.get(entryId)?.payload.calories)).toBe(200);
    expect(entries.get(entryId)?.updatedAt).toBe('2026-06-02T15:30:00.000Z');
  });
});
