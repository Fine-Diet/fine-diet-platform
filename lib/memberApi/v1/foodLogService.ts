import { randomUUID } from 'crypto';

import { confirmationUrlFor } from './confirmPresentation';

import { logDraftJournalId } from '@/lib/logDraft/logDraftIds';
import { APP_ROUTE_BUILDERS } from '@/lib/routes/appRoutes';
import { calculateDailyTotals, type JournalEntry } from '@/lib/journal/types';
import { computeQuantities } from '@/lib/units/convert';
import { invalid, MemberApiError, notAuthorized, notFound } from './errors';
import {
  COMMIT_LEASE_MS,
  requestHash,
  type ClaimCommitInput,
  type ConfirmationStore,
  type StoredPreview,
} from './confirmationStore';
import type { RateBucket, RateDecision } from './rateLimit';
import type { MealDocument } from '@/lib/meals/types';
import type { PantryOnHandItem } from '@/lib/plans/types';
import {
  executeLibraryPreview,
  planPersonalFood,
  planSavedMeal,
  planSavedMealCorrection,
  planSavedMealLog,
  type LibraryPreviewBody,
} from './libraryActions';
import {
  executeHouseholdPreview,
  planAcquireGrocery,
  planAttachSavedMeal,
  planReconcileGroceries,
  planRemovePantry,
  planRemoveSavedMeal,
  planSetPantry,
  readGroceryRequirements,
  readMemberPlanDay,
  readMemberPlanWeek,
  readPantry,
  type MemberPlanDayView,
  type MemberPlanWeekView,
  type PlannedAttachment,
  type PlannedGroceryNeed,
  type ReconciledGroceryList,
} from './householdActions';
import type { GroceryAcquisitionResult } from './groceryPantryTransfer';
import { resolveOccurredInstant } from './occurredAt';
import type { PersonalFoodInsert } from './personalFood';

export type MemberScope =
  | 'food.read'
  | 'food.write'
  | 'journal.read'
  | 'journal.write'
  | 'plan.read'
  | 'plan.write'
  | 'pantry.read'
  | 'pantry.write'
  | 'grocery.read'
  | 'grocery.write';

export function scopeForMemberAction(action: string): MemberScope {
  if (action === 'create_personal_food') return 'food.write';
  if (action === 'attach_saved_meal' || action === 'remove_saved_meal') return 'plan.write';
  if (action === 'set_pantry_item' || action === 'remove_pantry_item') return 'pantry.write';
  if (action === 'reconcile_grocery_list' || action === 'acquire_grocery_pantry') return 'grocery.write';
  return 'journal.write';
}

function requireActionScopes(ctx: MemberContext, action: string): void {
  requireScope(ctx, scopeForMemberAction(action));
  if (action === 'acquire_grocery_pantry') requireScope(ctx, 'pantry.write');
}

export interface MemberContext {
  authUserId: string;
  personId: string;
  connectionId: string;
  scopes: MemberScope[];
  grantSource: 'entitlement' | 'legacy_subscription_compat';
}

export interface MemberFood {
  id: string;
  name: string;
  brandName: string | null;
  servingSizeG: number | null;
  servingUnit: string | null;
  measures: Array<{ unit: string; grams: number; label?: string }>;
  calories: number | null;
  proteinG: number | null;
  carbsG: number | null;
  fatG: number | null;
  fiberG: number | null;
  sourceType: string;
  sourceProvider: string | null;
  confidence: string | null;
  verified: boolean;
  updatedAt: string;
}

export interface MemberJournalRow {
  id: string;
  type: string;
  occurredAt: string;
  updatedAt: string;
  quantityG: number | null;
  payload: Record<string, unknown>;
}

