import { driverTimestamp } from '@/lib/commercial/reportingPeriod';

export type MeasuredState = 'measured' | 'measured_zero' | 'no_records' | 'unavailable' | 'not_instrumented';

export interface MeasuredMetric {
  label: string;
  value: number | null;
  state: MeasuredState;
  source: string;
  writer: string;
  /** System that owns the row. Not a second report. */
  owner: string;
  /** Latest stored timestamp for this source in the filter. Null when unread. */
  freshAt: string | null;
  columns: string;
  limitation: string;
}

export interface SourceGapReport {
  completedWithoutPurchase: number | null;
  purchaseWithoutCompletion: number | null;
  limitation: string;
}

export interface MeasuredReport {
  queried: boolean;
  period: string;
  metrics: MeasuredMetric[];
  gaps: SourceGapReport;
}

export interface CountRow {
  key: string;
  n: number;
}

export interface AmountRow {
  kind: string;
  n: number;
  cents: number;
}

export interface MeasuredInputs {
  queried: boolean;
  reason: string;
  checkout: CountRow[] | null;
  assessments: CountRow[] | null;
  purchases: CountRow[] | null;
  peopleEvents: CountRow[] | null;
  waitlist: CountRow[] | null;
  entitlements: CountRow[] | null;
  amounts: AmountRow[] | null;
  renewalStored: number | null;
  renewalRenewed: number | null;
  acquisitionRecorded?: number | null;
  /** Driver timestamps may still be Date objects. buildMeasuredReport normalizes them. */
  freshness?: Record<string, Date | string | null>;
  gaps?: SourceGapReport;
}

const CHECKOUT_WRITER = 'pages/api/checkout/create.ts and pages/api/webhooks/stripe.ts';
const ASSESSMENT_WRITER = 'pages/api/assessments/session.ts and pages/api/assessments/submit.ts';
const PURCHASE_WRITER = 'pages/api/checkout/create.ts and pages/api/webhooks/stripe.ts';
const PEOPLE_WRITER = 'lib/communications/communicationService.ts';
const WAITLIST_READER = 'pages/api/admin/waitlist-signups.ts';

export function measuredNotQueried(reason: string): MeasuredReport {
  return buildMeasuredReport({
    queried: false,
    reason,
    checkout: null,
    assessments: null,
    purchases: null,
    peopleEvents: null,
    waitlist: null,
    entitlements: null,
    amounts: null,
    renewalStored: null,
    renewalRenewed: null,
  });
}

export function buildMeasuredReport(input: MeasuredInputs): MeasuredReport {
  const metrics: MeasuredMetric[] = [
    countMetric('Checkout started', 'checkout_started', input.checkout, 'public.checkout_events', CHECKOUT_WRITER, 'event_type', input),
    countMetric('Checkout completed', 'checkout_completed', input.checkout, 'public.checkout_events', CHECKOUT_WRITER, 'event_type', input),
    countMetric('Assessment completed', 'completed', input.assessments, 'public.assessment_sessions', ASSESSMENT_WRITER, 'status', input),
    countMetric('Assessment abandoned', 'abandoned', input.assessments, 'public.assessment_sessions', ASSESSMENT_WRITER, 'status', input),
    countMetric('Purchases active', 'active', input.purchases, 'public.stripe_offer_instances', PURCHASE_WRITER, 'status', input),
    countMetric('Purchases pending', 'pending', input.purchases, 'public.stripe_offer_instances', PURCHASE_WRITER, 'status', input),
    peopleMetric(input),
    waitlistMetric(input),
    entitlementMetric(input),
    amountMetric('Stored charges', 'charge', input),
    amountMetric('Stored refunds', 'refund', input),
    renewalMetric(input),
    {
      label: 'Stripe renewal rate',
      value: null,
      state: 'unavailable',
      source: 'public.stripe_offer_instances.paid_through',
      writer: 'pages/api/webhooks/stripe.ts',
      owner: 'Stripe access writer',
      freshAt: fresh(input, 'purchases'),
      columns: 'paid_through',
      limitation: 'paid_through is access expiry. It is not a renewal rate and it is not copied into Affiliate Payout. A blank is not zero.',
    },
    acquisitionMetric(input),
    {
      label: 'Visits',
      value: null,
      state: 'not_instrumented',
      source: 'No public page-view table',
      writer: 'No page-view writer was found in this checkout',
      owner: 'No visit owner',
      freshAt: null,
      columns: '',
      limitation: 'commercial_page_views is the commercial workspace store. It is not site traffic. A blank is not zero visits.',
    },
  ];
  return {
    queried: input.queried,
    period: 'All stored rows. The reporting zone is America/Chicago. This pass does not apply a date filter until the query is period-scoped.',
    metrics,
    gaps: input.gaps ?? {
      completedWithoutPurchase: null,
      purchaseWithoutCompletion: null,
      limitation: input.queried
        ? 'Source gaps were not supplied.'
        : 'The source tables were not queried. Missing transactions were not treated as zero.',
    },
  };
}

