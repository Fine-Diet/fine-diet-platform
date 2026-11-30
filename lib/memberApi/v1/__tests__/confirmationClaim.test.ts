import { randomUUID } from 'crypto';

import { COMMIT_LEASE_MS, MemoryConfirmationStore, type StoredPreview } from '../confirmationStore';

const PERSON = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function preview(id: string): StoredPreview {
  return {
    id,
    personId: PERSON,
    connectionId: 'test',
    action: 'commit_food_log',
    payloadDigest: 'digest-1',
    payload: {},
    status: 'confirmed',
    expiresAt: '2026-06-02T16:00:00.000Z',
    confirmedAt: '2026-06-02T15:00:00.000Z',
  };
}

describe('member API confirmation claims', () => {
  it('lets one claim execute, recovers after the lease, and conflicts a different request', async () => {
    const store = new MemoryConfirmationStore();
    const id = randomUUID();
    await store.savePreview(preview(id));
    const input = {
      personId: PERSON,
      connectionId: 'test',
      operation: 'commit_food_log',
      idempotencyKey: 'same-key-01',
      requestHash: 'hash-a',
      previewId: id,
      nowIso: '2026-06-02T15:01:00.000Z',
      leaseMs: COMMIT_LEASE_MS,
    };
    const first = await store.claimCommit(input);
    expect(first.kind).toBe('execute');
    const second = await store.claimCommit(input);
    expect(second.kind).toBe('in_progress');
    const other = await store.claimCommit({ ...input, requestHash: 'hash-b' });
    expect(other.kind).toBe('conflict');
    const later = await store.claimCommit({
      ...input,
      nowIso: '2026-06-02T15:02:00.000Z',
    });
    expect(later.kind).toBe('recover');
    if (later.kind !== 'recover') return;
    await store.completeCommit(input, later.claimToken, { status: 'committed' });
    const replay = await store.claimCommit(input);
    expect(replay).toEqual({ kind: 'completed', receipt: { status: 'committed' } });
    const otherKey = await store.claimCommit({ ...input, idempotencyKey: 'other-key-1' });
    expect(otherKey.kind).toBe('conflict');
  });
});
