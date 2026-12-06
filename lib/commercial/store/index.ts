import { postgresStore, postgresStoreConfigured } from '@/lib/commercial/store/postgresStore';
import { syntheticStore } from '@/lib/commercial/store/syntheticStore';
import type { CommercialState } from '@/lib/commercial/types';

export interface CommercialStore {
  kind: 'synthetic' | 'local_postgres';
  hostedDatabaseWrite: false;
  load(): Promise<CommercialState>;
  save(next: CommercialState): Promise<void>;
  /** Read, mutate, and write while holding the store's write lock. */
  update<T extends { ok: boolean }>(change: (draft: CommercialState) => T): Promise<T>;
}

/**
 * Server-side store for the commercial workspace.
 * COMMERCIAL_WORKSPACE_FILE and .local JSON are not consulted.
 * A configured database host must pass the disposable-local guard or the call throws.
 * Tests stay on the synthetic store unless they set COMMERCIAL_STORE=local_postgres
 * for an explicit cluster. An exported COMMERCIAL_PGHOST is not enough.
 */
export function commercialStore(): CommercialStore {
  if (process.env.NODE_ENV === 'test' && process.env.COMMERCIAL_STORE?.trim() !== 'local_postgres') {
    return syntheticStore;
  }
  if (postgresStoreConfigured()) return postgresStore;
  return syntheticStore;
}

export function commercialStoreIgnoresLocalFiles(): true {
  return true;
}