function fresh(input: MeasuredInputs, key: string): string | null {
  return driverTimestamp(input.freshness?.[key] ?? null);
}

function owned(
  metric: Omit<MeasuredMetric, 'owner' | 'freshAt'>,
  owner: string,
  freshAt: string | null,
): MeasuredMetric {
  return { ...metric, owner, freshAt };
}

function countMetric(
  label: string,
  key: string,
  rows: CountRow[] | null,
  source: string,
  writer: string,
  columns: string,
  input: MeasuredInputs,
): MeasuredMetric {
  if (!input.queried || rows == null) {
    return unavailable(label, source, writer, columns, input.reason, ownerFor(source), fresh(input, freshnessKey(source)));
  }
  const row = rows.find((item) => item.key === key);
  if (!row) {
    return stamp({
      label,
      value: null,
      state: 'no_records',
      source,
      writer,
      columns,
      limitation: `No ${key} rows were grouped. This is not a measured zero.`,
    }, input);
  }
  return owned({
    label,
    value: row.n,
    state: row.n === 0 ? 'measured_zero' : 'measured',
    source,
    writer,
    columns,
    limitation: 'Count only. No person, email, answer, or payment identifier is selected.',
  }, ownerFor(source), fresh(input, freshnessKey(source)));
}

function ownerFor(source: string): string {
  if (source === 'public.checkout_events') return 'Checkout and Stripe webhook writers';
  if (source === 'public.assessment_sessions') return 'Assessment session writer';
  if (source === 'public.stripe_offer_instances') return 'Purchase writer';
  if (source === 'public.person_entitlements') return 'Entitlement grant writer';
  if (source === 'public.commercial_amount_facts') return 'Commercial amount ledger';
  if (source === 'public.commercial_renewal_facts') return 'Commercial renewal facts';
  if (source === 'public.people_events') return 'Communications writer';
  if (source === 'public.waitlist') return 'Waitlist reader';
  return source;
}

function freshnessKey(source: string): string {
  if (source === 'public.checkout_events') return 'checkout';
  if (source === 'public.assessment_sessions') return 'assessments';
  if (source === 'public.stripe_offer_instances') return 'purchases';
  if (source === 'public.person_entitlements') return 'entitlements';
  if (source === 'public.commercial_amount_facts') return 'amounts';
  if (source === 'public.commercial_renewal_facts') return 'renewals';
  if (source === 'public.people_events') return 'people';
  if (source === 'public.waitlist') return 'waitlist';
  return source;
}

function acquisitionMetric(input: MeasuredInputs): MeasuredMetric {
  const source = 'public.checkout_events';
  const writer = CHECKOUT_WRITER;
  const owner = 'Checkout writer. Not Affiliate Payout.';
  if (!input.queried || input.acquisitionRecorded == null) {
    return unavailable('Acquisition recorded', source, writer, 'source', input.reason, owner, fresh(input, 'checkout'));
  }
  if (input.acquisitionRecorded === 0) {
    return {
      label: 'Acquisition recorded',
      value: null,
      state: 'no_records',
      source,
      writer,
      owner,
      freshAt: fresh(input, 'checkout'),
      columns: 'source',
      limitation: 'No checkout event in this filter stored an acquisition source. This is not a measured zero and it is not a partner attribution.',
    };
  }
  return {
    label: 'Acquisition recorded',
    value: input.acquisitionRecorded,
    state: 'measured',
    source,
    writer,
    owner,
    freshAt: fresh(input, 'checkout'),
    columns: 'source',
    limitation: 'Checkout events with a source. The source is acquisition, not a partner id. Affiliate Payout still owns qualification, the ledger, and disbursement.',
  };
}

function peopleMetric(input: MeasuredInputs): MeasuredMetric {
  return sumMetric(
    'Communications events',
    input.peopleEvents,
    'public.people_events',
    PEOPLE_WRITER,
    'event_type, created_at',
    input,
    'These are communications events. They are not visits, trials, or purchases.',
  );
}