export interface MemberApiDependencies {
  now: () => Date;
  lookupGrant: (personId: string) => Promise<{ allowed: boolean; failed?: boolean }>;
  searchFoods: (query: string, personId: string, limit: number) => Promise<MemberFood[]>;
  getFood: (foodId: string, personId: string) => Promise<MemberFood | null>;
  commitDraft: (
    personId: string,
    input: {
      sessionId: string;
      occurredAt: string;
      requestTimeZone: string;
      entries: Array<{ draftEntryId: string; payload: Record<string, unknown> }>;
    },
  ) => Promise<{ entries: MemberJournalRow[]; alreadyCommitted: boolean }>;
  listIntakeDay: (personId: string, date: string) => Promise<MemberJournalRow[]>;
  getEntry: (personId: string, entryId: string) => Promise<MemberJournalRow | null>;
  updateEntry: (
    personId: string,
    entryId: string,
    patch: {
      occurredAt?: Date;
      payload: Record<string, unknown>;
      quantityG?: number;
      requestTimeZone: string;
      expectedUpdatedAt?: string;
    },
  ) => Promise<MemberJournalRow | null>;
  deleteEntry: (personId: string, entryId: string, expectedUpdatedAt: string) => Promise<boolean>;
  takeRate?: (personId: string, bucket: RateBucket, nowMs: number) => Promise<RateDecision>;
  createPersonalFood?: (personId: string, input: PersonalFoodInsert) => Promise<{ id: string; name: string }>;
  createMealDocument?: (
    personId: string,
    document: MealDocument,
  ) => Promise<{ id: string; title: string; servings: number | null }>;
  getMealDocument?: (
    personId: string,
    mealId: string,
  ) => Promise<{ id: string; title: string; servings: number | null } | null>;
  logMealDocument?: (
    personId: string,
    mealId: string,
    input: { entryId: string; consumedServings: number; occurredAt: string; timeZone: string },
  ) => Promise<MemberJournalRow>;
  editGroupedInstance?: (
    personId: string,
    entryId: string,
    patch: { consumed_servings: number },
    expectedUpdatedAt: string,
  ) => Promise<
    | { status: 'ok'; entry: MemberJournalRow }
    | { status: 'not_found' }
    | { status: 'stale' }
    | { status: 'not_grouped' }
  >;
  readPlanDay?: (personId: string, planId: string, date: string) => Promise<MemberPlanDayView | null>;
  readPlanWeek?: (personId: string, planId: string, startDate: string) => Promise<MemberPlanWeekView | null>;
  getPlannedAttachment?: (personId: string, plannedMealId: string) => Promise<PlannedAttachment | null>;
  attachSavedMeal?: (
    personId: string,
    input: { planId: string; planDayId: string; planSlotId: string; mealType: string; mealId: string },
  ) => Promise<{ plannedMealId: string; savedMealId: string; reused: boolean }>;
  removeSavedMeal?: (
    personId: string,
    input: { plannedMealId: string; mealId: string },
  ) => Promise<{ removed: boolean }>;
  listPantry?: (personId: string) => Promise<PantryOnHandItem[]>;
  getPantryItem?: (personId: string, key: string) => Promise<PantryOnHandItem | null>;
  setPantryItem?: (
    personId: string,
    input: { foodObjectId: string; quantity: number; unit: string | null },
  ) => Promise<PantryOnHandItem>;
  removePantryItem?: (personId: string, key: string) => Promise<{ removed: boolean }>;
  deriveGroceryRequirements?: (
    personId: string,
    planId: string,
    dateStart: string,
    dateEnd: string,
  ) => Promise<{
    items: PlannedGroceryNeed[];
    pantry: PantryOnHandItem[];
    sourceMealCount: number;
    pendingMealCount: number;
    emptyReason: string | null;
  }>;
  reconcileGroceryList?: (
    personId: string,
    input: { planId: string; dateStart: string; dateEnd: string; targetListId: string | null },
  ) => Promise<ReconciledGroceryList>;
  inspectGroceryAcquisition?: (personId: string, itemId: string) => Promise<GroceryAcquisitionResult>;
  acquireGroceryIntoPantry?: (personId: string, itemId: string) => Promise<GroceryAcquisitionResult>;
  store: ConfirmationStore;
}

const SEARCH_CAP = 20;
const ITEM_CAP = 10;
const PREVIEW_MS = 5 * 60 * 1000;
const JOURNAL_PREVIEW_MS = 15 * 60 * 1000;
const JOURNAL_PREVIEW_ACTIONS = new Set(['commit_food_log', 'correct_food_log', 'undo_food_log']);

interface ConsumedSnapshot {
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  quantity_g: number | null;
}

interface NormalizedItem {
  foodId: string;
  quantity: number;
  unit: string;
  draftEntryId: string;
  catalogDigest: string;
  journalPayload: Record<string, unknown>;
  committable: boolean;
  warning: string | null;
  consumed: ConsumedSnapshot;
}

function requireScope(ctx: MemberContext, scope: MemberScope): void {
  if (!ctx.scopes.includes(scope)) throw notAuthorized();
}

async function requireGrant(ctx: MemberContext, deps: MemberApiDependencies): Promise<void> {
  let grant: { allowed: boolean; failed?: boolean };
  try {
    grant = await deps.lookupGrant(ctx.personId);
  } catch {
    throw notAuthorized();
  }
  if (!grant || grant.failed || !grant.allowed) throw notAuthorized();
}

async function takeRate(deps: MemberApiDependencies, ctx: MemberContext, bucket: RateBucket): Promise<void> {
  if (!deps.takeRate) return;
  const decision = await deps.takeRate(ctx.personId, bucket, deps.now().getTime());
  if (!decision.allowed) {
    throw new MemberApiError('rate_limited', 'Too many requests.', 429, decision.retryAfterSeconds);
  }
}

function finitePositive(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw invalid(`${label} must be a positive finite number.`);
  }
  return value;
}

function cleanUnit(value: unknown): string {
  if (typeof value !== 'string') throw invalid('unit is required.');
  const unit = value.trim();
  if (!unit || unit.length > 40 || /[\u0000-\u001f]/.test(unit)) throw invalid('unit is not supported.');
  return unit;
}

function cleanId(value: unknown, label: string): string {
  if (typeof value !== 'string') throw invalid(`${label} is required.`);
  const id = value.trim();
  if (!id || id.length > 80 || /[,\s()]/.test(id)) throw invalid(`${label} is not valid.`);
  return id;
}

