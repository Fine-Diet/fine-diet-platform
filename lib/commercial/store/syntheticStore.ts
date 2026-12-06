import { createFixtureState } from '@/lib/commercial/fixtures';
import { assertSafeCommercialState } from '@/lib/commercial/store/safety';
import type { CommercialState } from '@/lib/commercial/types';

/**
 * Synthetic store shared by every module copy in this process.
 * Next compiles the admin API and the page render as separate bundles, so a
 * module-local variable is invisible across them. `Symbol.for` plus
 * `globalThis` is one slot both bundles read. The edge runtime does not share
 * that slot with the Node API, so synthetic mode is refused there. The
 * signed-in path uses disposable Postgres instead of this store.
 * Writes are queued so two callers cannot replace a snapshot the other has
 * already changed. This store never reads or writes a JSON file.
 */
export const SYNTHETIC_STORE_SLOT = Symbol.for('fine-diet.commercial.synthetic-store.v1');

interface SyntheticSlot {
  state: CommercialState;
}

function assertSyntheticCanBeShared(): void {
  if (process.env.NEXT_RUNTIME === 'edge') {
    throw new Error(
      'Synthetic commercial mode is refused in the edge runtime because the admin API and the page cannot share state. Use disposable Postgres.',
    );
  }
}

function slot(): SyntheticSlot {
  assertSyntheticCanBeShared();
  const host = globalThis as typeof globalThis & { [SYNTHETIC_STORE_SLOT]?: SyntheticSlot };
  if (!host[SYNTHETIC_STORE_SLOT]) host[SYNTHETIC_STORE_SLOT] = { state: createFixtureState() };
  return host[SYNTHETIC_STORE_SLOT];
}

let writeQueue: Promise<void> = Promise.resolve();

function remember(next: CommercialState): void {
  const copy = structuredClone(next);
  copy.persistence = 'synthetic';
  copy.productionWrite = false;
  copy.liveActivationAuthorized = false;
  assertSafeCommercialState(copy);
  slot().state = copy;
}

export const syntheticStore = {
  kind: 'synthetic' as const,
  hostedDatabaseWrite: false as const,
  async load(): Promise<CommercialState> {
    const copy = structuredClone(slot().state);
    copy.persistence = 'synthetic';
    assertSafeCommercialState(copy);
    return copy;
  },
  async save(next: CommercialState): Promise<void> {
    remember(next);
  },
  async update<T extends { ok: boolean }>(change: (draft: CommercialState) => T): Promise<T> {
    const run = writeQueue.then(async () => {
      const draft = structuredClone(slot().state);
      draft.persistence = 'synthetic';
      const result = change(draft);
      if (result.ok) remember(draft);
      return result;
    });
    writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  },
};

export function resetSyntheticStore(): void {
  assertSyntheticCanBeShared();
  slot().state = createFixtureState();
}
