import { addDaysToDateKey, MAX_PLAN_RANGE_DAYS } from '@/lib/plans/planDateRange';
import { buildGroceryItemReadModel } from '@/lib/plans/groceryReadModel';
import type { GroceryItem, PantryOnHandItem } from '@/lib/plans/types';

import { invalid, MemberApiError, notFound } from './errors';
import type { MemberApiDependencies } from './foodLogService';
import type { LibraryPreviewBody } from './libraryActions';

const WEEK_DAYS = 7;
const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack', 'other'] as const;
type MealType = (typeof MEAL_TYPES)[number];

export interface MemberPlannedMealView {
  plannedMealId: string;
  savedMealId: string | null;
  name: string | null;
  mealType: string;
  slotId: string | null;
  executionState: 'pending' | 'eaten' | 'skipped';
}

export interface MemberPlanDayView {
  planId: string;
  date: string;
  dayId: string | null;
  meals: MemberPlannedMealView[];
}

export interface MemberPlanWeekView {
  planId: string;
  startDate: string;
  endDate: string;
  days: MemberPlanDayView[];
}

export interface PlannedAttachment {
  plannedMealId: string;
  planId: string;
  planDayId: string;
  savedMealId: string | null;
  executionState: 'pending' | 'eaten' | 'skipped';
}

export interface PlannedGroceryNeed {
  name: string;
  quantity: number | null;
  unit: string | null;
  foodObjectId: string | null;
  sourcePlannedMealIds: string[];
  notes: string | null;
}

export interface ReconciledGroceryItem {
  id: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  foodObjectId: string | null;
  status: 'pending' | 'have' | 'bought' | 'skipped';
  sourceType: string | null;
  sourcePlannedMealIds: string[];
}

export interface ReconciledGroceryList {
  listId: string;
  items: ReconciledGroceryItem[];
  batchItemIds: string[];
  pendingMealCount: number;
  derivedItemCount: number;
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

function calendarDate(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw invalid(`${label} must be YYYY-MM-DD.`);
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw invalid(`${label} must be YYYY-MM-DD.`);
  }
  return value;
}

function assertSpan(start: string, end: string): void {
  if (end < start) throw invalid('date_end must be on or after date_start.');
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1;
  if (days > MAX_PLAN_RANGE_DAYS) {
    throw invalid(`A grocery window can cover at most ${MAX_PLAN_RANGE_DAYS} days.`);
  }
}

function mealType(value: unknown): MealType {
  if (typeof value !== 'string' || !MEAL_TYPES.includes(value as MealType)) {
    throw invalid('meal_type must be breakfast, lunch, dinner, snack, or other.');
  }
  return value as MealType;
}

function quantity(value: unknown, label: string, allowZero: boolean): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) {
    throw invalid(allowZero
      ? `${label} must be a non-negative finite number.`
      : `${label} must be a positive finite number.`);
  }
  return Math.round(value * 1000) / 1000;
}

function optionalUnit(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== 'string') throw invalid('unit must be a string when provided.');
  const unit = value.trim();
  if (!unit || unit.length > 40) throw invalid('unit is not valid.');
  return unit;
}

function pantryKey(value: unknown): string {
  if (typeof value !== 'string') throw invalid('key is required.');
  const key = value.trim();
  if (!key || key.length > 200 || /[\u0000-\u001f]/.test(key)) throw invalid('key is not valid.');
  return key;
}

function requireDep<T>(value: T | undefined, message: string): T {
  if (!value) throw new MemberApiError('unavailable', message, 500);
  return value;
}

export function assertRemovableSavedMeal(
  attachment: PlannedAttachment | null,
  savedMealId: string,
): asserts attachment is PlannedAttachment {
  if (!attachment || attachment.savedMealId !== savedMealId) throw notFound();
  if (attachment.executionState !== 'pending') {
    throw new MemberApiError(
      'conflict',
      'This planned meal was already handled. Actual consumption stays on the food log.',
      409,
    );
  }
}

