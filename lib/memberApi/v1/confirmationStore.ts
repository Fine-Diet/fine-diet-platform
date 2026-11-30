import { createHash } from 'crypto';

export interface StoredPreview {
  id: string;
  personId: string;
  connectionId: string;
  action: 'commit_food_log' | 'correct_food_log' | 'undo_food_log';
  payloadDigest: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'confirmed' | 'consumed';
  expiresAt: string;
  confirmedAt: string | null;
}

export interface StoredReceipt {
  requestHash: string;
  receipt: Record<string, unknown>;
}

export interface ConfirmationStore {
  savePreview(preview: StoredPreview): Promise<void>;
  getPreview(id: string): Promise<StoredPreview | null>;
  confirmPreview(id: string, personId: string, connectionId: string, nowIso: string): Promise<StoredPreview | null>;
  consumePreview(id: string): Promise<void>;
  getReceipt(personId: string, connectionId: string, operation: string, idempotencyKey: string): Promise<StoredReceipt | null>;
  saveReceipt(
    personId: string,
    connectionId: string,
    operation: string,
    idempotencyKey: string,
    receipt: StoredReceipt,
  ): Promise<void>;
  withLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T>;
}

export function requestHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export class MemoryConfirmationStore implements ConfirmationStore {
  private readonly previews = new Map<string, StoredPreview>();
  private readonly receipts = new Map<string, StoredReceipt>();
  private readonly tails = new Map<string, Promise<void>>();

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

  async consumePreview(id: string): Promise<void> {
    const found = this.previews.get(id);
    if (found) found.status = 'consumed';
  }

  async getReceipt(
    personId: string,
    connectionId: string,
    operation: string,
    idempotencyKey: string,
  ): Promise<StoredReceipt | null> {
    const found = this.receipts.get(this.receiptKey(personId, connectionId, operation, idempotencyKey));
    return found ? structuredClone(found) : null;
  }

  async saveReceipt(
    personId: string,
    connectionId: string,
    operation: string,
    idempotencyKey: string,
    receipt: StoredReceipt,
  ): Promise<void> {
    this.receipts.set(
      this.receiptKey(personId, connectionId, operation, idempotencyKey),
      structuredClone(receipt),
    );
  }

  async withLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(lockKey) ?? Promise.resolve();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.tails.set(lockKey, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private receiptKey(personId: string, connectionId: string, operation: string, idempotencyKey: string): string {
    return `${personId}\n${connectionId}\n${operation}\n${idempotencyKey}`;
  }
}
