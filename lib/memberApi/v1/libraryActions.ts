import { APP_ROUTES, APP_ROUTE_BUILDERS } from '@/lib/routes/appRoutes';
import type { MealComponent, MealDocument, MealNutrition } from '@/lib/meals/types';

import { invalid, MemberApiError, notFound } from './errors';
import { resolveOccurredInstant } from './occurredAt';
import type { MemberApiDependencies, MemberContext, MemberFood, MemberJournalRow } from './foodLogService';
import { parsePersonalFoodSpec, personalFoodProvenance, type PersonalFoodSpec } from './personalFood';

export interface LibraryPreviewBody {
  kind: 'library' | 'household';
  summary: string;
  warning: string | null;
  committable: true;
  spec: Record<string, unknown>;
}

interface MealComponentInput {
  food_id: string;
  quantity_g: number;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(`${label} must be an object.`);
  if ('person_id' in value) throw invalid('person_id is not accepted.');
  return value as Record<string, unknown>;
}

function cleanId(value: unknown, label: string): string {
  if (typeof value !== 'string') throw invalid(`${label} is required.`);
  const id = value.trim();
  if (!id || id.length > 80 || /[,\s()]/.test(id)) throw invalid(`${label} is not valid.`);
  return id;
}

function positive(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw invalid(`${label} must be a positive finite number.`);
  }
  return value;
}

function scale(value: number | null, factor: number): number | null {
  if (value == null) return null;
  return Math.round(value * factor * 1000) / 1000;
}

function nutrition(calories: number | null, protein: number | null, carbs: number | null, fat: number | null, fiber: number | null): MealNutrition {
  return {
    calories,
    macros: { protein_g: protein, carbs_g: carbs, fat_g: fat, fiber_g: fiber },
  };
}

function add(left: number | null, right: number | null): number | null {
  if (left == null && right == null) return null;
  return (left ?? 0) + (right ?? 0);
}

export async function planPersonalFood(
  deps: MemberApiDependencies,
  personId: string,
  input: unknown,
): Promise<LibraryPreviewBody> {
  const body = asRecord(input, 'personal food');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const matches = name ? await deps.searchFoods(name, personId, 5) : [];
  const spec = parsePersonalFoodSpec(body, matches.map((food) => ({ id: food.id, name: food.name })));
  return {
    kind: 'library',
    summary: `Save personal food “${spec.name}” (${spec.serving_g} g). Origin ${spec.origin}, evidence ${spec.evidence_class}, unverified.`,
    warning: spec.warning,
    committable: true,
    spec: { ...spec },
  };
}

export async function planSavedMeal(
  deps: MemberApiDependencies,
  personId: string,
  input: unknown,
): Promise<LibraryPreviewBody> {
  const body = asRecord(input, 'saved meal');
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  if (!title || title.length > 200) throw invalid('title is not valid.');
  const servings = positive(body.servings, 'servings');
  if (!Array.isArray(body.components) || body.components.length === 0 || body.components.length > 20) {
    throw invalid('A saved meal needs between 1 and 20 components.');
  }
  const components: Array<MealComponentInput & { food: MemberFood }> = [];
  for (const raw of body.components) {
    const component = asRecord(raw, 'component');
    const foodId = cleanId(component.food_id, 'food_id');
    const quantity = positive(component.quantity_g, 'quantity_g');
    const food = await deps.getFood(foodId, personId);
    if (!food) throw notFound();
    components.push({ food_id: foodId, quantity_g: quantity, food });
  }
  return {
    kind: 'library',
    summary: `Save meal “${title}” as ${servings} servings.`,
    warning: components.some((component) => !component.food.verified)
      ? 'At least one component is unverified. The meal stores that nutrition as supplied.'
      : null,
    committable: true,
    spec: {
      title,
      servings,
      components: components.map((component) => ({
        food_id: component.food_id,
        quantity_g: component.quantity_g,
        name: component.food.name,
        serving_g: component.food.servingSizeG,
        calories: component.food.calories,
        protein_g: component.food.proteinG,
        carbs_g: component.food.carbsG,
        fat_g: component.food.fatG,
        fiber_g: component.food.fiberG,
        verified: component.food.verified,
      })),
    },
  };
}

