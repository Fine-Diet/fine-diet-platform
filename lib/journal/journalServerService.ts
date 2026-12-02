/**
 * Journal V1 Server-Side Data Service
 * 
 * Supabase persistence for journal entries and meal templates.
 * This module must only be imported in server contexts (API routes).
 * 
 * Timezone/Day Boundary Approach:
 * - `occurred_at` is stored as timestamptz in Supabase
 * - Client sends date as YYYY-MM-DD (local date) for day-scoped queries
 * - We query using >= startOfDay and < nextDay in the user's implied timezone
 * - For simplicity in Phase 2, we treat dates as UTC days (00:00 to 23:59 UTC)
 * - Future: could accept timezone param for true local-day queries
 * 
 * NDS Integration:
 * - On create/update/delete, meal derived data (protein_score_10, is_main_meal) is computed
 * - Database trigger on journal_entries auto-enqueues NDS recompute
 * - Derived data stored in journal_entries columns for display
 */

import { supabaseAdmin } from '../supabaseServerClient';
import { updatedAtMillisecondWindow } from './updatedAtLock';
import type { ConsumedDayMetadata, MealScheduleContext, TimeBlock } from './types';
import { toDateKey } from './types';
import {
  attributeConsumedDay,
  belongsToConsumedDay,
  buildConsumedDayMetadata,
  consumedDayScanWindow,
  deriveBlockForAttribution,
} from '../nds/dayIdentity';
import { resolveSubjectConsumedTimeZone } from './consumedTimeZoneService';
import { validatePayload } from './payloadValidators';
import { payloadForMealDerived } from './groupedNutritionSemantics';
import { computeMealDerivedFromPayload } from '../nds/mealDerived';
import { computeQuantities, type Measure, type QuantityConversionStatus } from '../units/convert';
import {
  attachConsumedNutritionEvidence,
  readRetainedEvidence,
  sameUnkeyedFoodRecord,
  type ConsumedNutritionEvidence,
} from '../nds/consumedEvidence';
import type { LoggedMealGroup } from '../meals/types';
import {
  UNCONFIRMED_FALLBACK_CALORIE_GOAL,
  UNCONFIRMED_FALLBACK_MACRO_GOALS,
  validateMergedGoalState,
} from '@/lib/nutrition/targets/macroEnergy';

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

// ============================================================================
// Types
// ============================================================================

export interface JournalEntryPayload {
  name?: string;
  quantity?: number;
  unit?: string;
  /** Calories for this entry (for NDS calculation) */
  calories?: number;
  macros?: {
    protein?: number;
    carbs?: number;
    fat?: number;
    fiber?: number;
    fiber_g?: number;
    added_sugar_g?: number;
    added_sugar_provenance?: 'authored' | 'unknown' | 'untrusted_catalog_total_sugar';
  };
  /** Linked food object ID (for NDS PSQ calculation) */
  food_object_id?: string;
  /** Client/write-path food object id (camelCase; same referent as food_object_id). */
  foodObjectId?: string;
  /**
   * Server-authored household conversion outcome. Required on the write-time
   * payload so an unresolved cup cannot later be treated as a serving multiplier.
   */
  quantity_conversion?: QuantityConversionStatus;
  added_sugar_provenance?: 'authored' | 'unknown' | 'untrusted_catalog_total_sugar';
  consumed_nutrition_evidence?: ConsumedNutritionEvidence;
  /** Serving size in grams */
  servingSizeG?: number;
  /** USDA household portion measures (copied from food object at log time) */
  measures?: Array<{ unit: string; grams: number; label?: string }>;
  /**
   * Packet 39 — plan provenance. Set when this entry was created from a
   * planned meal via the execute endpoint. Allows tracing back to the source
   * plan without a separate join table.
   */
  source_planned_meal_id?: string;
  logged_as_planned?: boolean;
  meal_schedule_context?: MealScheduleContext;
  /** Idempotent Log Draft commit provenance. */
  log_draft_session_id?: string;
  log_draft_entry_id?: string;
  /**
   * Packet 5 — grouped meal logging. Present when this intake entry was logged
   * from a MealDocument. Carries the canonical grouped meal snapshot
   * (components, steps, source pointers, consumed servings) so the meal is one
   * first-level entry that still knows its parts. Absent ⇒ legacy flat food
   * entry. The top-level `name`/`calories`/`macros`/`quantity`/`unit` mirror
   * the logged amount so day totals/NDS keep reading them unchanged.
   */
  meal_group?: LoggedMealGroup;
  /**
   * NDS Integrity v1 — server-authored consumed-day membership. Never accepted
   * from a client; see stripClientAuthoredConsumedDay below.
   */
  consumed_day?: ConsumedDayMetadata;
}

export interface JournalEntryRow {
  id: string;
  person_id: string;
  entry_type: string;
  occurred_at: string; // ISO timestamp
  payload: JournalEntryPayload;
  created_at: string;
  updated_at: string;
  // Canonical grams (computed on create/update from payload.quantity + servingSizeG)
  quantity_g?: number | null;
  // NDS derived fields (computed on mutation)
  protein_score_10?: number | null;
  is_main_meal?: boolean | null;
  meal_derived_data?: Record<string, unknown> | null;
}

