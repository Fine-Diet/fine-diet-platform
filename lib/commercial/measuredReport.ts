export type MeasuredState = 'measured' | 'measured_zero' | 'no_records' | 'unavailable' | 'not_instrumented';

export interface MeasuredMetric {
  label: string;
  value: number | null;
  state: MeasuredState;
  source: string;
  writer: string;
  columns: string;
  limitation: string;
}

export interface MeasuredReport {
  queried: boolean;
  period: string;
  metrics: MeasuredMetric[];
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
    peopleMetric(input),
    waitlistMetric(input),
    entitlementMetric(input),
    amountMetric('Stored charges', 'charge', input),
    amountMetric('Stored refunds', 'refund', input),
    renewalMetric(input),
    {
      label: 'Visits',
      value: null,
      state: 'not_instrumented',
      source: 'No public page-view table',
      writer: 'No page-view writer was found in this checkout',
      columns: '',
      limitation: 'commercial_page_views is the commercial workspace store. It is not site traffic. A blank is not zero visits.',
    },
  ];
  return {
    queried: input.queried,
    period: 'All stored rows. The reporting zone is America/Chicago. This pass does not apply a date filter until the query is period-scoped.',
    metrics,
  };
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
    return unavailable(label, source, writer, columns, input.reason);
  }
  const row = rows.find((item) => item.key === key);
  if (!row) {
    return {
      label,
      value: null,
      state: 'no_records',
      source,
      writer,
      columns,
      limitation: `No ${key} rows were grouped. This is not a measured zero.`,
    };
  }
  return {
    label,
    value: row.n,
    state: row.n === 0 ? 'measured_zero' : 'measured',
    source,
    writer,
    columns,
    limitation: 'Count only. No person, email, answer, or payment identifier is selected.',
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
    'Grant path outside this workspace',
    'entitlement_key, is_active',
    input,
    'Counts by entitlement key. Person ids are not selected. This is access held, not revenue.',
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
  if (!input.queried || rows == null) return unavailable(label, source, writer, columns, input.reason);
  if (rows.length === 0) {
    return {
      label,
      value: null,
      state: 'no_records',
      source,
      writer,
      columns,
      limitation: `${limitation} No grouped rows. This is not a measured zero.`,
    };
  }
  let total = 0;
  for (let index = 0; index < rows.length; index += 1) total += rows[index].n;
  return {
    label,
    value: total,
    state: total === 0 ? 'measured_zero' : 'measured',
    source,
    writer,
    columns,
    limitation,
  };
}

function amountMetric(label: string, kind: string, input: MeasuredInputs): MeasuredMetric {
  const source = 'public.commercial_amount_facts';
  const writer = 'Commercial amount ledger. Not inferred from list price or Stripe payloads.';
  if (!input.queried || input.amounts == null) {
    return unavailable(label, source, writer, 'kind, amount_cents', input.reason);
  }
  const row = input.amounts.find((item) => item.kind === kind);
  if (!row) {
    return {
      label,
      value: null,
      state: 'no_records',
      source,
      writer,
      columns: 'kind, amount_cents',
      limitation: 'No stored amount of this kind. stripe_events payloads are not read. This is not a measured zero.',
    };
  }
  return {
    label,
    value: row.cents,
    state: row.cents === 0 ? 'measured_zero' : 'measured',
    source,
    writer,
    columns: 'kind, amount_cents',
    limitation: `${row.n} stored ${kind} row(s). Cents are the stored sum.`,
  };
}

function renewalMetric(input: MeasuredInputs): MeasuredMetric {
  const source = 'public.commercial_renewal_facts';
  const writer = 'Stored renewal facts only';
  if (!input.queried || input.renewalStored == null) {
    return unavailable('Renewal rate', source, writer, 'renewed', input.reason);
  }
  if (input.renewalStored === 0) {
    return {
      label: 'Renewal rate',
      value: null,
      state: 'no_records',
      source,
      writer,
      columns: 'renewed',
      limitation: 'An empty renewal table does not produce a rate.',
    };
  }
  const renewed = input.renewalRenewed ?? 0;
  return {
    label: 'Renewal rate',
    value: renewed / input.renewalStored,
    state: 'measured',
    source,
    writer,
    columns: 'renewed',
    limitation: `${renewed} renewed of ${input.renewalStored} stored facts.`,
  };
}

function unavailable(label: string, source: string, writer: string, columns: string, reason: string): MeasuredMetric {
  return {
    label,
    value: null,
    state: 'unavailable',
    source,
    writer,
    columns,
    limitation: reason,
  };
}