export async function planSavedMealLog(
  deps: MemberApiDependencies,
  personId: string,
  input: unknown,
): Promise<LibraryPreviewBody> {
  const body = asRecord(input, 'meal log');
  const mealId = cleanId(body.meal_id, 'meal_id');
  const consumed = positive(body.consumed_servings, 'consumed_servings');
  if (typeof body.occurred_at !== 'string' || typeof body.time_zone !== 'string') {
    throw invalid('occurred_at and time_zone are required.');
  }
  let occurrence;
  try {
    occurrence = resolveOccurredInstant(body.occurred_at, body.time_zone);
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : 'occurred_at is not valid.');
  }
  if (!deps.getMealDocument) throw new MemberApiError('unavailable', 'Saved meals are not available.', 500);
  const meal = await deps.getMealDocument(personId, mealId);
  if (!meal) throw notFound();
  return {
    kind: 'library',
    summary: `Log ${consumed} serving of “${meal.title}”.`,
    warning: null,
    committable: true,
    spec: {
      meal_id: meal.id,
      title: meal.title,
      consumed_servings: consumed,
      occurred_at: occurrence.instant.toISOString(),
      time_zone: occurrence.timeZone,
    },
  };
}

function groupedSnapshot(payload: { name?: unknown; quantity?: unknown; calories?: unknown; macros?: unknown; meal_group?: unknown }): Record<string, unknown> {
  const group = payload.meal_group && typeof payload.meal_group === 'object'
    ? payload.meal_group as Record<string, unknown>
    : {};
  return {
    name: payload.name ?? null,
    quantity: payload.quantity ?? null,
    calories: payload.calories ?? null,
    macros: payload.macros ?? null,
    consumed_servings: group.consumed_servings ?? null,
    totals: group.totals ?? null,
    needs_review: group.needs_review ?? null,
    detached_from_source: group.detached_from_source ?? null,
  };
}

function expectedGroupedPayload(current: Record<string, unknown>, consumed: number): Record<string, unknown> {
  const group = current.meal_group as Record<string, unknown> | undefined;
  if (!group || group.totals == null) {
    return {
      ...current,
      quantity: consumed,
      meal_group: {
        ...group,
        consumed_servings: consumed,
        detached_from_source: true,
        needs_review: true,
      },
    };
  }
  const loaded = require('@/lib/meals/loggedMealGroupInstanceEditService') as {
    buildEditedGroupedMealPayload: (
      row: unknown,
      patch: unknown,
    ) => { ok: true; value: { payload: Record<string, unknown> } } | { ok: false; errors: string[] };
  };
  const built = loaded.buildEditedGroupedMealPayload(current, { consumed_servings: consumed });
  if (!built.ok) throw invalid(built.errors.join(' '));
  return built.value.payload;
}

export async function planSavedMealCorrection(
  deps: MemberApiDependencies,
  personId: string,
  input: unknown,
): Promise<LibraryPreviewBody> {
  const body = asRecord(input, 'meal correction');
  const entryId = cleanId(body.entry_id, 'entry_id');
  const expected = typeof body.expected_version === 'string' ? body.expected_version : '';
  if (!expected) throw invalid('expected_version is required.');
  const consumed = positive(body.consumed_servings, 'consumed_servings');
  const current = await deps.getEntry(personId, entryId);
  if (!current || current.type !== 'intake') throw notFound();
  if (current.payload.meal_group == null) throw invalid('Only a grouped meal entry can be corrected here.');
  if (current.updatedAt !== expected) throw new MemberApiError('stale', 'The entry changed.', 409);
  const expectedPayload = expectedGroupedPayload(current.payload, consumed);
  return {
    kind: 'library',
    summary: `Correct the logged meal to ${consumed} serving. The saved meal stays unchanged.`,
    warning: null,
    committable: true,
    spec: {
      entry_id: entryId,
      expected_version: expected,
      consumed_servings: consumed,
      expected_snapshot: groupedSnapshot(expectedPayload),
    },
  };
}