export interface JournalEntry {
  id: string;
  type: string;
  timestamp: Date;
  block: TimeBlock;
  payload: JournalEntryPayload;
  created_at: Date;
  updated_at: Date;
  /** Canonical grams for this entry (null when conversion unavailable) */
  quantityG?: number | null;
  // NDS derived fields (computed on mutation)
  proteinScore10?: number | null;
  isMainMeal?: boolean | null;
}

export interface MealTemplateRow {
  id: string;
  person_id: string;
  name: string;
  items: MealTemplateItem[];
  nutrition_density: number | null;
  created_at: string;
  updated_at: string;
}

export interface MealTemplateItem {
  id: string;
  name?: string;
  quantity?: number;
  unit?: string;
}

export interface MealTemplate {
  id: string;
  name: string;
  items: MealTemplateItem[];
  nutritionDensity?: number;
  created_at: Date;
  updated_at: Date;
}

// ============================================================================
// Helpers
// ============================================================================

export function rowToEntry(row: JournalEntryRow): JournalEntry {
  const timestamp = new Date(row.occurred_at);
  const attribution = attributeConsumedDay({
    occurred_at: row.occurred_at,
    payload: (row.payload ?? {}) as Record<string, unknown>,
  });
  return {
    id: row.id,
    type: row.entry_type,
    timestamp,
    block: deriveBlockForAttribution(attribution),
    payload: row.payload || {},
    created_at: new Date(row.created_at),
    updated_at: new Date(row.updated_at),
    quantityG: row.quantity_g ?? null,
    // NDS derived fields
    proteinScore10: row.protein_score_10 ?? null,
    isMainMeal: row.is_main_meal ?? null,
  };
}

function rowToTemplate(row: MealTemplateRow): MealTemplate {
  return {
    id: row.id,
    name: row.name,
    items: row.items || [],
    nutritionDensity: row.nutrition_density ?? undefined,
    created_at: new Date(row.created_at),
    updated_at: new Date(row.updated_at),
  };
}

/**
 * Get start and end of day for a given date string (YYYY-MM-DD)
 * 
 * Since entries are stored in UTC but users expect to see them by their local date,
 * we widen the query window to cover all possible timezones (UTC-12 to UTC+14).
 * The client then filters by local date/block.
 * 
 * For a given date D, we query from D-1 at 10:00Z to D+1 at 14:00Z.
 * This covers: UTC+14 (D starts at D-1T10:00Z) to UTC-12 (D ends at D+1T12:00Z).
 */
function getDayBoundaries(dateKey: string): { start: string; end: string } {
  return consumedDayScanWindow(dateKey);
}

// ============================================================================
// Quantity-grams resolution
// ============================================================================

/** Resolved serving info from payload + linked food object. */
interface ResolvedServingInfo {
  servingSizeG: number | null;
  measures: Measure[] | null;
}

/**
 * Resolve servingSizeG and measures from the payload or the linked food object.
 */
async function resolveServingInfo(payload: JournalEntryPayload): Promise<ResolvedServingInfo> {
  let servingSizeG: number | null = null;
  let measures: Measure[] | null = null;

  // 1. Prefer values already in the payload (copied at log time)
  if (typeof payload.servingSizeG === 'number' && payload.servingSizeG > 0) {
    servingSizeG = payload.servingSizeG;
  }
  if (Array.isArray(payload.measures) && payload.measures.length > 0) {
    measures = payload.measures as Measure[];
  }

  // 2. Fall back to the linked food object for missing values
  if (servingSizeG === null || measures === null) {
    const foodObjectId = (payload as Record<string, unknown>).foodObjectId as string | undefined;
    if (foodObjectId) {
      const { data } = await supabaseAdmin
        .from('food_objects')
        .select('serving_size_g, measures')
        .eq('id', foodObjectId)
        .maybeSingle();
      if (data) {
        if (servingSizeG === null && data.serving_size_g && data.serving_size_g > 0) {
          servingSizeG = data.serving_size_g;
        }
        if (measures === null && Array.isArray(data.measures) && data.measures.length > 0) {
          measures = data.measures as Measure[];
        }
      }
    }
  }

  return { servingSizeG, measures };
}

/**
 * Compute quantity_g and adjust the serving multiplier in the payload.
 * Returns the final payload and the quantity_g value.
 *
 * Supports serving, gram, and USDA measure unit modes.
 */