function catalogDigest(food: MemberFood): string {
  return requestHash({
    id: food.id,
    calories: food.calories,
    proteinG: food.proteinG,
    carbsG: food.carbsG,
    fatG: food.fatG,
    fiberG: food.fiberG,
    servingSizeG: food.servingSizeG,
    updatedAt: food.updatedAt,
  });
}

function scaled(perServing: number | null, servingQty: number): number | null {
  if (typeof perServing !== 'number' || !Number.isFinite(perServing)) return null;
  return perServing * servingQty;
}

async function normalizeItem(
  deps: MemberApiDependencies,
  personId: string,
  raw: { food_id?: unknown; quantity?: unknown; unit?: unknown },
): Promise<NormalizedItem> {
  const foodId = cleanId(raw.food_id, 'food_id');
  const quantity = finitePositive(raw.quantity, 'quantity');
  const unit = cleanUnit(raw.unit);
  const food = await deps.getFood(foodId, personId);
  if (!food) throw notFound();
  const conversion = computeQuantities(unit, quantity, food.servingSizeG, food.measures, {
    refuseUnknownHousehold: true,
  });
  const unresolved = conversion.status !== 'exact';
  const macros: Record<string, number> = {};
  if (typeof food.proteinG === 'number') macros.protein = food.proteinG;
  if (typeof food.carbsG === 'number') macros.carbs = food.carbsG;
  if (typeof food.fatG === 'number') macros.fat = food.fatG;
  if (typeof food.fiberG === 'number') macros.fiber = food.fiberG;
  const journalPayload: Record<string, unknown> = {
    name: food.name,
    quantity,
    unit,
    foodObjectId: food.id,
    foodSourceKey: `food:${food.id}`,
    nutrition_basis: 'per_serving',
    ...(food.servingSizeG ? { servingSizeG: food.servingSizeG } : {}),
    ...(food.measures.length ? { measures: food.measures } : {}),
    ...(typeof food.calories === 'number' ? { calories: food.calories } : {}),
    ...(Object.keys(macros).length ? { macros } : {}),
  };
  return {
    foodId,
    quantity,
    unit,
    draftEntryId: randomUUID(),
    catalogDigest: catalogDigest(food),
    journalPayload,
    committable: !unresolved,
    warning: unresolved ? 'The measure cannot be converted to grams.' : null,
    consumed: {
      calories: unresolved ? null : scaled(food.calories, conversion.servingQty),
      protein_g: unresolved ? null : scaled(food.proteinG, conversion.servingQty),
      carbs_g: unresolved ? null : scaled(food.carbsG, conversion.servingQty),
      fat_g: unresolved ? null : scaled(food.fatG, conversion.servingQty),
      fiber_g: unresolved ? null : scaled(food.fiberG, conversion.servingQty),
      quantity_g: conversion.quantityG,
    },
  };
}

function itemName(item: NormalizedItem): string {
  const name = item.journalPayload.name;
  return typeof name === 'string' && name.trim() ? name : item.foodId;
}

function entryLink(id: string): { path: string } {
  return { path: APP_ROUTE_BUILDERS.logEntry(id) };
}

function consumedFromRow(row: MemberJournalRow): ConsumedSnapshot {
  const payload = row.payload;
  const grouped = payload.meal_group != null;
  const qty = grouped ? 1 : typeof payload.quantity === 'number' ? payload.quantity : 1;
  const macros = payload.macros as { protein?: number; carbs?: number; fat?: number; fiber?: number } | undefined;
  const total = (value: unknown): number | null => (typeof value === 'number' ? value * qty : null);
  return {
    calories: total(payload.calories),
    protein_g: total(macros?.protein),
    carbs_g: total(macros?.carbs),
    fat_g: total(macros?.fat),
    fiber_g: total(macros?.fiber),
    quantity_g: row.quantityG,
  };
}

function toJournalEntry(row: MemberJournalRow): JournalEntry {
  const timestamp = new Date(row.occurredAt);
  return {
    id: row.id,
    type: 'intake',
    timestamp,
    block: 'midday',
    payload: row.payload as JournalEntry['payload'],
    created_at: timestamp,
    updated_at: new Date(row.updatedAt),
    quantityG: row.quantityG,
  };
}

function presentEntry(row: MemberJournalRow) {
  const consumed = consumedFromRow(row);
  const day = row.payload.consumed_day as { date_local?: string; time_zone?: string } | undefined;
  return {
    id: row.id,
    occurred_at: row.occurredAt,
    version: row.updatedAt,
    quantity_g: row.quantityG,
    consumed,
    consumed_day: day?.date_local ?? null,
    time_zone: day?.time_zone ?? null,
    link: entryLink(row.id),
  };
}

function presentFood(food: MemberFood) {
  return {
    id: food.id,
    name: food.name,
    brand: food.brandName,
    serving_grams: food.servingSizeG,
    serving_unit: food.servingUnit,
    measures: food.measures.map((measure) => ({
      unit: measure.unit,
      grams: measure.grams,
      ...(measure.label ? { label: measure.label } : {}),
    })),
    nutrients_per_serving: {
      calories: food.calories,
      protein_g: food.proteinG,
      carbs_g: food.carbsG,
      fat_g: food.fatG,
      fiber_g: food.fiberG,
    },
    source: food.sourceProvider,
    source_type: food.sourceType,
    confidence: food.confidence,
    verified: food.verified,
  };
}

