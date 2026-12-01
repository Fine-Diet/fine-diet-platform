import { createHash, randomUUID } from 'crypto';

export interface StoredPreview {
  id: string;
  personId: string;
  connectionId: string;
  action:
    | 'commit_food_log'
    | 'correct_food_log'
    | 'undo_food_log'
    | 'create_personal_food'
    | 'save_saved_meal'
    | 'log_saved_meal'
    | 'correct_saved_meal_log'
    | 'attach_saved_meal'
    | 'remove_saved_meal'
    | 'set_pantry_item'
    | 'remove_pantry_item'
    | 'reconcile_grocery_list'
    | 'acquire_grocery_pantry';
  payloadDigest: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'confirmed' | 'executing' | 'consumed';
  expiresAt: string;
  confirmedAt: string | null;
}

export interface StoredReceipt {
  requestHash: string;
  receipt: Record<string, unknown>;
}

export type CommitClaim =
  | { kind: 'completed'; receipt: Record<string, unknown> }
  | { kind: 'execute'; claimToken: string }
  | { kind: 'recover'; claimToken: string }
  | { kind: 'in_progress' }
  | { kind: 'conflict'; message: string }
  | { kind: 'unconfirmed' }
  | { kind: 'expired' }
  | { kind: 'not_found' };

export interface ClaimCommitInput {
  personId: string;
  connectionId: string;
  operation: string;
  idempotencyKey: string;
  requestHash: string;
  previewId: string;
  nowIso: string;
  leaseMs: number;
}

/**
 * Durable confirmation and idempotency.
 *
 * `claimCommit` is the cross-instance lock. One caller receives execute or
 * recover. Everyone else with the same key receives the completed receipt or
 * in_progress. A different request hash or a second key for a preview that is
 * already executing conflicts. The journal write happens after the claim and
 * is finished with `completeCommit`. A crash leaves the claim recoverable
 * after the lease instead of writing a second journal row.
 */
export interface ConfirmationStore {
  savePreview(preview: StoredPreview): Promise<void>;
  getPreview(id: string): Promise<StoredPreview | null>;
  confirmPreview(
    id: string,
    personId: string,
    connectionId: string,
    nowIso: string,
  ): Promise<StoredPreview | null>;
  claimCommit(input: ClaimCommitInput): Promise<CommitClaim>;
  completeCommit(input: ClaimCommitInput, claimToken: string, receipt: Record<string, unknown>): Promise<boolean>;
  abortCommit(input: ClaimCommitInput, claimToken: string): Promise<void>;
}

export const COMMIT_LEASE_MS = 30_000;

/**
 * `member_api_v1_claim_commit` returns the token as `claim_token`.
 * Execute and recover are the only kinds that carry it. The other kinds
 * already use the names this store expects.
 */
export function claimFromDatabase(data: unknown): CommitClaim {
  const row = data && typeof data === 'object' ? data as Record<string, unknown> : {};
  const kind = row.kind;
  if (kind === 'execute' || kind === 'recover') {
    const token = row.claim_token;
    if (typeof token !== 'string' || token.length === 0) {
      throw new Error('Confirmation store returned a claim without a token.');
    }
    return { kind, claimToken: token };
  }
  if (kind === 'completed') {
    const receipt = row.receipt;
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
      return { kind, receipt: {} };
    }
    return { kind, receipt: receipt as Record<string, unknown> };
  }
  if (kind === 'conflict') {
    return {
      kind,
      message: typeof row.message === 'string' ? row.message : 'Idempotency key was used for a different request.',
    };
  }
  if (kind === 'in_progress' || kind === 'unconfirmed' || kind === 'expired' || kind === 'not_found') {
    return { kind };
  }
  throw new Error('Confirmation store returned an unknown claim.');
}

export function requestHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

interface MemoryClaim {
  personId: string;
  connectionId: string;
  operation: string;
  idempotencyKey: string;
  requestHash: string;
  previewId: string;
  status: 'claimed' | 'completed';
  claimToken: string;
  claimedAtMs: number;
  receipt: Record<string, unknown> | null;
}