async function computeEntryQuantityG(
  payload: JournalEntryPayload,
  /** If client explicitly sent quantity_g (gram-mode input) */
  clientQuantityG?: number,
): Promise<{ payload: JournalEntryPayload; quantityG: number | null }> {
  const { servingSizeG, measures } = await resolveServingInfo(payload);

  // If client sent an explicit gram value (unit='g' mode), use it
  if (typeof clientQuantityG === 'number' && clientQuantityG > 0) {
    const conv = computeQuantities('g', clientQuantityG, servingSizeG, measures, {
      refuseUnknownHousehold: true,
    });
    return {
      payload: {
        ...payload,
        quantity: conv.servingQty,
        unit: 'g',
        quantity_conversion: conv.status,
      },
      quantityG: conv.quantityG,
    };
  }

  // Normal path: compute from payload.quantity + unit (may be serving, g, or measure unit)
  const conv = computeQuantities(payload.unit, payload.quantity, servingSizeG, measures, {
    refuseUnknownHousehold: true,
  });
  const nextPayload =
    conv.status === 'household_measure_unavailable'
      ? {
          ...payload,
          quantity_conversion: conv.status,
        }
      : {
          ...payload,
          quantity: conv.servingQty,
          unit: conv.unit,
          quantity_conversion: conv.status,
        };
  return {
    payload: nextPayload,
    quantityG: conv.quantityG,
  };
}

// ============================================================================
// Consumed-day provenance (NDS Integrity v1)
// ============================================================================

/**
 * Remove any `consumed_day` a caller supplied. Day membership decides which day
 * a food is scored against, so it is authored on the server or not at all. A
 * client that sends one gets it dropped rather than rejected: the field is
 * server-owned, so its presence in a request is not a client error.
 */
function stripClientAuthoredConsumedDay<T extends Record<string, unknown>>(payload: T): T {
  if (!('consumed_day' in payload)) return payload;
  const { consumed_day: _discarded, ...rest } = payload;
  return rest as unknown as T;
}

/**
 * Attach server-authored day membership when the subject's timezone is known.
 *
 * When it is not known, the field is deliberately LEFT ABSENT rather than
 * guessed from the server process timezone. An absent field routes reads to the
 * deterministic UTC compatibility bucket, which is exactly what
 * `listEntriesByDay` already selects on, so Log and NDS continue to agree.
 * Guessing here would be worse than absence: it would stamp a confident but
 * wrong local day onto a permanent record.
 */
async function withConsumedDayMetadata(args: {
  payload: Record<string, unknown>;
  personId: string;
  occurredAt: Date;
  requestTimeZone?: string | null;
  requestIsSubjectThemselves: boolean;
}): Promise<Record<string, unknown>> {
  const base = stripClientAuthoredConsumedDay(args.payload);

  // Resolving the zone HERE, rather than in each route, is what makes provenance
  // cover every writer: single creates, the batch draft commit, planned-meal
  // execution, and grouped/composer meal logging all funnel through this
  // function, and all of them get the same precedence rule.
  const { timeZone } = await resolveSubjectConsumedTimeZone({
    personId: args.personId,
    requestTimeZone: args.requestTimeZone,
    requestIsSubjectThemselves: args.requestIsSubjectThemselves,
  });
  if (!timeZone) return base;

  const metadata = buildConsumedDayMetadata(args.occurredAt, timeZone);
  if (!metadata) return base;

  return { ...base, consumed_day: metadata };
}

// ============================================================================
// Person Resolution
// ============================================================================

/**
 * Get person_id from auth_user_id
 */
export async function getPersonIdFromAuthUserId(authUserId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('people')
    .select('id')
    .eq('auth_user_id', authUserId)
    .maybeSingle();

  if (error) {
    console.error('[JournalService] Error fetching person:', error);
    return null;
  }

  return data?.id ?? null;
}

// ============================================================================
// Journal Entries CRUD
// ============================================================================

export interface CreateEntryArgs {
  personId: string;
  /** Optional caller-owned deterministic id (used by idempotent batch commit). */
  id?: string;
  entryType?: string;
  occurredAt: Date;
  payload?: JournalEntryPayload;
  /**
   * NDS Integrity v1 — an IANA zone declared by the request, read from headers by
   * lib/journal/consumedTimeZoneRequest. It is only a CANDIDATE: it is used only
   * when `requestIsSubjectThemselves` is true and the subject has no stored
   * preference.
   */
  requestTimeZone?: string | null;
  /**
   * True only when the authenticated caller IS `personId`. Defaults to false, so
   * a caller that forgets to set it cannot accidentally let a delegate's machine
   * timezone define someone else's consumed day.
   */
  requestIsSubjectThemselves?: boolean;
}

export interface PreparedJournalEntryInsert {
  id?: string;
  person_id: string;
  entry_type: string;
  occurred_at: string;
  payload: Record<string, unknown>;
  quantity_g: number | null;
  protein_score_10: number | null;
  is_main_meal: boolean | null;
  meal_derived_data: Record<string, unknown> | null;
}

/**
 * Shared validation/normalization boundary for both single-entry and Log Draft
 * batch creation. This performs no journal write.
 */
