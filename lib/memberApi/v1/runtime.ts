import type { SupabaseClient } from '@supabase/supabase-js';

import { resolveJournalGrant, resolvePersonIdForAuthUser } from '@/lib/access/effectiveAccess';
import {
  createMemberPersonalFood,
  getFoodVisibleToMember,
  searchFoods,
  type FoodObject,
} from '@/lib/food/foodServerService';
import {
  applyGroupedMealInstanceEditForPerson,
} from '@/lib/meals/loggedMealGroupInstanceEditService';
import { logMealDocumentForPerson } from '@/lib/meals/groupedMealLoggingService';
import {
  createMealDocumentForPerson,
  getMealDocumentForPerson,
} from '@/lib/meals/mealDocumentServerService';
import {
  commitLogNutritionDraft,
  type LogNutritionDraftCommitResult,
} from '@/lib/logDraft/logNutritionDraftServerService';
import {
  deleteEntry,
  getEntry,
  listEntriesByDay,
  updateEntry,
  type JournalEntry,
} from '@/lib/journal/journalServerService';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
import {
  type ClaimCommitInput,
  type CommitClaim,
  type ConfirmationStore,
  type StoredPreview,
} from './confirmationStore';
import type { RateBucket, RateDecision } from './rateLimit';
import { notAuthorized } from './errors';
import {
  createMemberApi,
  type MemberContext,
  type MemberFood,
  type MemberJournalRow,
  type MemberScope,
} from './foodLogService';
import { householdDependencies } from './householdRuntime';

const WEB_CONNECTION = 'web';

// First-party cookie session only. External MCP stays closed and does not receive these scopes.
const WEB_SCOPES: MemberScope[] = [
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

function toFood(food: FoodObject): MemberFood {
  return {
    id: food.id,
    name: food.canonicalName,
    brandName: food.brandName,
    servingSizeG: Number.isFinite(food.servingSizeG) ? food.servingSizeG : null,
    servingUnit: food.servingUnit,
    measures: food.measures ?? [],
    calories: food.calories,
    proteinG: food.proteinG,
    carbsG: food.carbsG,
    fatG: food.fatG,
    fiberG: food.fiberG,
    sourceType: food.sourceType,
    sourceProvider: food.sourceProvider,
    confidence: food.nutrientConfidence,
    verified: food.isVerified,
    updatedAt: food.updatedAt.toISOString(),
  };
}

function toRow(entry: JournalEntry): MemberJournalRow {
  return {
    id: entry.id,
    type: entry.type,
    occurredAt: entry.timestamp.toISOString(),
    updatedAt: entry.updated_at.toISOString(),
    quantityG: entry.quantityG ?? null,
    payload: { ...(entry.payload as Record<string, unknown>) },
  };
}

class TableConfirmationStore implements ConfirmationStore {
  constructor(private readonly db: SupabaseClient) {}

  async savePreview(preview: StoredPreview): Promise<void> {
    const { error } = await this.db.from('member_api_v1_previews').insert(this.previewRow(preview));
    if (error) throw new Error('Confirmation store rejected the preview.');
  }

  async getPreview(id: string): Promise<StoredPreview | null> {
    const { data, error } = await this.db
      .from('member_api_v1_previews')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error('Confirmation store could not read the preview.');
    return data ? this.previewFrom(data) : null;
  }

  async confirmPreview(id: string, personId: string, connectionId: string, nowIso: string): Promise<StoredPreview | null> {
    const current = await this.getPreview(id);
    if (!current || current.personId !== personId || current.connectionId !== connectionId) return null;
    if (current.status !== 'pending' || current.expiresAt <= nowIso) return current;
    const { data, error } = await this.db
      .from('member_api_v1_previews')
      .update({ status: 'confirmed', confirmed_at: nowIso })
      .eq('id', id)
      .eq('person_id', personId)
      .eq('status', 'pending')
      .select('*')
      .maybeSingle();
    if (error) throw new Error('Confirmation store could not confirm the preview.');
    return data ? this.previewFrom(data) : current;
  }

  async claimCommit(input: ClaimCommitInput): Promise<CommitClaim> {
    const data = await this.rpc('member_api_v1_claim_commit', {
      p_person_id: input.personId,
      p_connection_id: input.connectionId,
      p_operation: input.operation,
      p_idempotency_key: input.idempotencyKey,
      p_request_hash: input.requestHash,
      p_preview_id: input.previewId,
      p_now: input.nowIso,
      p_lease_seconds: Math.ceil(input.leaseMs / 1000),
    });
    return data as CommitClaim;
  }

  async completeCommit(input: ClaimCommitInput, claimToken: string, receipt: Record<string, unknown>): Promise<boolean> {
    const data = await this.rpc('member_api_v1_complete_commit', {
      p_person_id: input.personId,
      p_connection_id: input.connectionId,
      p_operation: input.operation,
      p_idempotency_key: input.idempotencyKey,
      p_claim_token: claimToken,
      p_receipt: receipt,
    });
    return data === true;
  }

  async abortCommit(input: ClaimCommitInput, claimToken: string): Promise<void> {
    await this.rpc('member_api_v1_abort_commit', {
      p_person_id: input.personId,
      p_connection_id: input.connectionId,
      p_operation: input.operation,
      p_idempotency_key: input.idempotencyKey,
      p_claim_token: claimToken,
    });
  }

  async takeRate(personId: string, bucket: RateBucket, nowMs: number): Promise<RateDecision> {
    const data = await this.rpc('member_api_v1_take_rate', {
      p_person_id: personId,
      p_bucket: bucket,
      p_limit: bucket === 'read' ? 60 : 10,
      p_now: new Date(nowMs).toISOString(),
    });
    const row = data as { allowed?: boolean; retry_after_seconds?: number };
    return {
      allowed: row.allowed === true,
      retryAfterSeconds: Number(row.retry_after_seconds ?? 1),
    };
  }

  private async rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    const { data, error } = await this.db.rpc(name, args);
    if (error) throw new Error('Confirmation store rejected the request.');
    return data;
  }

  private previewRow(preview: StoredPreview) {
    return {
      id: preview.id,
      person_id: preview.personId,
      connection_id: preview.connectionId,
      action: preview.action,
      payload_digest: preview.payloadDigest,
      payload: preview.payload,
      status: preview.status,
      expires_at: preview.expiresAt,
      confirmed_at: preview.confirmedAt,
    };
  }

  private previewFrom(row: Record<string, unknown>): StoredPreview {
    return {
      id: String(row.id),
      personId: String(row.person_id),
      connectionId: String(row.connection_id),
      action: row.action as StoredPreview['action'],
      payloadDigest: String(row.payload_digest),
      payload: (row.payload ?? {}) as Record<string, unknown>,
      status: row.status as StoredPreview['status'],
      expiresAt: new Date(String(row.expires_at)).toISOString(),
      confirmedAt: row.confirmed_at ? new Date(String(row.confirmed_at)).toISOString() : null,
    };
  }
}