function presentMeal(meal: MemberPlannedMealView) {
  return {
    planned_meal_id: meal.plannedMealId,
    saved_meal_id: meal.savedMealId,
    name: meal.name,
    meal_type: meal.mealType,
    slot_id: meal.slotId,
    execution_state: meal.executionState,
    logged: meal.executionState === 'eaten',
    consumption: 'planned' as const,
  };
}

function presentDay(day: MemberPlanDayView) {
  return {
    plan_id: day.planId,
    date: day.date,
    day_id: day.dayId,
    consumption: 'planned' as const,
    actual_consumption: 'not_included' as const,
    meals: day.meals.map(presentMeal),
  };
}

export async function readMemberPlanDay(
  deps: MemberApiDependencies,
  personId: string,
  planId: unknown,
  date: unknown,
) {
  const id = cleanId(planId, 'plan_id');
  const day = calendarDate(date, 'date');
  const read = requireDep(deps.readPlanDay, 'Meal plans are not available.');
  const view = await read(personId, id, day);
  if (!view || view.planId !== id) throw notFound();
  return presentDay(view);
}

export async function readMemberPlanWeek(
  deps: MemberApiDependencies,
  personId: string,
  planId: unknown,
  startDate: unknown,
) {
  const id = cleanId(planId, 'plan_id');
  const start = calendarDate(startDate, 'start_date');
  const end = addDaysToDateKey(start, WEEK_DAYS - 1);
  const read = requireDep(deps.readPlanWeek, 'Meal plans are not available.');
  const view = await read(personId, id, start);
  if (!view || view.planId !== id || view.days.length !== WEEK_DAYS) throw notFound();
  return {
    plan_id: view.planId,
    start_date: start,
    end_date: end,
    consumption: 'planned' as const,
    actual_consumption: 'not_included' as const,
    days: view.days.map(presentDay),
  };
}

export async function planAttachSavedMeal(
  deps: MemberApiDependencies,
  personId: string,
  input: unknown,
): Promise<LibraryPreviewBody> {
  const body = asRecord(input, 'plan attach');
  if ('occurred_at' in body || 'consumed_servings' in body) {
    throw invalid('Attaching a saved meal plans it. It does not log consumption.');
  }
  const planId = cleanId(body.plan_id, 'plan_id');
  const planDayId = cleanId(body.plan_day_id, 'plan_day_id');
  const planSlotId = cleanId(body.plan_slot_id, 'plan_slot_id');
  const type = mealType(body.meal_type);
  const mealId = cleanId(body.meal_id, 'meal_id');
  const lookup = requireDep(deps.getMealDocument, 'Saved meals are not available.');
  const meal = await lookup(personId, mealId);
  if (!meal) throw notFound();
  return {
    kind: 'household',
    summary: `Attach saved meal “${meal.title}” to the plan. This is planned consumption only. The food log and pantry stay unchanged.`,
    warning: null,
    committable: true,
    spec: {
      plan_id: planId,
      plan_day_id: planDayId,
      plan_slot_id: planSlotId,
      meal_type: type,
      meal_id: meal.id,
      title: meal.title,
    },
  };
}

export async function planRemoveSavedMeal(
  deps: MemberApiDependencies,
  personId: string,
  input: unknown,
): Promise<LibraryPreviewBody> {
  const body = asRecord(input, 'plan removal');
  if ('consumed_servings' in body || 'occurred_at' in body) {
    throw invalid('Removing a planned meal does not change food already logged.');
  }
  const plannedMealId = cleanId(body.planned_meal_id, 'planned_meal_id');
  const mealId = cleanId(body.meal_id, 'meal_id');
  const lookup = requireDep(deps.getPlannedAttachment, 'Meal plans are not available.');
  const attachment = await lookup(personId, plannedMealId);
  assertRemovableSavedMeal(attachment, mealId);
  return {
    kind: 'household',
    summary: 'Remove this saved meal from the plan. The saved meal and any food already logged stay.',
    warning: null,
    committable: true,
    spec: { planned_meal_id: plannedMealId, meal_id: mealId },
  };
}