export async function prepareJournalEntryInsert(
  args: CreateEntryArgs,
): Promise<PreparedJournalEntryInsert> {
  const {
    personId,
    id,
    entryType = 'intake',
    occurredAt,
    payload = {},
    requestTimeZone,
    requestIsSubjectThemselves = false,
  } = args;

  // Validate payload per entry type
  const validation = validatePayload(entryType as import('./types').JournalEntryType, payload);
  if (!validation.success) {
    throw new Error(validation.error);
  }
  const validatedPayload = validation.data;

  let finalPayload: Record<string, unknown>;
  let quantityG: number | null = null;

  if (entryType === 'intake') {
    // Compute canonical quantity_g and normalise payload.quantity/unit for intake only
    const result = await computeEntryQuantityG(validatedPayload as JournalEntryPayload);
    const withDay = await withConsumedDayMetadata({
      payload: result.payload as Record<string, unknown>,
      personId,
      occurredAt,
      requestTimeZone,
      requestIsSubjectThemselves,
    });
    const conversion = result.payload.quantity_conversion ?? 'exact';
    finalPayload = attachConsumedNutritionEvidence(withDay, {
      quantityG: result.quantityG,
      quantityConversion: conversion,
    });
    quantityG = result.quantityG;
  } else {
    // Day membership is a consumption concept; other journal domains keep their
    // existing shape untouched.
    finalPayload = validatedPayload;
  }

  // Compute NDS derived data ONLY for intake entries
  let proteinScore10: number | null = null;
  let isMainMeal: boolean | null = null;
  let mealDerivedData: Record<string, unknown> | null = null;

  if (entryType === 'intake' && (finalPayload.calories || (finalPayload.macros as Record<string, unknown>)?.protein)) {
    const derived = computeMealDerivedFromPayload(
      payloadForMealDerived(finalPayload as JournalEntryPayload),
    );
    proteinScore10 = derived.protein_score_10;
    isMainMeal = derived.is_main_meal;
    mealDerivedData = derived as unknown as Record<string, unknown>;
  }

  return {
    ...(id ? { id } : {}),
    person_id: personId,
    entry_type: entryType,
    occurred_at: occurredAt.toISOString(),
    payload: finalPayload,
    quantity_g: quantityG,
    protein_score_10: proteinScore10,
    is_main_meal: isMainMeal,
    meal_derived_data: mealDerivedData,
  };
}

