import { createFixtureState } from '@/lib/commercial/fixtures';
import { assertSafeCommercialState } from '@/lib/commercial/store/safety';
import type { CommercialState } from '@/lib/commercial/types';

/**
 * In-process synthetic store.
 * Tests and a dev server without a database use this. It never reads or writes a JSON file.
 */
let memory: CommercialState = createFixtureState();

export const syntheticStore = {
  kind: 'synthetic' as const,
  hostedDatabaseWrite: false as const,
  async load(): Promise<CommercialState> {
    const copy = structuredClone(memory);
    copy.persistence = 'synthetic';
    assertSafeCommercialState(copy);
    return copy;
  },
  async save(next: CommercialState): Promise<void> {
    const copy = structuredClone(next);
    copy.persistence = 'synthetic';
    copy.productionWrite = false;
    copy.liveActivationAuthorized = false;
    assertSafeCommercialState(copy);
    memory = copy;
  },
};

export function resetSyntheticStore(): void {
  memory = createFixtureState();
}
