import { getFoodVisibleToMember } from '@/lib/food/foodServerService';
import { getMealDocumentForPerson } from '@/lib/meals/mealDocumentServerService';
import { attachCanonicalMealForPerson } from '@/lib/plans/mealCreation/attachCanonicalMealForPerson';
import { readSourceMealDocumentId } from '@/lib/plans/mealDocumentPlanPointer';
import {
  deletePlannedMeal,
  getPlanDetail,
  getPlannedMeal,
  recomputePlanDayProjection,
} from '@/lib/plans/planServerService';
import { PlanNotFoundError, PlanRequestValidationError } from '@/lib/plans/planRequestErrors';
import { addDaysToDateKey } from '@/lib/plans/planDateRange';
import {
  createPantryOnHandItem,
  deriveGroceryDemandForScope,
  listPantryOnHandItems,
  updateGroceryItemStatus,
} from '@/lib/plans/groceryServerService';
import {
  GroceryListConflictError,
  GroceryListNotFoundError,
  GroceryListValidationError,
  reconcilePlanScopeIntoGroceryList,
} from '@/lib/plans/groceryListService';
import {
  deletePantryOnHandItem,
  normalizePantryOnHandUnit,
  pantryOnHandKey,
  savePantryOnHandItem,
} from '@/lib/plans/groceryStateStore';
import type { PlannedMeal, PlannedMealType } from '@/lib/plans/types';
import { supabaseAdmin } from '@/lib/supabaseServerClient';

import { invalid, MemberApiError, notFound } from './errors';
import type { MemberApiDependencies } from './foodLogService';
import {
  commitGroceryPantryTransfer,
  inspectGroceryPantryTransfer,
  type GroceryItemStatus,
  type GroceryTransferPort,
  type TransferGroceryItem,
  type UnitIdentity,
} from './groceryPantryTransfer';
import { assertRemovableSavedMeal, type PlannedAttachment } from './householdActions';

const WEEK_DAYS = 7;

const canonicalIdentity: UnitIdentity = {
  normalize: (unit) => normalizePantryOnHandUnit(unit),
  key: (foodObjectId, unit) => pantryOnHandKey(foodObjectId, unit),
};

function mapKnownError(error: unknown): never {
  if (error instanceof MemberApiError) throw error;
  if (error instanceof PlanNotFoundError || error instanceof GroceryListNotFoundError) throw notFound();
  if (error instanceof PlanRequestValidationError || error instanceof GroceryListValidationError) {
    throw invalid(error.message);
  }
  if (error instanceof GroceryListConflictError) {
    throw new MemberApiError('conflict', error.message, 409);
  }
  throw error;
}

function plannedMealView(meal: PlannedMeal) {
  const state = meal.execution_state ?? 'pending';
  return {
    plannedMealId: meal.id,
    savedMealId: readSourceMealDocumentId(meal.payload),
    name: meal.name,
    mealType: meal.meal_type,
    slotId: meal.plan_slot_id,
    executionState: state === 'eaten' || state === 'skipped' ? state : 'pending' as const,
  };
}

function dayView(planId: string, date: string, dayId: string | null, meals: PlannedMeal[]) {
  return {
    planId,
    date,
    dayId,
    meals: dayId
      ? meals.filter((meal) => meal.plan_day_id === dayId).map(plannedMealView)
      : [],
  };
}

function attachmentFrom(meal: PlannedMeal | null): PlannedAttachment | null {
  if (!meal) return null;
  const state = meal.execution_state ?? 'pending';
  return {
    plannedMealId: meal.id,
    planId: meal.plan_id,
    planDayId: meal.plan_day_id,
    savedMealId: readSourceMealDocumentId(meal.payload),
    executionState: state === 'eaten' || state === 'skipped' ? state : 'pending',
  };
}