export async function createEntry(args: CreateEntryArgs): Promise<JournalEntry> {
  const prepared = await prepareJournalEntryInsert(args);
  const { data, error } = await supabaseAdmin
    .from('journal_entries')
    .insert(prepared)
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to create journal entry: ${error.message}`);
  }

  // Note: Database trigger (enqueue_nds_recompute) automatically enqueues
  // the NDS recompute for (person_id, date_local)

  return rowToEntry(data as JournalEntryRow);
}

/**
 * Insert an already-prepared group in one database statement. Validation must
 * happen for every row before this function is called.
 */
export async function insertPreparedJournalEntries(
  prepared: PreparedJournalEntryInsert[],
): Promise<JournalEntry[]> {
  if (prepared.length === 0) return [];
  const { data, error } = await supabaseAdmin
    .from('journal_entries')
    .insert(prepared)
    .select();
  if (error) {
    throw new Error(`Failed to create journal entries: ${error.message}`);
  }
  return ((data ?? []) as JournalEntryRow[]).map(rowToEntry);
}

export async function deleteEntries(personId: string, entryIds: string[]): Promise<void> {
  if (entryIds.length === 0) return;
  const { error } = await supabaseAdmin
    .from('journal_entries')
    .delete()
    .eq('person_id', personId)
    .in('id', entryIds);
  if (error) {
    throw new Error(`Failed to delete journal entries: ${error.message}`);
  }
}

export interface UpdateEntryArgs {
  personId: string;
  entryId: string;
  occurredAt?: Date;
  payload?: Partial<JournalEntryPayload>;
  /** Replace the complete payload instead of shallow-merging it. */
  replacePayload?: boolean;
  /** Client-supplied gram value when unit='g'. Server uses this to recompute payload.quantity. */
  quantityG?: number;
  /**
   * NDS Integrity v1 — an IANA zone declared by the request. Only consulted when
   * `occurredAt` moves the entry to a different instant, and only behind the zone
   * already recorded on the entry. See resolveUpdatedConsumedDay.
   */
  requestTimeZone?: string | null;
  /** True only when the authenticated caller IS `personId`. Defaults to false. */
  requestIsSubjectThemselves?: boolean;
  /**
   * When set, the update matches this `updated_at` and returns null if a
   * concurrent edit won. Omitted callers keep the previous unconditional write.
   */
  expectedUpdatedAt?: string;
}

/**
 * Decide the `consumed_day` of an updated intake entry.
 *
 * The rule is deliberately narrow: membership is re-derived ONLY when the entry
 * actually moves in time. Any other update — renaming a food, correcting a
 * quantity, replacing the whole payload — preserves the existing metadata
 * verbatim, including preserving its ABSENCE. Re-deriving on an unrelated edit
 * would silently relabel which day a historical entry is scored against, and
 * doing it as a side effect of a quantity fix is exactly the kind of quiet
 * history rewrite this work is meant to remove.
 *
 * When the entry does move, the zone comes from the entry's OWN recorded zone in
 * preference to the current request: moving the time of a meal does not change
 * where it was eaten.
 */
async function resolveUpdatedConsumedDay(args: {
  personId: string;
  existingPayload: Record<string, unknown>;
  occurredAtChanged: boolean;
  nextOccurredAt: Date;
  requestTimeZone?: string | null;
  requestIsSubjectThemselves: boolean;
}): Promise<ConsumedDayMetadata | undefined> {
  const existing = args.existingPayload.consumed_day as ConsumedDayMetadata | undefined;

  if (!args.occurredAtChanged) {
    return existing;
  }

  if (existing?.time_zone) {
    return buildConsumedDayMetadata(args.nextOccurredAt, existing.time_zone) ?? undefined;
  }

  const { timeZone } = await resolveSubjectConsumedTimeZone({
    personId: args.personId,
    requestTimeZone: args.requestTimeZone,
    requestIsSubjectThemselves: args.requestIsSubjectThemselves,
  });
  if (!timeZone) return undefined;

  return buildConsumedDayMetadata(args.nextOccurredAt, timeZone) ?? undefined;
}

function lockUpdatedAt<T extends {
  gte(column: string, value: string): T;
  lt(column: string, value: string): T;
  eq(column: string, value: string): T;
}>(query: T, expected: string): T {
  const window = updatedAtMillisecondWindow(expected);
  if (!window) return query.eq('updated_at', expected);
  return query.gte('updated_at', window.start).lt('updated_at', window.end);
}

export async function updateEntry(args: UpdateEntryArgs): Promise<JournalEntry | null> {
  const {
    personId,
    entryId,
    occurredAt,
    payload,
    replacePayload = false,
    quantityG: clientQuantityG,
    requestTimeZone,
    requestIsSubjectThemselves = false,
    expectedUpdatedAt,
  } = args;

  // First fetch the existing entry to merge payload
  const { data: existing, error: fetchError } = await supabaseAdmin
    .from('journal_entries')
    .select('*')
    .eq('id', entryId)
    .eq('person_id', personId)
    .single();

  if (fetchError || !existing) {
    return null;
  }

  const updates: Record<string, any> = {};

  if (occurredAt !== undefined) {
    updates.occurred_at = occurredAt.toISOString();
  }

  let mergedPayload = existing.payload as Record<string, unknown>;
  if (payload !== undefined) {
    mergedPayload = replacePayload
      ? { ...payload } as Record<string, unknown>
      : { ...existing.payload, ...payload } as Record<string, unknown>;
    // Validate merged payload per entry type
    const validation = validatePayload(existing.entry_type as import('./types').JournalEntryType, mergedPayload);
    if (!validation.success) {
      throw new Error(validation.error);
    }
    mergedPayload = validation.data;
  }

  // Recompute quantity_g ONLY for intake entries
  if (existing.entry_type === 'intake' && (payload !== undefined || clientQuantityG !== undefined)) {
    const { payload: finalPayload, quantityG } = await computeEntryQuantityG(
      mergedPayload as JournalEntryPayload,
      clientQuantityG,
    );
    mergedPayload = finalPayload as Record<string, unknown>;
    updates.payload = mergedPayload;
    updates.quantity_g = quantityG;
  } else if (payload !== undefined) {
    updates.payload = mergedPayload;
  }

  // Re-assert server-authored day membership. This runs whenever an intake
  // entry's payload OR instant changes, so a client can never introduce,
  // overwrite, or erase `consumed_day` through an ordinary edit.
  if (existing.entry_type === 'intake' && (updates.payload || updates.occurred_at)) {
    const resolvedConsumedDay = await resolveUpdatedConsumedDay({
      personId,
      existingPayload: existing.payload as Record<string, unknown>,
      occurredAtChanged: updates.occurred_at !== undefined,
      nextOccurredAt: occurredAt ?? new Date(existing.occurred_at),
      requestTimeZone,
      requestIsSubjectThemselves,
    });

    const withoutClientValue = stripClientAuthoredConsumedDay(mergedPayload);
    mergedPayload = resolvedConsumedDay
      ? { ...withoutClientValue, consumed_day: resolvedConsumedDay }
      : withoutClientValue;
    const conversion =
      (mergedPayload.quantity_conversion as 'exact' | 'household_measure_unavailable' | undefined) ??
      'exact';
    const priorPayload = existing.payload as Record<string, unknown>;
    const priorQuantity = finiteOrNull(priorPayload.quantity);
    const nextQuantity = finiteOrNull(mergedPayload.quantity);
    const priorGrams = finiteOrNull(existing.quantity_g);
    const nextGrams = Object.prototype.hasOwnProperty.call(updates, 'quantity_g')
      ? finiteOrNull(updates.quantity_g)
      : priorGrams;
    const previousFoodObjectId =
      typeof priorPayload.foodObjectId === 'string'
        ? priorPayload.foodObjectId
        : typeof priorPayload.food_object_id === 'string'
          ? priorPayload.food_object_id
          : null;
    const previousSourceKey =
      typeof priorPayload.foodSourceKey === 'string' ? priorPayload.foodSourceKey : null;
    mergedPayload = attachConsumedNutritionEvidence(mergedPayload, {
      quantityG: Object.prototype.hasOwnProperty.call(updates, 'quantity_g')
        ? finiteOrNull(updates.quantity_g)
        : finiteOrNull(existing.quantity_g),
      quantityConversion: conversion,
      retainExisting: readRetainedEvidence(priorPayload),
      quantityChanged: priorQuantity !== nextQuantity || priorGrams !== nextGrams,
      previousFoodObjectId,
      previousSourceKey,
      previousName: typeof priorPayload.name === 'string' ? priorPayload.name : null,
      sameUnkeyedRecord: sameUnkeyedFoodRecord(priorPayload, mergedPayload),
    });
    updates.payload = mergedPayload;
  }

  // Recompute NDS derived data ONLY if payload changed and this is an intake entry
  if (existing.entry_type === 'intake' && updates.payload) {
    const derived = computeMealDerivedFromPayload(
      payloadForMealDerived(mergedPayload),
    );
    updates.protein_score_10 = derived.protein_score_10;
    updates.is_main_meal = derived.is_main_meal;
    updates.meal_derived_data = derived as unknown as Record<string, unknown>;
  }

  if (Object.keys(updates).length === 0) {
    return rowToEntry(existing as JournalEntryRow);
  }

  let updateQuery = supabaseAdmin
    .from('journal_entries')
    .update(updates)
    .eq('id', entryId)
    .eq('person_id', personId);
  if (expectedUpdatedAt) {
    updateQuery = lockUpdatedAt(updateQuery, expectedUpdatedAt);
  }
  const { data, error } = expectedUpdatedAt
    ? await updateQuery.select().maybeSingle()
    : await updateQuery.select().single();

  if (error) {
    if (expectedUpdatedAt && error.code === 'PGRST116') return null;
    throw new Error(`Failed to update journal entry: ${error.message}`);
  }
  if (!data) return null;

  // Note: Database trigger (enqueue_nds_recompute) automatically enqueues
  // the NDS recompute for (person_id, date_local)

  return rowToEntry(data as JournalEntryRow);
}

export async function deleteEntry(
  personId: string,
  entryId: string,
  expectedUpdatedAt?: string,
): Promise<boolean> {
  let query = supabaseAdmin
    .from('journal_entries')
    .delete()
    .eq('id', entryId)
    .eq('person_id', personId);
  if (expectedUpdatedAt) {
    const { data, error } = await lockUpdatedAt(query, expectedUpdatedAt).select('id');
    if (error) throw new Error(`Failed to delete journal entry: ${error.message}`);
    return Array.isArray(data) && data.length > 0;
  }
  const { error } = await query;
  if (error) {
    throw new Error(`Failed to delete journal entry: ${error.message}`);
  }
  return true;
}

export async function getEntry(personId: string, entryId: string): Promise<JournalEntry | null> {
  const { data, error } = await supabaseAdmin
    .from('journal_entries')
    .select('*')
    .eq('id', entryId)
    .eq('person_id', personId)
    .single();

  if (error) {
    if (error.code === 'PGRST116') return null; // Not found
    throw new Error(`Failed to get journal entry: ${error.message}`);
  }

  return rowToEntry(data as JournalEntryRow);
}

/**
 * Batch-fetch entries by id, scoped to the person. Read-only — used to show a
 * handled Plans card's linked ACTUAL nutrition as secondary display data
 * without ever writing it back onto the planned meal (see SlotCard.tsx
 * "Plan nutrition unavailable" / "Logged actual" corrective fix, Phase 3
 * authenticated QA). Silently skips ids that don't exist or aren't owned by
 * this person rather than erroring — a stale/missing link is a display gap,
 * not a hard failure.
 */
export async function getEntriesByIds(
  personId: string,
  entryIds: string[]
): Promise<JournalEntry[]> {
  const uniqueIds = Array.from(new Set(entryIds.filter((id) => id.trim().length > 0)));
  if (uniqueIds.length === 0) return [];

  const { data, error } = await supabaseAdmin
    .from('journal_entries')
    .select('*')
    .eq('person_id', personId)
    .in('id', uniqueIds);

  if (error) {
    throw new Error(`Failed to get journal entries by id: ${error.message}`);
  }

  return (data as JournalEntryRow[]).map(rowToEntry);
}

/**
 * List entries for a specific day
 * @param personId - The person's ID
 * @param dateKey - Date in YYYY-MM-DD format
 */
export async function listEntriesByDay(personId: string, dateKey: string): Promise<JournalEntry[]> {
  const { start, end } = getDayBoundaries(dateKey);

  const { data, error } = await supabaseAdmin
    .from('journal_entries')
    .select('*')
    .eq('person_id', personId)
    .gte('occurred_at', start)
    .lte('occurred_at', end)
    .order('occurred_at', { ascending: true })
    .order('id', { ascending: true }); // Secondary sort for deterministic ordering

  if (error) {
    throw new Error(`Failed to list journal entries: ${error.message}`);
  }

  // Widen the candidate window, then apply the same membership rule NDS uses.
  // A UTC-only selector would list a Chicago 9:30pm entry on the next UTC date.
  return (data as JournalEntryRow[])
    .filter((row) =>
      belongsToConsumedDay(
        { occurred_at: row.occurred_at, payload: (row.payload ?? {}) as Record<string, unknown> },
        dateKey,
      ),
    )
    .map(rowToEntry);
}

/**
 * List entries for a specific day and block
 */
export async function listEntriesByDayAndBlock(
  personId: string,
  dateKey: string,
  block: TimeBlock
): Promise<JournalEntry[]> {
  const entries = await listEntriesByDay(personId, dateKey);
  return entries.filter((e) => e.block === block);
}

// ============================================================================
// Meal Templates CRUD
// ============================================================================

export interface CreateMealTemplateArgs {
  personId: string;
  name: string;
  items: MealTemplateItem[];
  nutritionDensity?: number;
}

export async function createMealTemplate(args: CreateMealTemplateArgs): Promise<MealTemplate> {
  const { personId, name, items, nutritionDensity } = args;

  const { data, error } = await supabaseAdmin
    .from('journal_meal_templates')
    .insert({
      person_id: personId,
      name,
      items,
      nutrition_density: nutritionDensity ?? null,
    })
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to create meal template: ${error.message}`);
  }

  return rowToTemplate(data as MealTemplateRow);
}

