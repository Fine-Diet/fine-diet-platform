import type { CommercialState } from '@/lib/commercial/types';

const LISTS = [
  'offers',
  'checkouts',
  'amounts',
  'pageViews',
  'landings',
  'assessments',
  'partners',
  'agreements',
  'signoffs',
  'resources',
  'automations',
  'customers',
  'subscriptions',
  'costs',
  'renewals',
  'audit',
] as const;

/** Refuses a workspace that could activate a price, store a Stripe id, or authorize a production write. */
export function assertSafeCommercialState(value: unknown): asserts value is CommercialState {
  if (!value || typeof value !== 'object') {
    throw new Error('The commercial store has no state. It was not overwritten.');
  }
  const state = value as CommercialState;
  if (state.productionWrite !== false || state.liveActivationAuthorized !== false) {
    throw new Error('The commercial store allows a production write. It was not overwritten.');
  }
  if (state.reportingZone !== 'America/Chicago') {
    throw new Error('The commercial store has an unexpected reporting zone. It was not overwritten.');
  }
  if (
    state.persistence !== 'synthetic' &&
    state.persistence !== 'local_postgres' &&
    state.persistence !== 'fine_diet'
  ) {
    throw new Error('The commercial store has an unknown persistence mode. It was not overwritten.');
  }
  for (const key of LISTS) {
    if (!Array.isArray(state[key])) {
      throw new Error(`The commercial store is missing ${key}. It was not overwritten.`);
    }
  }
  const offerKeys = new Set<string>();
  for (const offer of state.offers) {
    if (!offer || offer.liveActivationAuthorized !== false || !Array.isArray(offer.prices)) {
      throw new Error('The commercial store authorizes live activation. It was not overwritten.');
    }
    if (!offer.offerKey || offerKeys.has(offer.offerKey)) {
      throw new Error(
        `The commercial store repeats offer key ${offer.offerKey || '(blank)'}. It was not overwritten.`,
      );
    }
    offerKeys.add(offer.offerKey);
    for (const price of offer.prices) {
      if (!price || price.stripePriceId !== null) {
        throw new Error('The commercial store contains a Stripe price id. It was not overwritten.');
      }
    }
  }
  for (const cost of state.costs) {
    if (!cost) {
      throw new Error('The commercial store contains a cost amount. Costs stay unstored. Nothing was overwritten.');
    }
    if (cost.source === 'not_stored') {
      if (cost.amountCents !== null || cost.enteredBy !== null) {
        throw new Error('The commercial store contains a cost amount. Costs stay unstored. Nothing was overwritten.');
      }
    } else if (cost.source === 'governed_input') {
      if (
        cost.kind === 'commission_liability' ||
        cost.amountCents == null ||
        cost.amountCents < 0 ||
        !cost.note.trim() ||
        !cost.enteredBy
      ) {
        throw new Error('A governed cost is missing its amount, note, or actor. Nothing was overwritten.');
      }
      if (cost.effectiveOn != null && !/^\d{4}-\d{2}-\d{2}$/.test(cost.effectiveOn)) {
        throw new Error('A governed cost has an unusable effective day. Nothing was overwritten.');
      }
    } else {
      throw new Error('The commercial store contains a cost amount. Costs stay unstored. Nothing was overwritten.');
    }
  }
  for (const renewal of state.renewals) {
    if (!renewal || renewal.source !== 'stored_renewal_fact') {
      throw new Error('The commercial store contains a renewal that is not a stored fact. Nothing was overwritten.');
    }
  }
}

/**
 * Disposable local Postgres only.
 * A socket directory or loopback host is accepted for an ordinary read.
 * Hosted URLs and other hosts are refused.
 * A loopback host is not enough for a destructive test. Those call
 * `assertDestructiveTestHost` and then the run-owned cluster guard.
 */
export function assertDisposablePostgresHost(host: string): void {
  const value = host.trim();
  const lower = value.toLowerCase();
  if (!value) throw new Error('Commercial Postgres host is empty.');
  if (
    lower.includes('supabase.co') ||
    lower.includes('supabase.com') ||
    lower.includes('amazonaws.com') ||
    lower.includes('neon.tech') ||
    lower.startsWith('postgres://') ||
    lower.startsWith('postgresql://') ||
    value.includes('://')
  ) {
    throw new Error('Commercial persistence refuses a hosted database target.');
  }
  const socket = value.startsWith('/');
  const loopback = value === '127.0.0.1' || value === 'localhost';
  if (!socket && !loopback) {
    throw new Error('Commercial persistence only accepts a local socket directory or a loopback host.');
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0']);

/**
 * Destructive tests drop or replace rows. A loopback address can be a tunnel
 * or another database, so it is refused before any connection.
 * The caller still has to prove the socket belongs to this run's cluster.
 */
export function assertDestructiveTestHost(host: string): void {
  const value = host.trim();
  const lower = value.toLowerCase();
  const loopback = LOOPBACK_HOSTS.has(lower) || lower.startsWith('127.');
  if (!value || loopback || value.includes('://') || value.includes(':')) {
    throw new Error(
      'A destructive commercial test refuses a loopback host. Verify this run’s disposable cluster before dropping or replacing rows.',
    );
  }
  if (!value.startsWith('/')) {
    throw new Error(
      'A destructive commercial test requires the run-owned socket directory. A loopback host is not enough.',
    );
  }
}

/**
 * Lock, probe, delete, and `099_rollback_draft.sql` all use this order.
 * Children come before parents. The emptiness probe takes its share locks
 * in the same sequence the rollback takes exclusive locks.
 */
export const COMMERCIAL_TABLES = [
  'commercial_renewal_facts',
  'commercial_cost_lines',
  'commercial_subscription_counts',
  'commercial_customers',
  'commercial_audit',
  'commercial_automation_specs',
  'commercial_resources',
  'commercial_signoffs',
  'commercial_agreements',
  'commercial_partners',
  'commercial_assessment_observations',
  'commercial_landings',
  'commercial_page_views',
  'commercial_amount_facts',
  'commercial_checkout_facts',
  'commercial_kpi_targets',
  'commercial_price_versions',
  'commercial_offers',
] as const;

export function fixtureInitializationAllowed(rowCounts: readonly number[]): boolean {
  // Index walk: the platform target is ES5, which does not emit for-of over Iterable.
  for (let index = 0; index < rowCounts.length; index += 1) {
    if (rowCounts[index] > 0) return false;
  }
  return true;
}