export async function executeLibraryPreview(
  deps: MemberApiDependencies,
  ctx: MemberContext,
  action: string,
  previewId: string,
  body: LibraryPreviewBody,
): Promise<Record<string, unknown>> {
  if (action === 'create_personal_food') return executePersonalFood(deps, ctx, previewId, body.spec as unknown as PersonalFoodSpec);
  if (action === 'save_saved_meal') return executeSavedMeal(deps, ctx, previewId, body.spec);
  if (action === 'log_saved_meal') return executeSavedMealLog(deps, ctx, previewId, body.spec);
  if (action === 'correct_saved_meal_log') return executeSavedMealCorrection(deps, ctx, body.spec);
  throw invalid('Preview action is not supported.');
}

async function executePersonalFood(
  deps: MemberApiDependencies,
  ctx: MemberContext,
  previewId: string,
  spec: PersonalFoodSpec,
): Promise<Record<string, unknown>> {
  if (!deps.createPersonalFood) throw new MemberApiError('unavailable', 'Personal foods are not available.', 500);
  const provenance = personalFoodProvenance(spec, ctx.personId);
  try {
    const saved = await deps.createPersonalFood(ctx.personId, {
      id: previewId,
      name: spec.name,
      servingG: spec.serving_g,
      calories: spec.nutrients.calories,
      proteinG: spec.nutrients.protein_g,
      carbsG: spec.nutrients.carbs_g,
      fatG: spec.nutrients.fat_g,
      fiberG: spec.nutrients.fiber_g,
      nutrientProvenance: spec.nutrient_provenance,
      provenance,
    });
    return {
      status: 'saved',
      food_id: saved.id,
      name: saved.name,
      verified: false,
      verification: 'unverified',
      origin: spec.origin,
      evidence_class: spec.evidence_class,
      provenance,
    };
  } catch (error) {
    if (error instanceof MemberApiError) throw error;
    throw new MemberApiError('unavailable', 'Personal food could not be saved.', 500);
  }
}

function componentFromSpec(raw: Record<string, unknown>, index: number): MealComponent {
  const serving = typeof raw.serving_g === 'number' && raw.serving_g > 0 ? raw.serving_g : null;
  const quantity = Number(raw.quantity_g);
  const factor = serving == null ? null : quantity / serving;
  const calories = factor == null ? null : scale(raw.calories as number | null, factor);
  const protein = factor == null ? null : scale(raw.protein_g as number | null, factor);
  const carbs = factor == null ? null : scale(raw.carbs_g as number | null, factor);
  const fat = factor == null ? null : scale(raw.fat_g as number | null, factor);
  const fiber = factor == null ? null : scale(raw.fiber_g as number | null, factor);
  const verified = raw.verified === true && factor != null;
  return {
    component_id: `component-${index + 1}`,
    name: String(raw.name),
    quantity,
    unit: 'g',
    quantity_g: quantity,
    food_object_id: String(raw.food_id),
    serving_size_g: serving,
    calories,
    macros: { protein_g: protein, carbs_g: carbs, fat_g: fat, fiber_g: fiber },
    nutrition_basis: 'per_component',
    match_status: raw.food_id ? 'matched' : 'none',
    source_kind: 'food_object',
    needs_review: !verified,
  };
}