export async function listMealTemplates(personId: string): Promise<MealTemplate[]> {
  const { data, error } = await supabaseAdmin
    .from('journal_meal_templates')
    .select('*')
    .eq('person_id', personId)
    .order('updated_at', { ascending: false });

  if (error) {
    throw new Error(`Failed to list meal templates: ${error.message}`);
  }

  return (data as MealTemplateRow[]).map(rowToTemplate);
}

export async function getMealTemplate(personId: string, templateId: string): Promise<MealTemplate | null> {
  const { data, error } = await supabaseAdmin
    .from('journal_meal_templates')
    .select('*')
    .eq('id', templateId)
    .eq('person_id', personId)
    .single();

  if (error) {
    if (error.code === 'PGRST116') return null; // Not found
    throw new Error(`Failed to get meal template: ${error.message}`);
  }

  return rowToTemplate(data as MealTemplateRow);
}

export async function deleteMealTemplate(personId: string, templateId: string): Promise<boolean> {
  const { error } = await supabaseAdmin
    .from('journal_meal_templates')
    .delete()
    .eq('id', templateId)
    .eq('person_id', personId);

  if (error) {
    throw new Error(`Failed to delete meal template: ${error.message}`);
  }

  return true;
}

export interface UpdateMealTemplateArgs {
  personId: string;
  templateId: string;
  name?: string;
  items?: MealTemplateItem[];
  nutritionDensity?: number | null;
}