function waitlistMetric(input: MeasuredInputs): MeasuredMetric {
  if (input.queried && input.waitlist == null) {
    return {
      label: 'Waitlist rows',
      value: null,
      state: 'unavailable',
      source: 'public.waitlist',
      writer: WAITLIST_READER,
      owner: ownerFor('public.waitlist'),
      freshAt: fresh(input, 'waitlist'),
      columns: 'source, created_at',
      limitation:
        'public.waitlist is not installed. This checkout has no canonical waitlist migration. The admin reader cannot be queried. This is not a measured zero.',
    };
  }
  return sumMetric(
    'Waitlist rows',
    input.waitlist,
    'public.waitlist',
    WAITLIST_READER,
    'source, created_at',
    input,
    'The admin page reads this table. An insert writer was not found in this checkout. Email and name are not selected.',
  );
}

function entitlementMetric(input: MeasuredInputs): MeasuredMetric {
  return sumMetric(
    'Active entitlement rows',
    input.entitlements,
    'public.person_entitlements',
    'lib/access/offerGrantService.ts and pages/api/webhooks/stripe.ts',
    'entitlement_key, is_active',
    input,
    'Counts by entitlement key. Person ids are not selected. This is access held, not revenue, and it is not an Affiliate Payout row.',
  );
}

function sumMetric(
  label: string,
  rows: CountRow[] | null,
  source: string,
  writer: string,
  columns: string,
  input: MeasuredInputs,
  limitation: string,
): MeasuredMetric {
  if (!input.queried || rows == null) {
    return unavailable(label, source, writer, columns, input.reason, ownerFor(source), fresh(input, freshnessKey(source)));
  }
  if (rows.length === 0) {
    return stamp({
      label,
      value: null,
      state: 'no_records',
      source,
      writer,
      columns,
      limitation: `${limitation} No grouped rows. This is not a measured zero.`,
    }, input);
  }
  let total = 0;
  for (let index = 0; index < rows.length; index += 1) total += rows[index].n;
  return stamp({
    label,
    value: total,
    state: total === 0 ? 'measured_zero' : 'measured',
    source,
    writer,
    columns,
    limitation,
  }, input);
}

function amountMetric(label: string, kind: string, input: MeasuredInputs): MeasuredMetric {
  const source = 'public.commercial_amount_facts';
  const writer = 'Commercial amount ledger. Not inferred from list price or Stripe payloads.';
  if (!input.queried || input.amounts == null) {
    return unavailable(label, source, writer, 'kind, amount_cents', input.reason, ownerFor(source), fresh(input, 'amounts'));
  }
  const row = input.amounts.find((item) => item.kind === kind);
  if (!row) {
    return stamp({
      label,
      value: null,
      state: 'no_records',
      source,
      writer,
      columns: 'kind, amount_cents',
      limitation: 'No stored amount of this kind. stripe_events payloads are not read. This is not a measured zero.',
    }, input);
  }
  return stamp({
    label,
    value: row.cents,
    state: row.cents === 0 ? 'measured_zero' : 'measured',
    source,
    writer,
    columns: 'kind, amount_cents',
    limitation: `${row.n} stored ${kind} row(s). Cents are the stored sum.`,
  }, input);
}

function renewalMetric(input: MeasuredInputs): MeasuredMetric {
  const source = 'public.commercial_renewal_facts';
  const writer = 'Stored renewal facts only. Not the Stripe webhook and not Affiliate Payout.';
  if (!input.queried || input.renewalStored == null) {
    return unavailable('Renewal rate', source, writer, 'renewed', input.reason, ownerFor(source), fresh(input, 'renewals'));
  }
  if (input.renewalStored === 0) {
    return stamp({
      label: 'Renewal rate',
      value: null,
      state: 'no_records',
      source,
      writer,
      columns: 'renewed',
      limitation: 'An empty renewal table does not produce a rate. Stripe paid_through is not substituted.',
    }, input);
  }
  const renewed = input.renewalRenewed ?? 0;
  return stamp({
    label: 'Renewal rate',
    value: renewed / input.renewalStored,
    state: 'measured',
    source,
    writer,
    columns: 'renewed',
    limitation: `${renewed} renewed of ${input.renewalStored} stored facts. This rate is not an Affiliate Payout result.`,
  }, input);
}

function stamp(
  metric: Omit<MeasuredMetric, 'owner' | 'freshAt'>,
  input: MeasuredInputs,
): MeasuredMetric {
  return owned(metric, ownerFor(metric.source), fresh(input, freshnessKey(metric.source)));
}

function unavailable(
  label: string,
  source: string,
  writer: string,
  columns: string,
  reason: string,
  owner = ownerFor(source),
  freshAt: string | null = null,
): MeasuredMetric {
  return {
    label,
    value: null,
    state: 'unavailable',
    source,
    writer,
    owner,
    freshAt,
    columns,
    limitation: reason,
  };
}