async function ownedIntake(
  deps: MemberApiDependencies,
  ctx: MemberContext,
  entryId: string,
): Promise<MemberJournalRow> {
  const row = await deps.getEntry(ctx.personId, entryId);
  if (!row || row.type !== 'intake') throw notFound();
  if (row.payload.meal_group != null) {
    throw invalid('Grouped meal entries cannot be changed in this API.');
  }
  return row;
}

export function createMemberApi(deps: MemberApiDependencies) {
  return {
    async searchFoods(ctx: MemberContext, query: unknown, limit: unknown) {
      requireScope(ctx, 'food.read');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'read');
      if (typeof query !== 'string' || !query.trim()) throw invalid('q is required.');
      const q = query.trim();
      if (q.length > 80) throw invalid('q is too long.');
      const cap = limit == null ? SEARCH_CAP : finitePositive(limit, 'limit');
      const bounded = Math.min(SEARCH_CAP, Math.floor(cap));
      if (q.length < 2) return { results: [] };
      const foods = await deps.searchFoods(q, ctx.personId, bounded);
      return { results: foods.slice(0, bounded).map(presentFood) };
    },

    async getFoodLog(ctx: MemberContext, date: unknown) {
      requireScope(ctx, 'journal.read');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'read');
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw invalid('date must be YYYY-MM-DD.');
      }
      const rows = (await deps.listIntakeDay(ctx.personId, date)).filter((row) => {
        if (row.type !== 'intake') return false;
        const day = row.payload.consumed_day as { date_local?: string } | undefined;
        return day?.date_local === date;
      });
      const entries = rows.map(presentEntry);
      const known = entries.filter((entry) => entry.consumed.calories != null && entry.consumed.protein_g != null);
      const incomplete = known.length !== entries.length;
      const totals = calculateDailyTotals(rows.map(toJournalEntry));
      return {
        date,
        entries,
        totals: {
          calories: incomplete ? null : totals.caloriesConsumed,
          protein_g: incomplete ? null : totals.macrosConsumed.protein,
          incomplete,
        },
      };
    },

    async previewFoodLog(
      ctx: MemberContext,
      input: { items?: unknown; occurred_at?: unknown; time_zone?: unknown },
    ) {
      requireScope(ctx, 'journal.write');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      return savePreview(deps, ctx, 'commit_food_log', input, null);
    },

    async correctFoodLogEntry(
      ctx: MemberContext,
      input: {
        entry_id?: unknown;
        expected_version?: unknown;
        food_id?: unknown;
        quantity?: unknown;
        unit?: unknown;
        occurred_at?: unknown;
        time_zone?: unknown;
      },
    ) {
      requireScope(ctx, 'journal.write');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      const entryId = cleanId(input.entry_id, 'entry_id');
      const expected = requireVersion(input.expected_version);
      const current = await ownedIntake(deps, ctx, entryId);
      if (current.updatedAt !== expected) {
        throw new MemberApiError('stale', 'The entry changed.', 409);
      }
      if (typeof input.occurred_at !== 'string' || typeof input.time_zone !== 'string') {
        throw invalid('occurred_at and time_zone are required.');
      }
      return savePreview(
        deps,
        ctx,
        'correct_food_log',
        {
          items: [{ food_id: input.food_id, quantity: input.quantity, unit: input.unit }],
          occurred_at: input.occurred_at,
          time_zone: input.time_zone,
        },
        { entryId, expectedVersion: expected },
      );
    },

    async undoFoodLogEntry(
      ctx: MemberContext,
      input: { entry_id?: unknown; expected_version?: unknown },
    ) {
      requireScope(ctx, 'journal.write');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      const entryId = cleanId(input.entry_id, 'entry_id');
      const expected = requireVersion(input.expected_version);
      const current = await ownedIntake(deps, ctx, entryId);
      if (current.updatedAt !== expected) {
        throw new MemberApiError('stale', 'The entry changed.', 409);
      }
      const now = deps.now();
      const preview = await persistPreview(deps, ctx, {
        action: 'undo_food_log',
        occurredAt: current.occurredAt,
        timeZone: 'UTC',
        dateLocal: current.occurredAt.slice(0, 10),
        items: [],
        entryId,
        expectedVersion: expected,
        committable: true,
      }, now);
      return publicPreview(preview, now);
    },

    async reviewPreview(ctx: MemberContext, previewId: unknown) {
      await requireGrant(ctx, deps);
      const id = cleanId(previewId, 'preview_id');
      const preview = await deps.store.getPreview(id);
      if (!preview || preview.personId !== ctx.personId || preview.connectionId !== ctx.connectionId) {
        throw notFound();
      }
      requireActionScopes(ctx, preview.action);
      return publicPreview(preview, deps.now());
    },

    async confirmPreview(ctx: MemberContext, previewId: unknown) {
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      const id = cleanId(previewId, 'preview_id');
      const existing = await deps.store.getPreview(id);
      if (!existing || existing.personId !== ctx.personId || existing.connectionId !== ctx.connectionId) {
        throw notFound();
      }
      requireActionScopes(ctx, existing.action);
      const nowIso = deps.now().toISOString();
      const preview = await deps.store.confirmPreview(id, ctx.personId, ctx.connectionId, nowIso);
      if (!preview) throw notFound();
      if (preview.expiresAt <= nowIso && preview.status !== 'confirmed' && preview.status !== 'consumed') {
        throw new MemberApiError('expired', 'Preview expired.', 409);
      }
      if (preview.status === 'pending') {
        throw new MemberApiError('expired', 'Preview expired.', 409);
      }
      return { preview_id: preview.id, status: preview.status };
    },

    async reviewSignedInPreview(ctx: MemberContext, previewId: unknown) {
      await requireGrant(ctx, deps);
      const id = cleanId(previewId, 'preview_id');
      const preview = await deps.store.getPreview(id);
      if (!preview || preview.personId !== ctx.personId) throw notFound();
      requireActionScopes(ctx, preview.action);
      return publicPreview(preview, deps.now());
    },

    async confirmSignedInPreview(ctx: MemberContext, previewId: unknown) {
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      const id = cleanId(previewId, 'preview_id');
      const existing = await deps.store.getPreview(id);
      if (!existing || existing.personId !== ctx.personId) throw notFound();
      requireActionScopes(ctx, existing.action);
      const nowIso = deps.now().toISOString();
      const preview = await deps.store.confirmPreview(id, ctx.personId, existing.connectionId, nowIso);
      if (!preview) throw notFound();
      if (preview.expiresAt <= nowIso && preview.status !== 'confirmed' && preview.status !== 'consumed') {
        throw new MemberApiError('expired', 'Preview expired.', 409);
      }
      if (preview.status === 'pending') {
        throw new MemberApiError('expired', 'Preview expired.', 409);
      }
      return { preview_id: preview.id, status: preview.status, connection_id: preview.connectionId };
    },

    async commitFoodLog(ctx: MemberContext, input: { preview_id?: unknown; idempotency_key?: unknown }) {
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      const previewId = cleanId(input.preview_id, 'preview_id');
      const idempotencyKey = cleanIdempotencyKey(input.idempotency_key);
      const preview = await deps.store.getPreview(previewId);
      if (!preview || preview.personId !== ctx.personId || preview.connectionId !== ctx.connectionId) {
        throw notFound();
      }
      requireActionScopes(ctx, preview.action);
      const claimInput: ClaimCommitInput = {
        personId: ctx.personId,
        connectionId: ctx.connectionId,
        operation: preview.action,
        idempotencyKey,
        requestHash: requestHash({ previewId: preview.id, digest: preview.payloadDigest, action: preview.action }),
        previewId: preview.id,
        nowIso: deps.now().toISOString(),
        leaseMs: COMMIT_LEASE_MS,
      };
      for (let attempt = 0; attempt < 25; attempt += 1) {
        await requireGrant(ctx, deps);
        claimInput.nowIso = deps.now().toISOString();
        const claim = await deps.store.claimCommit(claimInput);
        if (claim.kind === 'completed') return claim.receipt;
        if (claim.kind === 'in_progress') {
          await new Promise((resolve) => setTimeout(resolve, 25));
          continue;
        }
        if (claim.kind === 'conflict') throw new MemberApiError('conflict', claim.message, 409);
        if (claim.kind === 'unconfirmed') throw new MemberApiError('unconfirmed', 'Preview is not confirmed.', 409);
        if (claim.kind === 'expired') throw new MemberApiError('expired', 'Preview expired.', 409);
        if (claim.kind === 'not_found') throw notFound();
        try {
          const current = await deps.store.getPreview(preview.id);
          if (!current) throw notFound();
          const receipt = finalizeCommitReceipt(
            await executePreview(deps, ctx, current),
            claim.kind === 'recover',
          );
          const recorded = await deps.store.completeCommit(claimInput, claim.claimToken, receipt);
          if (!recorded) throw new MemberApiError('unavailable', 'Commit could not be recorded.', 500);
          return receipt;
        } catch (error) {
          if (error instanceof MemberApiError && (error.code === 'stale' || error.code === 'invalid' || error.code === 'not_found' || error.code === 'conflict')) {
            await deps.store.abortCommit(claimInput, claim.claimToken);
          }
          throw error;
        }
      }
      throw new MemberApiError('unavailable', 'Commit is still in progress.', 503);
    },

    async previewPersonalFood(ctx: MemberContext, input: unknown) {
      requireScope(ctx, 'food.write');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      const plan = await planPersonalFood(deps, ctx.personId, input);
      return stageLibrary(deps, ctx, 'create_personal_food', plan);
    },

    async previewSavedMeal(ctx: MemberContext, input: unknown) {
      requireScope(ctx, 'journal.write');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      const plan = await planSavedMeal(deps, ctx.personId, input);
      return stageLibrary(deps, ctx, 'save_saved_meal', plan);
    },

    async getSavedMeal(ctx: MemberContext, mealId: unknown) {
      requireScope(ctx, 'journal.read');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'read');
      if (!deps.getMealDocument) throw new MemberApiError('unavailable', 'Saved meals are not available.', 500);
      const meal = await deps.getMealDocument(ctx.personId, cleanId(mealId, 'meal_id'));
      if (!meal) throw notFound();
      return {
        meal_id: meal.id,
        title: meal.title,
        servings: meal.servings,
        link: `/app/food/meals?document=${encodeURIComponent(meal.id)}`,
      };
    },

    async previewSavedMealLog(ctx: MemberContext, input: unknown) {
      requireScope(ctx, 'journal.write');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      const plan = await planSavedMealLog(deps, ctx.personId, input);
      return stageLibrary(deps, ctx, 'log_saved_meal', plan);
    },

    async previewCorrectSavedMeal(ctx: MemberContext, input: unknown) {
      requireScope(ctx, 'journal.write');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      const plan = await planSavedMealCorrection(deps, ctx.personId, input);
      return stageLibrary(deps, ctx, 'correct_saved_meal_log', plan);
    },

    async getPlanDay(ctx: MemberContext, planId: unknown, date: unknown) {
      requireScope(ctx, 'plan.read');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'read');
      return readMemberPlanDay(deps, ctx.personId, planId, date);
    },

    async getPlanWeek(ctx: MemberContext, planId: unknown, startDate: unknown) {
      requireScope(ctx, 'plan.read');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'read');
      return readMemberPlanWeek(deps, ctx.personId, planId, startDate);
    },

    async previewAttachSavedMeal(ctx: MemberContext, input: unknown) {
      requireScope(ctx, 'plan.write');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      return stageLibrary(deps, ctx, 'attach_saved_meal', await planAttachSavedMeal(deps, ctx.personId, input));
    },

    async previewRemoveSavedMeal(ctx: MemberContext, input: unknown) {
      requireScope(ctx, 'plan.write');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      return stageLibrary(deps, ctx, 'remove_saved_meal', await planRemoveSavedMeal(deps, ctx.personId, input));
    },

    async listPantry(ctx: MemberContext) {
      requireScope(ctx, 'pantry.read');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'read');
      return readPantry(deps, ctx.personId);
    },

    async previewSetPantry(ctx: MemberContext, input: unknown) {
      requireScope(ctx, 'pantry.write');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      return stageLibrary(deps, ctx, 'set_pantry_item', await planSetPantry(deps, ctx.personId, input));
    },

    async previewRemovePantry(ctx: MemberContext, input: unknown) {
      requireScope(ctx, 'pantry.write');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      return stageLibrary(deps, ctx, 'remove_pantry_item', await planRemovePantry(deps, ctx.personId, input));
    },

    async getGroceryRequirements(ctx: MemberContext, planId: unknown, dateStart: unknown, dateEnd: unknown) {
      requireScope(ctx, 'grocery.read');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'read');
      return readGroceryRequirements(deps, ctx.personId, planId, dateStart, dateEnd);
    },

    async previewReconcileGroceries(ctx: MemberContext, input: unknown) {
      requireScope(ctx, 'grocery.write');
      await requireGrant(ctx, deps);
      await takeRate(deps, ctx, 'write');
      return stageLibrary(deps, ctx, 'reconcile_grocery_list', await planReconcileGroceries(deps, ctx.personId, input));
    },

    async previewAcquireGrocery(ctx: MemberContext, input: unknown) {
      requireScope(ctx, 'grocery.write');
      await requireGrant(ctx, deps);
      if (!ctx.scopes.includes('pantry.write')) throw notAuthorized();
      await takeRate(deps, ctx, 'write');
      return stageLibrary(deps, ctx, 'acquire_grocery_pantry', await planAcquireGrocery(deps, ctx.personId, input));
    },
  };
}

