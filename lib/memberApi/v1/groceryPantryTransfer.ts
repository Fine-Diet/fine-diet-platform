import type { PantryOnHandItem } from '@/lib/plans/types';

import { invalid, MemberApiError, notFound } from './errors';

export type GroceryItemStatus = 'pending' | 'have' | 'bought' | 'skipped';

export interface TransferGroceryItem {
  id: string;
  name: string;
  foodObjectId: string | null;
  quantity: number | null;
  unit: string | null;
  status: GroceryItemStatus;
}

export interface UnitIdentity {
  normalize(unit: string | null): string | null;
  key(foodObjectId: string, unit: string | null): string;
}

/** Identity used when a caller has not supplied the pantry store's normalizer. */
export const literalUnitIdentity: UnitIdentity = {
  normalize(unit) {
    const raw = (unit ?? '').toLowerCase().trim().replace(/\.$/, '');
    return raw || null;
  },
  key(foodObjectId, unit) {
    return `${foodObjectId}::${literalUnitIdentity.normalize(unit) ?? ''}`;
  },
};

export interface GroceryTransferPort {
  loadItem(personId: string, itemId: string): Promise<TransferGroceryItem | null>;
  loadPantry(personId: string, key: string): Promise<PantryOnHandItem | null>;
  hasTransfer(personId: string, itemId: string): Promise<boolean>;
  insertTransfer(input: {
    personId: string;
    itemId: string;
    key: string;
    quantityAdded: number;
    unit: string;
  }): Promise<'inserted' | 'duplicate'>;
  deleteTransfer(personId: string, itemId: string): Promise<void>;
  savePantry(personId: string, item: PantryOnHandItem): Promise<void>;
  deletePantry(personId: string, key: string): Promise<void>;
  markBought(personId: string, itemId: string): Promise<void>;
  /** Serializes acquisitions that land on one pantry row. */
  exclusive?(personId: string, key: string, task: () => Promise<GroceryAcquisitionResult>): Promise<GroceryAcquisitionResult>;
  /**
   * One database transaction. When this is present it is the only writer:
   * the ledger insert, pantry addition, and bought status commit or roll back together.
   */
  acquireAtomic?(input: {
    personId: string;
    itemId: string;
    key: string;
    unit: string;
    name: string;
  }): Promise<{
    outcome: 'acquired' | 'duplicate';
    quantity: number | null;
    status: GroceryItemStatus;
    name: string;
  }>;
}

export interface GroceryTransferDecision {
  alreadyTransferred: boolean;
  quantityAdded: number;
  nextQuantity: number | null;
  unit: string | null;
  key: string | null;
  foodObjectId: string | null;
  name: string;
}

/**
 * One grocery row moves into pantry once.
 * A repeated transfer adds nothing. Unresolved rows and unit mismatches do not move.
 */
export function decideGroceryPantryTransfer(
  input: {
    item: TransferGroceryItem;
    pantry: PantryOnHandItem | null;
    alreadyTransferred: boolean;
  },
  identity: UnitIdentity,
): GroceryTransferDecision {
  if (input.alreadyTransferred) {
    return {
      alreadyTransferred: true,
      quantityAdded: 0,
      nextQuantity: input.pantry?.quantity ?? null,
      unit: input.pantry?.unit ?? null,
      key: input.pantry?.key ?? null,
      foodObjectId: input.item.foodObjectId,
      name: input.pantry?.name ?? input.item.name,
    };
  }
  if (!input.item.foodObjectId) {
    throw invalid('Resolve this grocery item before acquiring it into pantry.');
  }
  if (typeof input.item.quantity !== 'number' || !Number.isFinite(input.item.quantity) || input.item.quantity <= 0) {
    throw invalid('This grocery item needs a positive amount before it can move into pantry.');
  }
  const unit = identity.normalize(input.item.unit);
  if (!unit) throw invalid('This grocery item needs a unit before it can move into pantry.');
  const key = identity.key(input.item.foodObjectId, unit);
  if (input.pantry && input.pantry.quantity == null) {
    throw invalid('Pantry amount needs review before a transfer.');
  }
  if (input.pantry && input.pantry.key !== key) {
    throw invalid('Pantry unit does not safely match this grocery item.');
  }
  const nextQuantity = Math.round(((input.pantry?.quantity ?? 0) + input.item.quantity) * 1000) / 1000;
  return {
    alreadyTransferred: false,
    quantityAdded: input.item.quantity,
    nextQuantity,
    unit,
    key,
    foodObjectId: input.item.foodObjectId,
    name: input.item.name || input.pantry?.name || 'Pantry item',
  };
}

export interface GroceryAcquisitionResult {
  groceryItemId: string;
  name: string;
  alreadyTransferred: boolean;
  quantityAdded: number;
  groceryStatus: GroceryItemStatus;
  pantry: {
    key: string;
    foodObjectId: string;
    name: string;
    quantity: number | null;
    unit: string | null;
  } | null;
}

