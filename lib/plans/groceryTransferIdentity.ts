import { groceryItemMatchKey } from './groceryMatchKeys';

/**
 * Identity of one planned grocery need. Regeneration creates a new row id
 * for the same plan, dates, food, and unit, so the transfer ledger uses this
 * key instead of the row id. The database function builds the same string.
 */
export function groceryTransferKey(input: {
  planId: string;
  dateStart: string;
  dateEnd: string;
  foodObjectId: string | null;
  name: string;
  unit: string | null;
}): string {
  const match = groceryItemMatchKey({
    food_object_id: input.foodObjectId,
    name: input.name,
    unit: input.unit,
  });
  return [input.planId, input.dateStart, input.dateEnd, match].join('\u001f');
}