export async function planSetPantry(
  deps: MemberApiDependencies,
  personId: string,
  input: unknown,
): Promise<LibraryPreviewBody> {
  const body = asRecord(input, 'pantry item');
  const foodId = cleanId(body.food_id, 'food_id');
  const amount = quantity(body.quantity, 'quantity', true);
  const unit = optionalUnit(body.unit);
  const food = await deps.getFood(foodId, personId);
  if (!food) throw notFound();
  return {
    kind: 'household',
    summary: `Set pantry to ${amount}${unit ? ` ${unit}` : ''} of “${food.name}”. This does not log consumption or change the meal plan.`,
    warning: null,
    committable: true,
    spec: { food_id: food.id, quantity: amount, unit, name: food.name },
  };
}

export async function planRemovePantry(
  deps: MemberApiDependencies,
  personId: string,
  input: unknown,
): Promise<LibraryPreviewBody> {
  const body = asRecord(input, 'pantry removal');
  const key = pantryKey(body.key);
  const lookup = requireDep(deps.getPantryItem, 'Pantry is not available.');
  const item = await lookup(personId, key);
  if (!item || item.key !== key) throw notFound();
  return {
    kind: 'household',
    summary: `Remove “${item.name}” from pantry. Planned meals stay unchanged.`,
    warning: null,
    committable: true,
    spec: { key },
  };
}

export async function readGroceryRequirements(
  deps: MemberApiDependencies,
  personId: string,
  planId: unknown,
  dateStart: unknown,
  dateEnd: unknown,
) {
  const id = cleanId(planId, 'plan_id');
  const start = calendarDate(dateStart, 'date_start');
  const end = calendarDate(dateEnd, 'date_end');
  assertSpan(start, end);
  const derive = requireDep(deps.deriveGroceryRequirements, 'Grocery requirements are not available.');
  const demand = await derive(personId, id, start, end);
  const items = demand.items.map((need, index) => presentNeed(need, demand.pantry, index));
  return {
    plan_id: id,
    date_start: start,
    date_end: end,
    consumption: 'planned' as const,
    actual_consumption: 'not_included' as const,
    source_meal_count: demand.sourceMealCount,
    pending_meal_count: demand.pendingMealCount,
    empty_reason: demand.emptyReason,
    deduction: 'existing_pantry_policy' as const,
    items,
  };
}

function presentNeed(need: PlannedGroceryNeed, pantry: PantryOnHandItem[], index: number) {
  const item: GroceryItem = {
    id: `requirement-${index}`,
    grocery_list_id: 'requirements',
    person_id: '',
    name: need.name,
    quantity: need.quantity,
    unit: need.unit,
    aisle_category: null,
    food_object_id: need.foodObjectId,
    source_planned_meal_ids: need.sourcePlannedMealIds,
    status: 'pending',
    notes: need.notes,
    source_type: 'planned_meal',
    created_at: '',
    updated_at: '',
  };
  const model = buildGroceryItemReadModel(item, pantry);
  return {
    name: need.name,
    food_id: need.foodObjectId,
    source_planned_meal_ids: need.sourcePlannedMealIds,
    required: {
      quantity: model.required.quantity,
      unit: model.required.unit,
      label: model.required.label,
      needs_review: model.required.needsReview,
    },
    still_to_buy: {
      state: model.stillToBuy.state,
      quantity: model.stillToBuy.quantity,
      label: model.stillToBuy.label,
    },
    consumption: 'planned' as const,
  };
}