function requireVersion(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw invalid('expected_version is required.');
  return value;
}

function cleanIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string') throw invalid('idempotency_key is required.');
  const key = value.trim();
  if (key.length < 8 || key.length > 200 || /[\u0000-\u001f]/.test(key)) {
    throw invalid('idempotency_key is not valid.');
  }
  return key;
}

async function savePreview(
  deps: MemberApiDependencies,
  ctx: MemberContext,
  action: StoredPreview['action'],
  input: { items?: unknown; occurred_at?: unknown; time_zone?: unknown },
  target: { entryId: string; expectedVersion: string } | null,
) {
  if (!Array.isArray(input.items) || input.items.length === 0) throw invalid('At least one item is required.');
  if (input.items.length > ITEM_CAP) throw invalid(`A preview can contain at most ${ITEM_CAP} items.`);
  if (typeof input.occurred_at !== 'string' || typeof input.time_zone !== 'string') {
    throw invalid('occurred_at and time_zone are required.');
  }
  let occurrence;
  try {
    occurrence = resolveOccurredInstant(input.occurred_at, input.time_zone);
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : 'occurred_at is not valid.');
  }
  const items: NormalizedItem[] = [];
  for (const raw of input.items) {
    if (!raw || typeof raw !== 'object') throw invalid('Each item must be an object.');
    items.push(await normalizeItem(deps, ctx.personId, raw as { food_id?: unknown; quantity?: unknown; unit?: unknown }));
  }
  const now = deps.now();
  const preview = await persistPreview(deps, ctx, {
    action,
    occurredAt: occurrence.instant.toISOString(),
    timeZone: occurrence.timeZone,
    dateLocal: occurrence.dateLocal,
    items,
    entryId: target?.entryId ?? null,
    expectedVersion: target?.expectedVersion ?? null,
    committable: items.every((item) => item.committable),
  }, now);
  return publicPreview(preview, now);
}

