import { isOperationalCommercialEnvironment } from '@/lib/commercial/store/operationalTarget';
import { postgresStore, postgresStoreConfigured } from '@/lib/commercial/store/postgresStore';
import { syntheticStore } from '@/lib/commercial/store/syntheticStore';
import type { CommercialState } from '@/lib/commercial/types';

export interface CommercialStore {
  kind: 'synthetic' | 'local_postgres' | 'fine_diet';
  hostedDatabaseWrite: false;
  load(): Promise<CommercialState>;
  save(next: CommercialState): Promise<void>;
  /** Read, mutate, and write while holding the store's write lock. */
  update<T extends { ok: boolean }>(change: (draft: CommercialState) => T): Promise<T>;
}

/**
 * Server-side store for the commercial workspace.
 * COMMERCIAL_WORKSPACE_FILE and .local JSON are not consulted.
 * A disposable host must pass the local guard. An operational process uses the
 * existing Fine Diet database and never a separate COMMERCIAL_PGHOST.
 * Tests stay on the synthetic store unless they set COMMERCIAL_STORE=local_postgres
 * or COMMERCIAL_PERSISTENCE=fine_diet. An exported COMMERCIAL_PGHOST is not enough.
 */
export function commercialStore(): CommercialStore {
  const test = process.env.NODE_ENV === 'test';
  const disposable = process.env.COMMERCIAL_STORE?.trim() === 'local_postgres';
  const operational = process.env.COMMERCIAL_PERSISTENCE?.trim() === 'fine_diet';
  if (test && !disposable && !operational) return syntheticStore;
  if (isOperationalCommercialEnvironment()) return postgresStore;
  if (postgresStoreConfigured()) return postgresStore;
  return syntheticStore;
}

export function commercialStoreIgnoresLocalFiles(): true {
  return true;
}