export async function planReconcileGroceries(
  deps: MemberApiDependencies,
  _personId: string,
  input: unknown,
): Promise<LibraryPreviewBody> {
  const body = asRecord(input, 'grocery reconciliation');
  if ('force_regenerate' in body || 'forceRegenerate' in body) {
    throw invalid('Reconciliation does not regenerate the list. Manual items and existing statuses stay.');
  }
  const planId = cleanId(body.plan_id, 'plan_id');
  const start = calendarDate(body.date_start, 'date_start');
  const end = calendarDate(body.date_end, 'date_end');
  assertSpan(start, end);
  const target = body.target_list_id == null ? null : cleanId(body.target_list_id, 'target_list_id');
  if (!deps.reconcileGroceryList) throw new MemberApiError('unavailable', 'Grocery reconciliation is not available.', 500);
  return {
    kind: 'household',
    summary: `Reconcile planned meals from ${start} to ${end} into the grocery list. Manual items and existing statuses stay.`,
    warning: null,
    committable: true,
    spec: { plan_id: planId, date_start: start, date_end: end, target_list_id: target },
  };
}

export async function planAcquireGrocery(
  deps: MemberApiDependencies,
  personId: string,
  input: unknown,
): Promise<LibraryPreviewBody> {
  const body = asRecord(input, 'grocery acquisition');
  const itemId = cleanId(body.grocery_item_id, 'grocery_item_id');
  const inspect = requireDep(deps.inspectGroceryAcquisition, 'Grocery acquisition is not available.');
  const acquisition = await inspect(personId, itemId);
  const summary = acquisition.alreadyTransferred
    ? `“${acquisition.name}” was already acquired. Pantry quantity stays unchanged.`
    : `Acquire “${acquisition.name}” into pantry once. This does not log a meal.`;
  return {
    kind: 'household',
    summary,
    warning: null,
    committable: true,
    spec: { grocery_item_id: itemId },
  };
}

function spec(body: LibraryPreviewBody): Record<string, unknown> {
  return body.spec;
}

export async function executeHouseholdPreview(
  deps: MemberApiDependencies,
  personId: string,
  action: string,
  body: LibraryPreviewBody,
): Promise<Record<string, unknown>> {
  const data = spec(body);
  if (action === 'attach_saved_meal') return executeAttach(deps, personId, data);
  if (action === 'remove_saved_meal') return executeRemove(deps, personId, data);
  if (action === 'set_pantry_item') return executeSetPantry(deps, personId, data);
  if (action === 'remove_pantry_item') return executeRemovePantry(deps, personId, data);
  if (action === 'reconcile_grocery_list') return executeReconcile(deps, personId, data);
  if (action === 'acquire_grocery_pantry') return executeAcquire(deps, personId, data);
  throw invalid('Preview action is not supported.');
}

async function executeAttach(deps: MemberApiDependencies, personId: string, data: Record<string, unknown>) {
  const attach = requireDep(deps.attachSavedMeal, 'Meal plans are not available.');
  const attached = await attach(personId, {
    planId: cleanId(data.plan_id, 'plan_id'),
    planDayId: cleanId(data.plan_day_id, 'plan_day_id'),
    planSlotId: cleanId(data.plan_slot_id, 'plan_slot_id'),
    mealType: mealType(data.meal_type),
    mealId: cleanId(data.meal_id, 'meal_id'),
  });
  return {
    status: attached.reused ? 'already_attached' : 'attached',
    planned_meal_id: attached.plannedMealId,
    saved_meal_id: attached.savedMealId,
    reused: attached.reused,
    consumption: 'planned',
    actual_consumption: 'not_included',
  };
}

async function executeRemove(deps: MemberApiDependencies, personId: string, data: Record<string, unknown>) {
  const remove = requireDep(deps.removeSavedMeal, 'Meal plans are not available.');
  const mealId = cleanId(data.meal_id, 'meal_id');
  const plannedMealId = cleanId(data.planned_meal_id, 'planned_meal_id');
  const removed = await remove(personId, { plannedMealId, mealId });
  return {
    status: 'removed',
    planned_meal_id: plannedMealId,
    saved_meal_id: mealId,
    removed: removed.removed,
    consumption: 'planned',
    actual_consumption: 'not_included',
  };
}