async function persistPreview(
  deps: MemberApiDependencies,
  ctx: MemberContext,
  body: {
    action: StoredPreview['action'];
    occurredAt: string;
    timeZone: string;
    dateLocal: string;
    items: NormalizedItem[];
    entryId: string | null;
    expectedVersion: string | null;
    committable: boolean;
  },
  now: Date,
): Promise<StoredPreview> {
  const payload = {
    occurredAt: body.occurredAt,
    timeZone: body.timeZone,
    dateLocal: body.dateLocal,
    items: body.items,
    entryId: body.entryId,
    expectedVersion: body.expectedVersion,
    committable: body.committable,
  };
  const preview: StoredPreview = {
    id: randomUUID(),
    personId: ctx.personId,
    connectionId: ctx.connectionId,
    action: body.action,
    payloadDigest: requestHash(payload),
    payload,
    status: 'pending',
    expiresAt: new Date(now.getTime() + previewLifetimeMs(body.action)).toISOString(),
    confirmedAt: null,
  };
  await deps.store.savePreview(preview);
  return preview;
}

function previewLifetimeMs(action: StoredPreview['action']): number {
  return JOURNAL_PREVIEW_ACTIONS.has(action) ? JOURNAL_PREVIEW_MS : PREVIEW_MS;
}