function groceryPort(): GroceryTransferPort {
  return {
    async loadItem(personId, itemId) {
      const { data, error } = await supabaseAdmin
        .from('grocery_items')
        .select('id, name, food_object_id, quantity, unit, status')
        .eq('id', itemId)
        .eq('person_id', personId)
        .maybeSingle();
      if (error) throw new MemberApiError('unavailable', 'Grocery acquisition is not available.', 500);
      if (!data) return null;
      const status = data.status;
      const allowed: GroceryItemStatus[] = ['pending', 'have', 'bought', 'skipped'];
      return {
        id: String(data.id),
        name: String(data.name ?? ''),
        foodObjectId: data.food_object_id == null ? null : String(data.food_object_id),
        quantity: data.quantity == null ? null : Number(data.quantity),
        unit: data.unit == null ? null : String(data.unit),
        status: allowed.includes(status as GroceryItemStatus) ? status as GroceryItemStatus : 'pending',
      } satisfies TransferGroceryItem;
    },
    async loadPantry(personId, key) {
      const items = await listPantryOnHandItems(personId);
      return items.find((item) => item.key === key) ?? null;
    },
    async hasTransfer(personId, itemId) {
      const { data, error } = await supabaseAdmin
        .from('member_api_v1_grocery_transfers')
        .select('grocery_item_id')
        .eq('person_id', personId)
        .eq('grocery_item_id', itemId)
        .maybeSingle();
      if (error) throw new MemberApiError('unavailable', 'Grocery acquisition is not available.', 500);
      return Boolean(data);
    },
    async insertTransfer(input) {
      const { error } = await supabaseAdmin.from('member_api_v1_grocery_transfers').insert({
        person_id: input.personId,
        grocery_item_id: input.itemId,
        pantry_key: input.key,
        quantity_added: input.quantityAdded,
        unit: input.unit,
      });
      if (!error) return 'inserted';
      if (error.code === '23505') return 'duplicate';
      throw new MemberApiError('unavailable', 'Grocery acquisition is not available.', 500);
    },
    async deleteTransfer(personId, itemId) {
      const { error } = await supabaseAdmin
        .from('member_api_v1_grocery_transfers')
        .delete()
        .eq('person_id', personId)
        .eq('grocery_item_id', itemId);
      if (error) throw new MemberApiError('unavailable', 'Grocery acquisition is not available.', 500);
    },
    async savePantry(personId, item) {
      await savePantryOnHandItem(personId, item);
    },
    async deletePantry(personId, key) {
      await deletePantryOnHandItem(personId, key);
    },
    async markBought(personId, itemId) {
      await updateGroceryItemStatus(personId, itemId, 'bought');
    },
    async acquireAtomic(input) {
      const { data, error } = await supabaseAdmin.rpc('member_api_v1_acquire_grocery_into_pantry', {
        p_person_id: input.personId,
        p_item_id: input.itemId,
        p_key: input.key,
        p_unit: input.unit,
        p_name: input.name,
      });
      if (error) throw new MemberApiError('unavailable', 'Grocery acquisition is not available.', 500);
      const row = (data ?? {}) as {
        outcome?: string;
        quantity?: number | string | null;
        status?: string;
        name?: string;
      };
      if (row.outcome === 'not_found') throw notFound();
      if (row.outcome !== 'acquired' && row.outcome !== 'duplicate') {
        throw invalid('This grocery item cannot move into pantry.');
      }
      const allowed: GroceryItemStatus[] = ['pending', 'have', 'bought', 'skipped'];
      const status = allowed.includes(row.status as GroceryItemStatus) ? row.status as GroceryItemStatus : 'bought';
      return {
        outcome: row.outcome,
        quantity: row.quantity == null ? null : Number(row.quantity),
        status,
        name: row.name || input.name,
      };
    },
  };
}

export function householdDependencies(): Pick<
  MemberApiDependencies,
  | 'readPlanDay'
  | 'readPlanWeek'
  | 'getPlannedAttachment'
  | 'attachSavedMeal'
  | 'removeSavedMeal'
  | 'listPantry'
  | 'getPantryItem'
  | 'setPantryItem'
  | 'removePantryItem'
  | 'deriveGroceryRequirements'
  | 'reconcileGroceryList'
  | 'inspectGroceryAcquisition'
  | 'acquireGroceryIntoPantry'