export async function updateMealTemplate(args: UpdateMealTemplateArgs): Promise<MealTemplate | null> {
  const { personId, templateId, name, items, nutritionDensity } = args;

  // Verify ownership first
  const existing = await getMealTemplate(personId, templateId);
  if (!existing) {
    return null;
  }

  const updates: Record<string, any> = {};
  if (name !== undefined) updates.name = name;
  if (items !== undefined) updates.items = items;
  if (nutritionDensity !== undefined) updates.nutrition_density = nutritionDensity;

  if (Object.keys(updates).length === 0) {
    return existing;
  }

  const { data, error } = await supabaseAdmin
    .from('journal_meal_templates')
    .update(updates)
    .eq('id', templateId)
    .eq('person_id', personId)
    .select()
    .single();

  if (error) {
    throw new Error(`Failed to update meal template: ${error.message}`);
  }

  return rowToTemplate(data as MealTemplateRow);
}

/**
 * Create a meal template from existing journal entries
 */
export async function createMealTemplateFromEntries(
  personId: string,
  name: string,
  entries: JournalEntry[]
): Promise<MealTemplate> {
  const items: MealTemplateItem[] = entries.map((e, i) => ({
    id: `item-${e.id}-${i}`,
    name: e.payload.name,
    quantity: e.payload.quantity,
    unit: e.payload.unit || 'serving',
  }));

  return createMealTemplate({
    personId,
    name,
    items,
  });
}

// ============================================================================
// User Goals (from people.metadata)
// ============================================================================

export interface MacroGoals {
  protein_g: number;
  carbs_g: number;
  fat_g: number;
}

/** Nutrition Targets v1 provenance — see lib/journal/types.ts NutritionTargetProvenance (kept structurally identical). */
export interface NutritionTargetProvenance {
  source: 'system_estimated' | 'user_confirmed' | 'user_edited';
  estimatedCalories: number | null;
  modelVersion: string | null;
  activityBaseline: string | null;
  bodyInputsUsedAt: {
    age_years: number | null;
    sex: string | null;
    height_cm: number | null;
    weight_kg: number | null;
  } | null;
  confirmedAt: string | null;
}