function confirmationFields(previewId: string) {
  const path = `/app/log/confirm/${previewId}`;
  const url = confirmationUrlFor(previewId);
  return {
    method: 'first_party_page' as const,
    path,
    ...(url ? { url } : {}),
    preview_id: previewId,
  };
}

function publicPreview(preview: StoredPreview, now: Date) {
  const payload = preview.payload as {
    kind?: string;
    summary?: string;
    warning?: string | null;
    dateLocal?: string;
    items?: NormalizedItem[];
    committable: boolean;
    entryId?: string | null;
  };
  if (payload.kind === 'library' || payload.kind === 'household') {
    return {
      preview_id: preview.id,
      action: preview.action,
      status: preview.status,
      expires_at: preview.expiresAt,
      date_local: null,
      committable: payload.committable,
      entry_id: null,
      items: [],
      summary: payload.summary ?? '',
      warning: payload.warning ?? null,
      target: payload.summary ?? 'Saved item',
      occurred_at: null,
      time_zone: null,
      confirmation: confirmationFields(preview.id),
      server_now: now.toISOString(),
    };
  }
  return {
    preview_id: preview.id,
    action: preview.action,
    status: preview.status,
    expires_at: preview.expiresAt,
    date_local: payload.dateLocal,
    occurred_at: (preview.payload as { occurredAt?: string }).occurredAt ?? null,
    time_zone: (preview.payload as { timeZone?: string }).timeZone ?? null,
    target: preview.action === 'undo_food_log' ? 'Remove this food log entry' : 'Food log',
    committable: payload.committable,
    entry_id: payload.entryId ?? null,
    items: (payload.items ?? []).map((item) => ({
      food_id: item.foodId,
      name: itemName(item),
      quantity: item.quantity,
      unit: item.unit,
      consumed: item.consumed,
      warning: item.warning,
    })),
    summary: null,
    warning: null,
    confirmation: confirmationFields(preview.id),
    server_now: now.toISOString(),
  };
}

async function stageLibrary(
  deps: MemberApiDependencies,
  ctx: MemberContext,
  action: StoredPreview['action'],
  plan: LibraryPreviewBody,
) {
  const now = deps.now();
  const preview: StoredPreview = {
    id: randomUUID(),
    personId: ctx.personId,
    connectionId: ctx.connectionId,
    action,
    payloadDigest: requestHash(plan),
    payload: plan as unknown as Record<string, unknown>,
    status: 'pending',
    expiresAt: new Date(now.getTime() + PREVIEW_MS).toISOString(),
    confirmedAt: null,
  };
  await deps.store.savePreview(preview);
  return publicPreview(preview, now);
}

export function finalizeCommitReceipt(
  receipt: Record<string, unknown>,
  replaying: boolean,
): Record<string, unknown> {
  const committed = receipt.committed_quantity_added;
  const next = { ...receipt };
  delete next.committed_quantity_added;
  if (
    replaying
    && next.status === 'already_acquired'
    && typeof committed === 'number'
    && Number.isFinite(committed)
    && committed > 0
  ) {
    next.status = 'acquired';
    next.already_transferred = false;
    next.quantity_added = committed;
  }
  return next;
}

