/**
 * Operational writes touch only the records a mutation added, changed, or
 * removed. Audit rows are insert-only. Fixture replacement is not this path.
 */

import type { CommercialState, KpiTarget, PriceVersion } from '@/lib/commercial/types';

export const SCOPED_TABLES = [
  'commercial_offers',
  'commercial_partners',
  'commercial_agreements',
  'commercial_price_versions',
  'commercial_kpi_targets',
  'commercial_signoffs',
  'commercial_resources',
  'commercial_automation_specs',
  'commercial_checkout_facts',
  'commercial_amount_facts',
  'commercial_page_views',
  'commercial_landings',
  'commercial_assessment_observations',
  'commercial_customers',
  'commercial_subscription_counts',
  'commercial_cost_lines',
  'commercial_renewal_facts',
  'commercial_audit',
] as const;

export type ScopedTable = (typeof SCOPED_TABLES)[number];

export interface ScopedChange {
  table: ScopedTable;
  id: string;
  action: 'insert' | 'update' | 'delete';
}

const PARENT_FIRST: ScopedTable[] = [
  'commercial_offers',
  'commercial_partners',
  'commercial_agreements',
  'commercial_price_versions',
  'commercial_kpi_targets',
  'commercial_signoffs',
  'commercial_resources',
  'commercial_automation_specs',
  'commercial_checkout_facts',
  'commercial_amount_facts',
  'commercial_page_views',
  'commercial_landings',
  'commercial_assessment_observations',
  'commercial_customers',
  'commercial_subscription_counts',
  'commercial_cost_lines',
  'commercial_renewal_facts',
];

interface OwnedTarget {
  id: string;
  offerId: string;
  target: KpiTarget;
}

