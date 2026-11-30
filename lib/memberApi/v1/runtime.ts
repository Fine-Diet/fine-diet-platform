import type { SupabaseClient } from '@supabase/supabase-js';

import { resolveJournalGrant, resolvePersonIdForAuthUser } from '@/lib/access/effectiveAccess';
import {
  getFoodVisibleToMember,
  searchFoods,
  type FoodObject,
} from '@/lib/food/foodServerService';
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
  MemoryConfirmationStore,
  type ConfirmationStore,
  type StoredPreview,
  type StoredReceipt,
} from './confirmationStore';
import { notAuthorized } from './errors';
import {
  createMemberApi,
  type MemberContext,
  type MemberFood,
  type MemberJournalRow,
} from './foodLogService';

const WEB_CONNECTION = 'web';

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

  private readonly tails = new Map<string, Promise<void>>();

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

  async consumePreview(id: string): Promise<void> {
    const { error } = await this.db
      .from('member_api_v1_previews')
      .update({ status: 'consumed' })
      .eq('id', id);
    if (error) throw new Error('Confirmation store could not consume the preview.');
  }

  async getReceipt(personId: string, connectionId: string, operation: string, idempotencyKey: string): Promise<StoredReceipt | null> {
    const { data, error } = await this.db
      .from('member_api_v1_idempotency')
      .select('request_hash, receipt')
      .eq('person_id', personId)
      .eq('connection_id', connectionId)
      .eq('operation', operation)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();
    if (error) throw new Error('Confirmation store could not read the receipt.');
    if (!data) return null;
    return { requestHash: data.request_hash as string, receipt: data.receipt as Record<string, unknown> };
  }

  async saveReceipt(
    personId: string,
    connectionId: string,
    operation: string,
    idempotencyKey: string,
    receipt: StoredReceipt,
  ): Promise<void> {
    const { error } = await this.db.from('member_api_v1_idempotency').insert({
      person_id: personId,
      connection_id: connectionId,
      operation,
      idempotency_key: idempotencyKey,
      request_hash: receipt.requestHash,
      receipt: receipt.receipt,
    });
    if (error) throw new Error('Confirmation store rejected the receipt.');
  }

  async withLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(lockKey) ?? Promise.resolve();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tails.set(lockKey, previous.then(() => gate));
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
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

function confirmationStore(): ConfirmationStore {
  if (process.env.MEMBER_API_V1_CONFIRMATION_STORE === 'memory') return new MemoryConfirmationStore();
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
    scopes: ['food.read', 'journal.read', 'journal.write'],
    grantSource,
  };
}

export function memberApiForRequest() {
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
      });
      return entry ? toRow(entry) : null;
    },
    deleteEntry: async (personId, entryId) => {
      await deleteEntry(personId, entryId);
    },
    store: confirmationStore(),
  });
}

export { WEB_CONNECTION };