async function executePreview(
  deps: MemberApiDependencies,
  ctx: MemberContext,
  preview: StoredPreview,
): Promise<Record<string, unknown>> {
  const payload = preview.payload as {
    kind?: string;
    occurredAt: string;
    timeZone: string;
    items: NormalizedItem[];
    entryId: string | null;
    expectedVersion: string | null;
    committable: boolean;
  };
  if (payload.kind === 'library') {
    return executeLibraryPreview(
      deps,
      ctx,
      preview.action,
      preview.id,
      preview.payload as unknown as LibraryPreviewBody,
    );
  }
  if (payload.kind === 'household') {
    return executeHouseholdPreview(
      deps,
      ctx.personId,
      preview.action,
      preview.payload as unknown as LibraryPreviewBody,
    );
  }
  if (!payload.committable) throw invalid('Preview has an unresolved measure.');
  if (preview.action === 'undo_food_log') {
    const entryId = payload.entryId;
    if (!entryId || !payload.expectedVersion) throw invalid('Undo preview is incomplete.');
    const current = await deps.getEntry(ctx.personId, entryId);
    if (!current) {
      return { status: 'removed', entry_id: entryId, link: null };
    }
    if (current.type !== 'intake') throw notFound();
    if (current.payload.meal_group != null) {
      throw invalid('Grouped meal entries cannot be changed in this API.');
    }
    if (current.updatedAt !== payload.expectedVersion) {
      throw new MemberApiError('stale', 'The entry changed.', 409);
    }
    const removed = await deps.deleteEntry(ctx.personId, entryId, payload.expectedVersion);
    const after = await deps.getEntry(ctx.personId, entryId);
    if (after) {
      if (after.updatedAt !== payload.expectedVersion) {
        throw new MemberApiError('stale', 'The entry changed.', 409);
      }
      if (!removed) throw new MemberApiError('unavailable', 'Undo did not remove the entry.', 500);
    }
    return { status: 'removed', entry_id: entryId, link: null };
  }

  for (const item of payload.items) {
    const food = await deps.getFood(item.foodId, ctx.personId);
    if (!food || catalogDigest(food) !== item.catalogDigest) {
      throw new MemberApiError('stale', 'The food changed since the preview.', 409);
    }
  }

  if (preview.action === 'correct_food_log') {
    const entryId = payload.entryId;
    const item = payload.items[0];
    if (!entryId || !payload.expectedVersion || !item) throw invalid('Correction preview is incomplete.');
    const current = await deps.getEntry(ctx.personId, entryId);
    if (!current || current.type !== 'intake') throw notFound();
    if (current.payload.meal_group != null) {
      throw invalid('Grouped meal entries cannot be changed in this API.');
    }
    const alreadyApplied = current.updatedAt !== payload.expectedVersion
      && nutritionMatches(item, current);
    if (current.updatedAt !== payload.expectedVersion && !alreadyApplied) {
      throw new MemberApiError('stale', 'The entry changed.', 409);
    }
    const updated = alreadyApplied
      ? current
      : await deps.updateEntry(ctx.personId, entryId, {
        occurredAt: new Date(payload.occurredAt),
        payload: item.journalPayload,
        quantityG: item.unit === 'g' ? item.quantity : undefined,
        requestTimeZone: payload.timeZone,
        expectedUpdatedAt: payload.expectedVersion,
      });
    if (!updated) throw new MemberApiError('stale', 'The entry changed.', 409);
    assertPersistedNutrition(item, updated);
    return { status: 'corrected', entry: presentEntry(updated) };
  }

  const committed = await deps.commitDraft(ctx.personId, {
    sessionId: preview.id,
    occurredAt: payload.occurredAt,
    requestTimeZone: payload.timeZone,
    entries: payload.items.map((item) => ({
      draftEntryId: item.draftEntryId,
      payload: item.journalPayload,
    })),
  });
  const entries = committed.entries.filter((row) => row.type === 'intake');
  const matched: MemberJournalRow[] = [];
  for (const item of payload.items) {
    const journalId = logDraftJournalId(preview.id, item.draftEntryId);
    const row = entries.find((candidate) => candidate.id === journalId);
    if (!row || row.payload.log_draft_entry_id !== item.draftEntryId || row.payload.foodObjectId !== item.foodId) {
      throw new MemberApiError('unavailable', 'Persisted nutrition did not match the preview.', 500);
    }
    assertPersistedNutrition(item, row);
    matched.push(row);
  }
  return {
    status: committed.alreadyCommitted ? 'already_committed' : 'committed',
    already_committed: committed.alreadyCommitted,
    entries: matched.map(presentEntry),
  };
}

export function persistedFoodMatches(
  expected: { foodId: string; consumed: ConsumedSnapshot },
  row: MemberJournalRow,
): boolean {
  const consumed = consumedFromRow(row);
  return row.payload.foodObjectId === expected.foodId
    && consumed.calories === expected.consumed.calories
    && consumed.protein_g === expected.consumed.protein_g
    && consumed.carbs_g === expected.consumed.carbs_g
    && consumed.fat_g === expected.consumed.fat_g
    && consumed.fiber_g === expected.consumed.fiber_g
    && consumed.quantity_g === expected.consumed.quantity_g;
}

function nutritionMatches(item: NormalizedItem, row: MemberJournalRow): boolean {
  return persistedFoodMatches(item, row);
}

function assertPersistedNutrition(item: NormalizedItem, row: MemberJournalRow): void {
  if (!nutritionMatches(item, row)) {
    throw new MemberApiError('unavailable', 'Persisted nutrition did not match the preview.', 500);
  }
}