export function planScopedCommercialWrite(previous: CommercialState, next: CommercialState): ScopedChange[] {
  const auditInserts = appendedAudit(previous, next);
  const inserts: ScopedChange[] = [];
  const updates: ScopedChange[] = [];
  const deletes: ScopedChange[] = [];

  diff(
    'commercial_offers',
    indexById(previous.offers, 'offer'),
    indexById(next.offers, 'offer'),
    (row) =>
      stable([
        row.id,
        row.offerKey,
        row.name,
        row.category,
        row.acceptance,
        row.deployment,
        row.channelAvailable,
        row.waitlistOnly,
        row.createdAt,
      ]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_price_versions',
    indexById(pricesOf(previous), 'price'),
    indexById(pricesOf(next), 'price'),
    (row) =>
      stable([
        row.id,
        row.offerId,
        row.version,
        row.name,
        row.interval,
        row.billingShape,
        row.packageKeys.join(','),
        row.termMonths,
        row.amountCents,
        row.trialDays,
        row.classification,
        row.effectiveFrom,
        row.effectiveTo,
        row.createdAt,
      ]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_kpi_targets',
    indexById(targetsOf(previous), 'target'),
    indexById(targetsOf(next), 'target'),
    (row) =>
      stable([
        row.id,
        row.offerId,
        row.target.version,
        row.target.label,
        row.target.comparator,
        row.target.low,
        row.target.high,
        row.target.unit,
        row.target.actualSource,
      ]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_partners',
    indexById(previous.partners, 'partner'),
    indexById(next.partners, 'partner'),
    (row) => stable([row.id, row.displayName, row.kind, row.partnership, row.onboarding, row.assignedOfferKey, row.authUserId]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_agreements',
    indexById(previous.agreements, 'agreement'),
    indexById(next.agreements, 'agreement'),
    (row) =>
      stable([
        row.id,
        row.partnerId,
        row.title,
        row.version,
        row.status,
        row.effectiveFrom,
        row.effectiveTo,
        row.body,
        row.createdAt,
      ]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_signoffs',
    indexById(previous.signoffs, 'signoff'),
    indexById(next.signoffs, 'signoff'),
    (row) => stable([row.id, row.agreementVersionId, row.actorId, row.signedAt, row.documentSha256, row.note]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_resources',
    indexById(previous.resources, 'resource'),
    indexById(next.resources, 'resource'),
    (row) => stable([row.id, row.partnerId, row.title, row.kind]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_automation_specs',
    indexById(previous.automations, 'automation'),
    indexById(next.automations, 'automation'),
    (row) => stable([row.id, row.key, row.label, row.idempotencyKey]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_checkout_facts',
    indexById(previous.checkouts, 'checkout'),
    indexById(next.checkouts, 'checkout'),
    (row) =>
      stable([
        row.id,
        row.sessionId,
        row.eventType,
        row.occurredAt,
        row.offerKey,
        row.priceOptionKey,
        row.acquisitionSource,
        row.accessChannel,
        row.placement,
        row.journey,
      ]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_amount_facts',
    indexById(previous.amounts, 'amount'),
    indexById(next.amounts, 'amount'),
    (row) => stable([row.id, row.stripeObjectId, row.checkoutSessionId, row.kind, row.amountCents, row.occurredAt]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_page_views',
    indexById(previous.pageViews, 'page view'),
    indexById(next.pageViews, 'page view'),
    (row) => stable([row.id, row.route, row.occurredAt, row.acquisitionSource, row.accessChannel]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_landings',
    indexById(previous.landings, 'landing'),
    indexById(next.landings, 'landing'),
    (row) =>
      stable([
        row.id,
        row.route,
        row.version,
        row.classification,
        row.publication,
        row.offerKey,
        row.primaryCta,
        row.objective,
        row.waitlistOnly,
      ]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_assessment_observations',
    indexById(previous.assessments, 'assessment'),
    indexById(next.assessments, 'assessment'),
    (row) => stable([row.id, row.occurredAt, row.status, row.questionIndex, row.version]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_customers',
    indexById(previous.customers, 'customer'),
    indexById(next.customers, 'customer'),
    (row) =>
      stable([row.id, row.displayName, row.personStatus, row.entitlementKeys, row.offerInstanceStatus, row.acquisitionSource]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_subscription_counts',
    indexById(previous.subscriptions, 'subscription'),
    indexById(next.subscriptions, 'subscription'),
    (row) => stable([row.id, row.status, row.count, row.source]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_cost_lines',
    indexById(previous.costs, 'cost'),
    indexById(next.costs, 'cost'),
    (row) => stable([row.id, row.kind, row.amountCents, row.source, row.note, row.enteredBy, row.effectiveOn]),
    inserts,
    updates,
    deletes,
  );
  diff(
    'commercial_renewal_facts',
    indexById(previous.renewals, 'renewal'),
    indexById(next.renewals, 'renewal'),
    (row) => stable([row.id, row.offerKey, row.termStartedAt, row.renewed]),
    inserts,
    updates,
    deletes,
  );

  return [
    ...order(inserts, PARENT_FIRST),
    ...order(updates, PARENT_FIRST),
    ...order(deletes, [...PARENT_FIRST].reverse()),
    ...auditInserts,
  ];
}

function appendedAudit(previous: CommercialState, next: CommercialState): ScopedChange[] {
  const before = indexById(previous.audit, 'audit');
  const after = indexById(next.audit, 'audit');
  // Index the map entries. The platform target is ES5 and does not iterate Map.
  const keptIds: string[] = [];
  before.forEach((row, id) => {
    keptIds.push(id);
    const kept = after.get(id);
    if (!kept) {
      throw new Error('Commercial audit history cannot be removed. Nothing was overwritten.');
    }
    if (stable([row.id, row.at, row.actor, row.action, row.detail]) !== stable([kept.id, kept.at, kept.actor, kept.action, kept.detail])) {
      throw new Error('Commercial audit history cannot be rewritten. Nothing was overwritten.');
    }
  });
  const previousIds = new Set(keptIds);
  return next.audit
    .filter((row) => !previousIds.has(row.id))
    .map((row) => ({ table: 'commercial_audit' as const, id: row.id, action: 'insert' as const }));
}

function pricesOf(state: CommercialState): PriceVersion[] {
  const rows: PriceVersion[] = [];
  for (const offer of state.offers) {
    for (const price of offer.prices) {
      if (price.offerId !== offer.id) {
        throw new Error(
          `Commercial price ${price.id || '(blank)'} does not belong to its offer. Nothing was overwritten.`,
        );
      }
      rows.push(price);
    }
  }
  return rows;
}

function targetsOf(state: CommercialState): OwnedTarget[] {
  const rows: OwnedTarget[] = [];
  for (const offer of state.offers) {
    for (const target of offer.targets) {
      rows.push({ id: target.id, offerId: offer.id, target });
    }
  }
  return rows;
}

function indexById<T extends { id: string }>(rows: readonly T[], label: string): Map<string, T> {
  const map = new Map<string, T>();
  for (const row of rows) {
    if (!row?.id) {
      throw new Error(`Commercial ${label} is missing an id. Nothing was overwritten.`);
    }
    if (map.has(row.id)) {
      throw new Error(`Commercial ${label} repeats id ${row.id}. Nothing was overwritten.`);
    }
    map.set(row.id, row);
  }
  return map;
}

function diff<T extends { id: string }>(
  table: ScopedTable,
  previous: Map<string, T>,
  next: Map<string, T>,
  fingerprint: (row: T) => string,
  inserts: ScopedChange[],
  updates: ScopedChange[],
  deletes: ScopedChange[],
): void {
  const previousIds: string[] = [];
  previous.forEach((row, id) => {
    previousIds.push(id);
    const after = next.get(id);
    if (!after) deletes.push({ table, id, action: 'delete' });
    else if (fingerprint(row) !== fingerprint(after)) updates.push({ table, id, action: 'update' });
  });
  const seen = new Set(previousIds);
  const nextIds: string[] = [];
  next.forEach((_row, id) => {
    nextIds.push(id);
  });
  for (let index = 0; index < nextIds.length; index += 1) {
    const id = nextIds[index];
    if (!seen.has(id)) inserts.push({ table, id, action: 'insert' });
  }
}

function order(changes: ScopedChange[], tables: readonly ScopedTable[]): ScopedChange[] {
  return tables.flatMap((table) =>
    changes
      .filter((change) => change.table === table)
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)),
  );
}

function stable(value: unknown): string {
  return JSON.stringify(value);
}