async function executeSavedMeal(
  deps: MemberApiDependencies,
  ctx: MemberContext,
  previewId: string,
  spec: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!deps.createMealDocument) throw new MemberApiError('unavailable', 'Saved meals are not available.', 500);
  const components = (spec.components as Record<string, unknown>[]).map(componentFromSpec);
  const servings = Number(spec.servings);
  let calories: number | null = null;
  let protein: number | null = null;
  let carbs: number | null = null;
  let fat: number | null = null;
  let fiber: number | null = null;
  let needsReview = false;
  for (const component of components) {
    calories = add(calories, component.calories);
    protein = add(protein, component.macros.protein_g);
    carbs = add(carbs, component.macros.carbs_g);
    fat = add(fat, component.macros.fat_g);
    fiber = add(fiber, component.macros.fiber_g ?? null);
    if (component.needs_review) needsReview = true;
  }
  const totals = nutrition(calories, protein, carbs, fat, fiber);
  const perServing = nutrition(
    scale(calories, 1 / servings),
    scale(protein, 1 / servings),
    scale(carbs, 1 / servings),
    scale(fat, 1 / servings),
    scale(fiber, 1 / servings),
  );
  const document: MealDocument = {
    schema_version: 1,
    id: previewId,
    person_id: null,
    kind: 'meal',
    review_state: needsReview ? 'needs_review' : 'confirmed',
    title: String(spec.title),
    description: null,
    intents: ['meal'],
    meal_type_hint: null,
    components,
    yield: { servings, confirmed: true },
    recipe_yield_servings: servings,
    serving_label: null,
    prep_notes: null,
    per_serving: perServing,
    totals,
    source: { source_type: 'manual' },
    nds: null,
    nds_version: null,
    classifier_version: null,
    created_at: null,
    updated_at: null,
  };
  try {
    const saved = await deps.createMealDocument(ctx.personId, document);
    return {
      status: 'saved',
      meal_id: saved.id,
      title: saved.title,
      servings: saved.servings,
      link: `${APP_ROUTES.foodMeals}?document=${encodeURIComponent(saved.id)}`,
    };
  } catch (error) {
    if (error instanceof MemberApiError) throw error;
    if (error instanceof Error && error.name === 'MealDocumentValidationError') {
      throw invalid('Saved meal is not valid.');
    }
    throw new MemberApiError('unavailable', 'Saved meal could not be saved.', 500);
  }
}

async function executeSavedMealLog(
  deps: MemberApiDependencies,
  ctx: MemberContext,
  previewId: string,
  spec: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!deps.logMealDocument) throw new MemberApiError('unavailable', 'Saved meals are not available.', 500);
  let entry: MemberJournalRow;
  try {
    entry = await deps.logMealDocument(ctx.personId, String(spec.meal_id), {
      entryId: previewId,
      consumedServings: Number(spec.consumed_servings),
      occurredAt: String(spec.occurred_at),
      timeZone: String(spec.time_zone),
    });
  } catch (error) {
    if (error instanceof MemberApiError) throw error;
    const message = error instanceof Error ? error.message : '';
    if (/not found/i.test(message)) throw notFound();
    throw new MemberApiError('unavailable', 'Saved meal could not be logged.', 500);
  }
  if (entry.payload.meal_group == null) {
    throw new MemberApiError('unavailable', 'Saved meal log was not a grouped entry.', 500);
  }
  return {
    status: 'logged',
    entry_id: entry.id,
    meal_id: spec.meal_id,
    consumed_servings: spec.consumed_servings,
    link: APP_ROUTE_BUILDERS.logEntry(entry.id),
    meal_link: `${APP_ROUTES.foodMeals}?document=${encodeURIComponent(String(spec.meal_id))}`,
  };
}

async function executeSavedMealCorrection(
  deps: MemberApiDependencies,
  ctx: MemberContext,
  spec: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!deps.editGroupedInstance) throw new MemberApiError('unavailable', 'Saved meals are not available.', 500);
  const entryId = String(spec.entry_id);
  const expected = String(spec.expected_version);
  const consumed = Number(spec.consumed_servings);
  const current = await deps.getEntry(ctx.personId, entryId);
  if (!current || current.type !== 'intake') throw notFound();
  if (current.payload.meal_group == null) throw invalid('Only a grouped meal entry can be corrected here.');
  const expectedSnapshot = spec.expected_snapshot;
  if (current.updatedAt !== expected) {
    if (!expectedSnapshot || JSON.stringify(groupedSnapshot(current.payload)) !== JSON.stringify(expectedSnapshot)) {
      throw new MemberApiError('stale', 'The entry changed.', 409);
    }
    return {
      status: 'corrected',
      entry_id: current.id,
      link: APP_ROUTE_BUILDERS.logEntry(current.id),
    };
  }
  const edited = await deps.editGroupedInstance(ctx.personId, entryId, { consumed_servings: consumed }, expected);
  if (edited.status === 'stale') throw new MemberApiError('stale', 'The entry changed.', 409);
  if (edited.status === 'not_found') throw notFound();
  if (edited.status === 'not_grouped') throw invalid('Only a grouped meal entry can be corrected here.');
  return {
    status: 'corrected',
    entry_id: edited.entry.id,
    link: APP_ROUTE_BUILDERS.logEntry(edited.entry.id),
  };
}