export class MemoryConfirmationStore implements ConfirmationStore {
  private readonly previews = new Map<string, StoredPreview>();
  private readonly claims = new Map<string, MemoryClaim>();

  async savePreview(preview: StoredPreview): Promise<void> {
    this.previews.set(preview.id, structuredClone(preview));
  }

  async getPreview(id: string): Promise<StoredPreview | null> {
    const found = this.previews.get(id);
    return found ? structuredClone(found) : null;
  }

  async confirmPreview(
    id: string,
    personId: string,
    connectionId: string,
    nowIso: string,
  ): Promise<StoredPreview | null> {
    const found = this.previews.get(id);
    if (!found || found.personId !== personId || found.connectionId !== connectionId) return null;
    if (found.status !== 'pending') return structuredClone(found);
    if (found.expiresAt <= nowIso) return structuredClone(found);
    found.status = 'confirmed';
    found.confirmedAt = nowIso;
    return structuredClone(found);
  }

  async claimCommit(input: ClaimCommitInput): Promise<CommitClaim> {
    const preview = this.previews.get(input.previewId);
    if (!preview || preview.personId !== input.personId || preview.connectionId !== input.connectionId) {
      return { kind: 'not_found' };
    }
    const existing = this.claims.get(this.claimKey(input));
    if (existing) {
      if (existing.requestHash !== input.requestHash || existing.previewId !== input.previewId) {
        return { kind: 'conflict', message: 'Idempotency key was used for a different request.' };
      }
      if (existing.status === 'completed' && existing.receipt) {
        return { kind: 'completed', receipt: structuredClone(existing.receipt) };
      }
      if (existing.claimedAtMs + input.leaseMs > Date.parse(input.nowIso)) {
        return { kind: 'in_progress' };
      }
      existing.claimToken = randomUUID();
      existing.claimedAtMs = Date.parse(input.nowIso);
      return { kind: 'recover', claimToken: existing.claimToken };
    }
    if (preview.status === 'consumed' || preview.status === 'executing') {
      return { kind: 'conflict', message: 'Preview was already committed.' };
    }
    if (preview.status !== 'confirmed') return { kind: 'unconfirmed' };
    if (preview.expiresAt <= input.nowIso) return { kind: 'expired' };
    const claim: MemoryClaim = {
      personId: input.personId,
      connectionId: input.connectionId,
      operation: input.operation,
      idempotencyKey: input.idempotencyKey,
      requestHash: input.requestHash,
      previewId: input.previewId,
      status: 'claimed',
      claimToken: randomUUID(),
      claimedAtMs: Date.parse(input.nowIso),
      receipt: null,
    };
    this.claims.set(this.claimKey(input), claim);
    preview.status = 'executing';
    return { kind: 'execute', claimToken: claim.claimToken };
  }

  async completeCommit(
    input: ClaimCommitInput,
    claimToken: string,
    receipt: Record<string, unknown>,
  ): Promise<boolean> {
    const claim = this.claims.get(this.claimKey(input));
    const preview = this.previews.get(input.previewId);
    if (!claim || claim.claimToken !== claimToken || claim.status !== 'claimed' || !preview) return false;
    claim.status = 'completed';
    claim.receipt = structuredClone(receipt);
    preview.status = 'consumed';
    return true;
  }

  async abortCommit(input: ClaimCommitInput, claimToken: string): Promise<void> {
    const claim = this.claims.get(this.claimKey(input));
    const preview = this.previews.get(input.previewId);
    if (!claim || claim.claimToken !== claimToken || claim.status !== 'claimed') return;
    this.claims.delete(this.claimKey(input));
    if (preview && preview.status === 'executing') preview.status = 'confirmed';
  }

  private claimKey(input: ClaimCommitInput): string {
    return `${input.personId}\n${input.connectionId}\n${input.operation}\n${input.idempotencyKey}`;
  }
}