> {
  const port = groceryPort();
  return {
    async readPlanDay(personId, planId, date) {
      const detail = await getPlanDetail(personId, planId);
      if (!detail) return null;
      const day = detail.days.find((candidate) => candidate.date_local === date) ?? null;
      return dayView(detail.plan.id, date, day?.id ?? null, detail.meals);
    },
    async readPlanWeek(personId, planId, startDate) {
      const detail = await getPlanDetail(personId, planId);
      if (!detail) return null;
      const dates = Array.from({ length: WEEK_DAYS }, (_, index) => addDaysToDateKey(startDate, index));
      return {
        planId: detail.plan.id,
        startDate: dates[0] ?? startDate,
        endDate: dates[WEEK_DAYS - 1] ?? startDate,
        days: dates.map((date) => {
          const day = detail.days.find((candidate) => candidate.date_local === date) ?? null;
          return dayView(detail.plan.id, date, day?.id ?? null, detail.meals);
        }),
      };
    },
    async getPlannedAttachment(personId, plannedMealId) {
      return attachmentFrom(await getPlannedMeal(personId, plannedMealId));
    },
    async attachSavedMeal(personId, input) {
      const document = await getMealDocumentForPerson(personId, input.mealId);
      if (!document?.id) throw notFound();
      try {
        const attached = await attachCanonicalMealForPerson({
          personId,
          planId: input.planId,
          planDayId: input.planDayId,
          planSlotId: input.planSlotId,
          mealType: input.mealType as PlannedMealType,
          document,
        });
        return {
          plannedMealId: attached.meal.id,
          savedMealId: document.id,
          reused: attached.reused,
        };
      } catch (error) {
        return mapKnownError(error);
      }
    },
    async removeSavedMeal(personId, input) {
      const attachment = attachmentFrom(await getPlannedMeal(personId, input.plannedMealId));
      assertRemovableSavedMeal(attachment, input.mealId);
      try {
        await deletePlannedMeal(personId, attachment.plannedMealId);
        await recomputePlanDayProjection(personId, attachment.planDayId);
      } catch (error) {
        return mapKnownError(error);
      }
      return { removed: true };
    },
    listPantry: (personId) => listPantryOnHandItems(personId),
    async getPantryItem(personId, key) {
      const items = await listPantryOnHandItems(personId);
      return items.find((item) => item.key === key) ?? null;
    },
    async setPantryItem(personId, input) {
      const food = await getFoodVisibleToMember(input.foodObjectId, personId);
      if (!food) throw notFound();
      try {
        const saved = await createPantryOnHandItem({
          personId,
          foodObjectId: input.foodObjectId,
          quantity: input.quantity,
          unit: input.unit,
        });
        return saved.item;
      } catch (error) {
        return mapKnownError(error);
      }
    },
    async removePantryItem(personId, key) {
      const removed = await deletePantryOnHandItem(personId, key);
      return { removed };
    },
    async deriveGroceryRequirements(personId, planId, dateStart, dateEnd) {
      const demand = await deriveGroceryDemandForScope({ personId, planId, dateStart, dateEnd });
      return {
        items: demand.items.map((item) => ({
          name: item.name,
          quantity: item.quantity,
          unit: item.unit,
          foodObjectId: item.food_object_id,
          sourcePlannedMealIds: item.source_planned_meal_ids,
          notes: item.notes,
        })),
        pantry: demand.pantry_items,
        sourceMealCount: demand.source_meal_count,
        pendingMealCount: demand.pending_meal_count,
        emptyReason: demand.empty_reason,
      };
    },
    async reconcileGroceryList(personId, input) {
      try {
        const result = await reconcilePlanScopeIntoGroceryList({
          personId,
          planId: input.planId,
          dateStart: input.dateStart,
          dateEnd: input.dateEnd,
          targetListId: input.targetListId,
        });
        return {
          listId: result.target_list.id,
          batchItemIds: result.batch_item_ids,
          pendingMealCount: result.pending_meal_count,
          derivedItemCount: result.derived_item_count,
          items: result.items.map((item) => ({
            id: item.id,
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            foodObjectId: item.food_object_id,
            status: item.status,
            sourceType: item.source_type ?? null,
            sourcePlannedMealIds: item.source_planned_meal_ids ?? [],
          })),
        };
      } catch (error) {
        return mapKnownError(error);
      }
    },
    inspectGroceryAcquisition: (personId, itemId) => inspectGroceryPantryTransfer(
      port,
      personId,
      itemId,
      canonicalIdentity,
    ),
    acquireGroceryIntoPantry: (personId, itemId) => commitGroceryPantryTransfer(
      port,
      personId,
      itemId,
      canonicalIdentity,
    ),
  };
}