export interface UserGoals {
  dailyCalorieGoal: number;
  macroGoals: MacroGoals;
  /** True if using defaults (user hasn't set custom goals) */
  isDefault: boolean;
  /** True when the user has explicitly confirmed/edited macro targets (independent of isDefault). */
  macroGoalsSet: boolean;
  provenance?: NutritionTargetProvenance | null;
}

// Default goals for V1 — unconfirmed fallback only. Internally coherent
// with 2500 kcal (see UNCONFIRMED_FALLBACK_MACRO_GOALS). Not a recommendation.
const DEFAULT_GOALS: UserGoals = {
  dailyCalorieGoal: UNCONFIRMED_FALLBACK_CALORIE_GOAL,
  macroGoals: { ...UNCONFIRMED_FALLBACK_MACRO_GOALS },
  isDefault: true,
  macroGoalsSet: false,
  provenance: null,
};

/**
 * Get user's daily goals from people.metadata
 * Falls back to sensible defaults if not set.
 * 
 * Metadata structure expected:
 * {
 *   dailyCalorieGoal?: number,
 *   macroGoals?: { protein_g?: number, carbs_g?: number, fat_g?: number },
 *   nutritionTargetProvenance?: NutritionTargetProvenance
 * }
 */
export async function getUserGoals(personId: string): Promise<UserGoals> {
  const { data, error } = await supabaseAdmin
    .from('people')
    .select('metadata')
    .eq('id', personId)
    .single();

  if (error || !data) {
    console.warn('[getUserGoals] Could not fetch person metadata, using defaults');
    return DEFAULT_GOALS;
  }

  const metadata = (data.metadata || {}) as Record<string, any>;

  // Check if user has set custom goals
  const hasCustomGoals = metadata.dailyCalorieGoal !== undefined || metadata.macroGoals !== undefined;
  const macroGoalsSet = metadata.macroGoals !== undefined;

  return {
    dailyCalorieGoal: metadata.dailyCalorieGoal ?? DEFAULT_GOALS.dailyCalorieGoal,
    macroGoals: {
      protein_g: metadata.macroGoals?.protein_g ?? DEFAULT_GOALS.macroGoals.protein_g,
      carbs_g: metadata.macroGoals?.carbs_g ?? DEFAULT_GOALS.macroGoals.carbs_g,
      fat_g: metadata.macroGoals?.fat_g ?? DEFAULT_GOALS.macroGoals.fat_g,
    },
    isDefault: !hasCustomGoals,
    macroGoalsSet,
    provenance: (metadata.nutritionTargetProvenance ?? null) as NutritionTargetProvenance | null,
  };
}

/**
 * Update user's daily goals in people.metadata.
 *
 * `macroGoals` has three distinct states here (Nutrition Targets v1 review
 * item "clear_existing_macros"):
 *  - `undefined` (key omitted by the caller): this save doesn't concern
 *    macros at all (e.g. a calorie-only confirmation) — leave whatever is
 *    already stored untouched.
 *  - `null`: an explicit clear — the user blanked all three macro fields on
 *    purpose. This must actually remove the stored macroGoals rather than
 *    merging `{}` into the existing object (a no-op that silently preserved
 *    the old value, which was the bug this fixes).
 *  - a `MacroGoals` object: set macros to exactly that object.
 */
export async function updateUserGoals(
  personId: string,
  goals: Partial<Pick<UserGoals, 'dailyCalorieGoal' | 'provenance'>> & { macroGoals?: MacroGoals | null }
): Promise<UserGoals> {
  // Fetch current metadata to merge
  const { data: current } = await supabaseAdmin
    .from('people')
    .select('metadata')
    .eq('id', personId)
    .single();

  const currentMetadata = (current?.metadata || {}) as Record<string, any>;

  const updatedMetadata: Record<string, any> = {
    ...currentMetadata,
    ...(goals.dailyCalorieGoal !== undefined && { dailyCalorieGoal: goals.dailyCalorieGoal }),
    ...(goals.provenance !== undefined && { nutritionTargetProvenance: goals.provenance }),
  };

  if (goals.macroGoals === null) {
    delete updatedMetadata.macroGoals;
  } else if (goals.macroGoals !== undefined) {
    updatedMetadata.macroGoals = { ...goals.macroGoals };
  }

  const resultingCalorie =
    typeof updatedMetadata.dailyCalorieGoal === 'number'
      ? updatedMetadata.dailyCalorieGoal
      : DEFAULT_GOALS.dailyCalorieGoal;
  const resultingMacros =
    updatedMetadata.macroGoals === undefined || updatedMetadata.macroGoals === null
      ? null
      : (updatedMetadata.macroGoals as MacroGoals);

  validateMergedGoalState(resultingCalorie, resultingMacros, {
    enforceCalorieBounds: goals.dailyCalorieGoal !== undefined,
  });

  const { error } = await supabaseAdmin
    .from('people')
    .update({ metadata: updatedMetadata })
    .eq('id', personId);

  if (error) {
    throw new Error(`Failed to update user goals: ${error.message}`);
  }

  return getUserGoals(personId);
}
