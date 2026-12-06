import { postgresStore, postgresStoreConfigured } from '@/lib/commercial/store/postgresStore';
import { syntheticStore } from '@/lib/commercial/store/syntheticStore';
import type { CommercialState } from '@/lib/commercial/types';

export interface CommercialStore {
  kind: 'synthetic' | 'local_postgres';
  hostedDatabaseWrite: false;
  load(): Promise<CommercialState>;
  save(next: CommercialState): Promise<void>;
}

/**
 * Server-side store for the commercial workspace.
 * COMMERCIAL_WORKSPACE_FILE and .local JSON are not consulted.
 * A configured database host must pass the disposable-local guard or the call throws.
 */
export function commercialStore(): CommercialStore {
  if (postgresStoreConfigured()) return postgresStore;
  return syntheticStore;
}

export function commercialStoreIgnoresLocalFiles(): true {
  return true;
}