function present(
  item: TransferGroceryItem,
  decision: GroceryTransferDecision,
  status: GroceryItemStatus,
): GroceryAcquisitionResult {
  const pantry = decision.key && decision.foodObjectId
    ? {
      key: decision.key,
      foodObjectId: decision.foodObjectId,
      name: decision.name,
      quantity: decision.nextQuantity,
      unit: decision.unit,
    }
    : null;
  return {
    groceryItemId: item.id,
    name: decision.name,
    alreadyTransferred: decision.alreadyTransferred,
    quantityAdded: decision.quantityAdded,
    groceryStatus: status,
    pantry,
  };
}

async function loadDecision(
  port: GroceryTransferPort,
  personId: string,
  itemId: string,
  identity: UnitIdentity,
): Promise<{ item: TransferGroceryItem; decision: GroceryTransferDecision }> {
  const item = await port.loadItem(personId, itemId);
  if (!item) throw notFound();
  const alreadyTransferred = await port.hasTransfer(personId, itemId);
  const unit = identity.normalize(item.unit);
  const key = item.foodObjectId && unit ? identity.key(item.foodObjectId, unit) : null;
  const pantry = key ? await port.loadPantry(personId, key) : null;
  const decision = decideGroceryPantryTransfer({ item, pantry, alreadyTransferred }, identity);
  return { item, decision };
}

export async function inspectGroceryPantryTransfer(
  port: GroceryTransferPort,
  personId: string,
  itemId: string,
  identity: UnitIdentity = literalUnitIdentity,
): Promise<GroceryAcquisitionResult> {
  const { item, decision } = await loadDecision(port, personId, itemId, identity);
  return present(item, decision, item.status);
}

async function commitGroceryPantryTransferBody(
  port: GroceryTransferPort,
  personId: string,
  itemId: string,
  identity: UnitIdentity,
): Promise<GroceryAcquisitionResult> {
  const { item, decision } = await loadDecision(port, personId, itemId, identity);
  if (decision.alreadyTransferred || !decision.key || !decision.foodObjectId || decision.nextQuantity == null || !decision.unit) {
    return present(item, decision, item.status);
  }
  if (port.acquireAtomic) {
    const atomic = await port.acquireAtomic({
      personId,
      itemId,
      key: decision.key,
      unit: decision.unit,
      name: decision.name,
    });
    const quantityAdded = atomic.outcome === 'acquired' ? decision.quantityAdded : 0;
    return {
      groceryItemId: item.id,
      name: atomic.name,
      alreadyTransferred: atomic.outcome === 'duplicate',
      quantityAdded,
      groceryStatus: atomic.status,
      pantry: {
        key: decision.key,
        foodObjectId: decision.foodObjectId,
        name: atomic.name,
        quantity: atomic.quantity,
        unit: decision.unit,
      },
    };
  }
  const lockedPantry = await port.loadPantry(personId, decision.key);
  const locked = decideGroceryPantryTransfer(
    { item, pantry: lockedPantry, alreadyTransferred: false },
    identity,
  );
  if (!locked.key || !locked.foodObjectId || locked.nextQuantity == null || !locked.unit) {
    return present(item, locked, item.status);
  }
  const previous = lockedPantry;
  const inserted = await port.insertTransfer({
    personId,
    itemId,
    key: locked.key,
    quantityAdded: locked.quantityAdded,
    unit: locked.unit,
  });
  if (inserted === 'duplicate') {
    const current = await port.loadPantry(personId, locked.key);
    const raced = decideGroceryPantryTransfer(
      { item, pantry: current, alreadyTransferred: true },
      identity,
    );
    return present(item, raced, item.status);
  }
  const current = await port.loadPantry(personId, locked.key);
  const nextQuantity = Math.round(((current?.quantity ?? 0) + locked.quantityAdded) * 1000) / 1000;
  const next: PantryOnHandItem = {
    key: locked.key,
    food_object_id: locked.foodObjectId,
    name: locked.name,
    quantity: nextQuantity,
    unit: locked.unit,
    updated_at: new Date().toISOString(),
  };
  try {
    await port.savePantry(personId, next);
    await port.markBought(personId, itemId);
  } catch (error) {
    try {
      await port.deleteTransfer(personId, itemId);
      if (previous) await port.savePantry(personId, previous);
      else await port.deletePantry(personId, locked.key);
    } catch {
      throw new MemberApiError('unavailable', 'Grocery acquisition could not be reversed.', 500);
    }
    throw error;
  }
  return present(item, { ...locked, nextQuantity }, 'bought');
}

export async function commitGroceryPantryTransfer(
  port: GroceryTransferPort,
  personId: string,
  itemId: string,
  identity: UnitIdentity = literalUnitIdentity,
): Promise<GroceryAcquisitionResult> {
  const item = await port.loadItem(personId, itemId);
  if (!item) throw notFound();
  const unit = identity.normalize(item.unit);
  const key = item.foodObjectId && unit ? identity.key(item.foodObjectId, unit) : `unresolved:${itemId}`;
  const run = () => commitGroceryPantryTransferBody(port, personId, itemId, identity);
  if (port.exclusive) return port.exclusive(personId, key, run);
  return run();
}