async function executeSetPantry(deps: MemberApiDependencies, personId: string, data: Record<string, unknown>) {
  const set = requireDep(deps.setPantryItem, 'Pantry is not available.');
  const item = await set(personId, {
    foodObjectId: cleanId(data.food_id, 'food_id'),
    quantity: quantity(data.quantity, 'quantity', true),
    unit: data.unit == null ? null : optionalUnit(data.unit),
  });
  return {
    status: 'set',
    key: item.key,
    food_id: item.food_object_id,
    name: item.name,
    quantity: item.quantity,
    unit: item.unit,
    consumption: 'inventory',
    actual_consumption: 'not_included',
  };
}

async function executeRemovePantry(deps: MemberApiDependencies, personId: string, data: Record<string, unknown>) {
  const remove = requireDep(deps.removePantryItem, 'Pantry is not available.');
  const key = pantryKey(data.key);
  const removed = await remove(personId, key);
  if (!removed.removed) throw notFound();
  return { status: 'removed', key, consumption: 'inventory' };
}

async function executeReconcile(deps: MemberApiDependencies, personId: string, data: Record<string, unknown>) {
  const reconcile = requireDep(deps.reconcileGroceryList, 'Grocery reconciliation is not available.');
  const list = await reconcile(personId, {
    planId: cleanId(data.plan_id, 'plan_id'),
    dateStart: calendarDate(data.date_start, 'date_start'),
    dateEnd: calendarDate(data.date_end, 'date_end'),
    targetListId: data.target_list_id == null ? null : cleanId(data.target_list_id, 'target_list_id'),
  });
  return {
    status: 'reconciled',
    list_id: list.listId,
    consumption: 'planned',
    actual_consumption: 'not_included',
    pending_meal_count: list.pendingMealCount,
    derived_item_count: list.derivedItemCount,
    batch_item_ids: list.batchItemIds,
    items: list.items.map((item) => ({
      id: item.id,
      name: item.name,
      quantity: item.quantity,
      unit: item.unit,
      food_id: item.foodObjectId,
      status: item.status,
      source_type: item.sourceType,
      source_planned_meal_ids: item.sourcePlannedMealIds,
    })),
  };
}

async function executeAcquire(deps: MemberApiDependencies, personId: string, data: Record<string, unknown>) {
  const acquire = requireDep(deps.acquireGroceryIntoPantry, 'Grocery acquisition is not available.');
  const result = await acquire(personId, cleanId(data.grocery_item_id, 'grocery_item_id'));
  return {
    status: result.alreadyTransferred ? 'already_acquired' : 'acquired',
    grocery_item_id: result.groceryItemId,
    name: result.name,
    already_transferred: result.alreadyTransferred,
    quantity_added: result.quantityAdded,
    committed_quantity_added: result.committedQuantityAdded,
    grocery_status: result.groceryStatus,
    pantry: result.pantry
      ? {
        key: result.pantry.key,
        food_id: result.pantry.foodObjectId,
        name: result.pantry.name,
        quantity: result.pantry.quantity,
        unit: result.pantry.unit,
      }
      : null,
    consumption: 'acquired',
    planned_consumption: 'not_changed',
    actual_consumption: 'not_included',
  };
}

export async function readPantry(deps: MemberApiDependencies, personId: string) {
  const list = requireDep(deps.listPantry, 'Pantry is not available.');
  const items = await list(personId);
  return {
    items: items.map((item) => ({
      key: item.key,
      food_id: item.food_object_id,
      name: item.name,
      quantity: item.quantity,
      unit: item.unit,
      updated_at: item.updated_at,
    })),
  };
}