function confirmationStore(): TableConfirmationStore {
  return new TableConfirmationStore(supabaseAdmin);
}

export async function memberContextFromAuthUser(authUserId: string): Promise<MemberContext> {
  const person = await resolvePersonIdForAuthUser(authUserId);
  if (person.error || !person.personId) throw notAuthorized();
  const grant = await resolveJournalGrant(person.personId);
  if (!grant.allowed) throw notAuthorized();
  const grantSource = grant.grantSource === 'legacy_subscription_compat'
    ? 'legacy_subscription_compat'
    : 'entitlement';
  return {
    authUserId,
    personId: person.personId,
    connectionId: WEB_CONNECTION,
    scopes: WEB_SCOPES,
    grantSource,
  };
}

export function memberApiForRequest() {
  const store = confirmationStore();
  return createMemberApi({
    now: () => new Date(),
    lookupGrant: async (personId) => {
      try {
        const grant = await resolveJournalGrant(personId);
        return { allowed: grant.allowed };
      } catch {
        return { allowed: false, failed: true };
      }
    },
    searchFoods: async (query, personId, limit) => {
      const response = await searchFoods(query, personId, {
        limit,
        memberOwnerId: personId,
        debug: false,
        consumer: 'flat',
      });
      return response.results.map((result) => toFood(result.food));
    },
    getFood: async (foodId, personId) => {
      const food = await getFoodVisibleToMember(foodId, personId);
      return food ? toFood(food) : null;
    },
    commitDraft: async (personId, input) => {
      const result: LogNutritionDraftCommitResult = await commitLogNutritionDraft(personId, {
        sessionId: input.sessionId,
        occurredAt: input.occurredAt,
        requestTimeZone: input.requestTimeZone,
        entries: input.entries.map((entry) => ({
          draftEntryId: entry.draftEntryId,
          payload: entry.payload,
        })),
      });
      return {
        entries: result.entries.map(toRow),
        alreadyCommitted: result.alreadyCommitted,
      };
    },
    listIntakeDay: async (personId, date) => (await listEntriesByDay(personId, date)).map(toRow),
    getEntry: async (personId, entryId) => {
      const entry = await getEntry(personId, entryId);
      return entry ? toRow(entry) : null;
    },
    updateEntry: async (personId, entryId, patch) => {
      const entry = await updateEntry({
        personId,
        entryId,
        occurredAt: patch.occurredAt,
        payload: patch.payload,
        replacePayload: true,
        quantityG: patch.quantityG,
        requestTimeZone: patch.requestTimeZone,
        requestIsSubjectThemselves: true,
        expectedUpdatedAt: patch.expectedUpdatedAt,
      });
      return entry ? toRow(entry) : null;
    },
    deleteEntry: async (personId, entryId, expectedUpdatedAt) => deleteEntry(personId, entryId, expectedUpdatedAt),
    createPersonalFood: (personId, input) => createMemberPersonalFood(personId, input),
    createMealDocument: async (personId, document) => {
      const saved = await createMealDocumentForPerson(personId, document, { id: document.id ?? undefined });
      return { id: saved.id ?? '', title: saved.title, servings: saved.recipe_yield_servings };
    },
    getMealDocument: async (personId, mealId) => {
      const meal = await getMealDocumentForPerson(personId, mealId);
      if (!meal || !meal.id) return null;
      return { id: meal.id, title: meal.title, servings: meal.recipe_yield_servings };
    },
    logMealDocument: async (personId, mealId, input) => {
      const entry = await logMealDocumentForPerson(personId, mealId, {
        occurred_at: input.occurredAt,
        consumed_servings: input.consumedServings,
      }, input.timeZone, { id: input.entryId });
      return toRow(entry);
    },
    editGroupedInstance: async (personId, entryId, patch, expectedUpdatedAt) => {
      const edited = await applyGroupedMealInstanceEditForPerson(personId, entryId, patch, expectedUpdatedAt);
      if (edited.status !== 'ok') return edited;
      return { status: 'ok', entry: toRow(edited.entry) };
    },
    ...householdDependencies(),
    takeRate: (personId, bucket, nowMs) => store.takeRate(personId, bucket, nowMs),
    store,
  });
}

export { WEB_CONNECTION };
