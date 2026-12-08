/**
 * Staging-only proof that the checkout, purchase, assessment, and entitlement
 * writers reach the existing measured report. It refuses every host except
 * kifelefcrypszqmelokc. It does not call Stripe, send a message, activate a
 * price, or write a commercial fact by hand.
 */
import { readFileSync } from 'fs';
import path from 'path';

const STAGING_HOST = 'kifelefcrypszqmelokc.supabase.co';
const STARTED = 'fd_operational_accept_started';
const COMPLETED_WITHOUT_PURCHASE = 'cs_operational_accept';
const PURCHASE_WITHOUT_COMPLETION = 'cs_operational_purchase';
const ASSESSMENT_SESSION = 'fd_operational_accept_assessment';
const SOURCE = 'operational-accept';
const PERSON_EMAIL = 'operational-accept@example.com';
const ENTITLEMENT_NOTE = 'operational-source-proof';

function loadEnv(file: string): void {
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

function assertStaging(): void {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  if (raw.includes('tssvlflebugqhtogqdfs')) {
    throw new Error('Refusing production.');
  }
  let host = '';
  try {
    host = new URL(raw).host;
  } catch {
    throw new Error('Refusing an unreadable Supabase URL.');
  }
  if (host !== STAGING_HOST) throw new Error(`Refusing host ${host}.`);
  const sql = process.env.SUPABASE_DB_URL ?? '';
  if (sql.includes('tssvlflebugqhtogqdfs')) throw new Error('Refusing production SQL.');
  if (!sql.includes('kifelefcrypszqmelokc')) throw new Error('Refusing a SQL target outside staging.');
  process.env.COMMERCIAL_PERSISTENCE = 'fine_diet';
}

loadEnv(path.join(process.cwd(), '.env.local'));
assertStaging();

async function main(): Promise<void> {
  const { supabaseAdmin } = await import('../../lib/supabaseServerClient');
  const { writeCheckoutEvent, writePendingPurchase } = await import('../../lib/commercial/sourceEventWrite');
  const { upsertAssessmentSession } = await import('../../pages/api/assessments/session');
  const { insertAssessmentEventsAcceptingEitherShape } = await import('../../lib/commercial/assessmentEvents');
  const { grantOfferToPerson, NoActiveEntitlementMappingsError } = await import('../../lib/access/offerGrantService');
  const { readMeasuredReport } = await import('../../lib/commercial/cmsCatalogRead');
  const { queryOperational, closeCommercialPostgresPool } = await import('../../lib/commercial/store/postgresStore');

  const existingCheckout = await supabaseAdmin.from('checkout_events').select('offer_key').eq('session_id', STARTED).limit(1);
  if (existingCheckout.error) throw new Error(`Checkout read failed: ${existingCheckout.error.message}`);
  let offerKey = existingCheckout.data?.[0]?.offer_key ?? null;
  if (!offerKey) {
    const offers = await supabaseAdmin.from('offers').select('offer_key').in('offer_key', ['integrative-care', 'seasonal-programs', 'nutrition-os']);
    if (offers.error) throw new Error(`Offer read failed: ${offers.error.message}`);
    const keys = (offers.data ?? []).map((row) => row.offer_key);
    offerKey = ['integrative-care', 'seasonal-programs', 'nutrition-os'].find((key) => keys.includes(key)) ?? null;
  }
  if (!offerKey) throw new Error('Staging has no usable public offer. No purchase was written.');

  const people = await supabaseAdmin.from('people').select('id').eq('email', PERSON_EMAIL).limit(1);
  if (people.error) throw new Error(`Person read failed: ${people.error.message}`);
  let personId = people.data?.[0]?.id ?? null;
  let personCreated = false;
  if (!personId) {
    const inserted = await supabaseAdmin.from('people').insert({
      email: PERSON_EMAIL,
      status: 'marketing_only',
      email_marketing_opt_in: false,
      sms_marketing_opt_in: false,
      primary_source: SOURCE,
    }).select('id').single();
    if (inserted.error || !inserted.data?.id) {
      throw new Error(`Synthetic person was not stored: ${inserted.error?.message ?? 'no id'}`);
    }
    personId = inserted.data.id;
    personCreated = true;
  }

  async function checkoutExists(column: 'session_id' | 'stripe_checkout_session_id', value: string): Promise<boolean> {
    const found = await supabaseAdmin.from('checkout_events').select('id').eq(column, value).limit(1);
    if (found.error) throw new Error(`Checkout read failed: ${found.error.message}`);
    return (found.data ?? []).length > 0;
  }

  const writes: Record<string, string> = {};
  if (await checkoutExists('session_id', STARTED)) {
    writes.checkoutStarted = 'already present';
  } else {
    await writeCheckoutEvent({
      event_type: 'checkout_started',
      person_id: null,
      offer_key: offerKey,
      placement: '/start/operational-accept',
      source: SOURCE,
      session_id: STARTED,
    }, async (row) => {
      const { error } = await supabaseAdmin.from('checkout_events').insert(row);
      return error;
    });
    writes.checkoutStarted = 'inserted';
  }

  if (await checkoutExists('stripe_checkout_session_id', COMPLETED_WITHOUT_PURCHASE)) {
    writes.checkoutCompletedWithoutPurchase = 'already present';
  } else {
    await writeCheckoutEvent({
      event_type: 'checkout_completed',
      person_id: null,
      offer_key: offerKey,
      placement: '/start/operational-accept',
      source: SOURCE,
      session_id: 'fd_operational_accept_completed',
      stripe_checkout_session_id: COMPLETED_WITHOUT_PURCHASE,
    }, async (row) => {
      const { error } = await supabaseAdmin.from('checkout_events').insert(row);
      return error;
    });
    writes.checkoutCompletedWithoutPurchase = 'inserted';
  }

  const purchase = await supabaseAdmin
    .from('stripe_offer_instances')
    .select('id')
    .eq('stripe_checkout_session_id', PURCHASE_WITHOUT_COMPLETION)
    .limit(1);
  if (purchase.error) throw new Error(`Purchase read failed: ${purchase.error.message}`);
  if ((purchase.data ?? []).length > 0) {
    writes.purchaseWithoutCompletion = 'already present';
  } else {
    await writePendingPurchase({
      person_id: personId,
      offer_key: offerKey,
      price_option_key: null,
      stripe_customer_id: 'cus_operational_accept',
      stripe_checkout_session_id: PURCHASE_WITHOUT_COMPLETION,
      status: 'pending',
    }, async (row) => {
      const { data, error } = await supabaseAdmin.from('stripe_offer_instances').insert(row).select('id').single();
      return { id: data?.id ?? null, error };
    });
    writes.purchaseWithoutCompletion = 'inserted';
  }

  const session = await upsertAssessmentSession({
    assessmentType: 'operational-accept',
    assessmentVersion: 1,
    sessionId: ASSESSMENT_SESSION,
    status: 'completed',
    lastQuestionIndex: 0,
  });
  writes.assessmentSession = session.ok ? 'upserted' : session.message;

  const priorEvents = await supabaseAdmin
    .from('assessment_events')
    .select('id')
    .eq('session_id', ASSESSMENT_SESSION)
    .limit(1);
  if (priorEvents.error) {
    writes.assessmentAnalytics = `unread: ${priorEvents.error.message}`;
  } else if ((priorEvents.data ?? []).length > 0) {
    writes.assessmentAnalytics = 'already present';
  } else {
    const analytics = await insertAssessmentEventsAcceptingEitherShape(async (rows) => {
      const { error, count } = await supabaseAdmin.from('assessment_events').insert(rows, { count: 'exact' });
      return { error, count: count ?? undefined };
    }, [{
      assessmentType: 'operational-accept',
      assessmentVersion: 1,
      sessionId: ASSESSMENT_SESSION,
      eventType: 'operational_accept',
      metadata: { proof: SOURCE },
    }]);
    writes.assessmentAnalytics = analytics.ok ? `inserted ${analytics.inserted}` : analytics.message;
  }

  const priorGrant = await supabaseAdmin
    .from('person_entitlements')
    .select('id')
    .eq('person_id', personId)
    .eq('note', ENTITLEMENT_NOTE)
    .limit(1);
  if (priorGrant.error) {
    writes.entitlement = `unread: ${priorGrant.error.message}`;
  } else if ((priorGrant.data ?? []).length > 0) {
    writes.entitlement = 'already present';
  } else {
    try {
      const granted = await grantOfferToPerson({
        personId,
        offerKey,
        note: ENTITLEMENT_NOTE,
      });
      writes.entitlement = `granted ${granted.granted.length}, skipped ${granted.skipped}, assignment ${granted.assignment_action ?? 'none'}`;
    } catch (error) {
      if (error instanceof NoActiveEntitlementMappingsError) {
        writes.entitlement = error.message;
      } else {
        writes.entitlement = error instanceof Error ? error.message : 'grant failed';
      }
    }
  }

  const identity = await queryOperational<{ current_user: string; current_database: string }>(
    'SELECT current_user, current_database()',
  );
  const probes: Array<{ kind: string; sql: string; params: string[] }> = [
    { kind: 'started', sql: `SELECT count(event_type)::int AS n FROM public.checkout_events WHERE source = $1 AND event_type = 'checkout_started'`, params: [SOURCE] },
    { kind: 'completed_without_purchase', sql: `SELECT count(event_type)::int AS n FROM public.checkout_events WHERE stripe_checkout_session_id = $1 AND event_type = 'checkout_completed'`, params: [COMPLETED_WITHOUT_PURCHASE] },
    { kind: 'purchase_without_completion', sql: `SELECT count(status)::int AS n FROM public.stripe_offer_instances WHERE stripe_checkout_session_id = $1 AND status = 'pending'`, params: [PURCHASE_WITHOUT_COMPLETION] },
    { kind: 'completed_has_purchase', sql: `SELECT count(status)::int AS n FROM public.stripe_offer_instances WHERE stripe_checkout_session_id = $1`, params: [COMPLETED_WITHOUT_PURCHASE] },
    { kind: 'purchase_has_completion', sql: `SELECT count(event_type)::int AS n FROM public.checkout_events WHERE stripe_checkout_session_id = $1 AND event_type = 'checkout_completed'`, params: [PURCHASE_WITHOUT_COMPLETION] },
    { kind: 'assessment', sql: `SELECT count(status)::int AS n FROM public.assessment_sessions WHERE assessment_type = 'operational-accept'`, params: [] },
  ];
  const proofRows: Array<{ kind: string; n: number | null; error?: string }> = [];
  for (let index = 0; index < probes.length; index += 1) {
    const probe = probes[index];
    try {
      const rows = await queryOperational<{ n: number }>(probe.sql, probe.params);
      proofRows.push({ kind: probe.kind, n: rows[0]?.n ?? null });
    } catch (error) {
      proofRows.push({ kind: probe.kind, n: null, error: error instanceof Error ? error.message : 'unread' });
    }
  }
  let reportError: string | null = null;
  let report: Awaited<ReturnType<typeof readMeasuredReport>> | null = null;
  try {
    report = await readMeasuredReport({ from: '2026-12-01', to: '2026-12-08' });
  } catch (error) {
    reportError = error instanceof Error ? error.message : 'measured report unread';
  }
  const byLabel = (label: string) => report?.metrics.find((metric) => metric.label === label) ?? null;
  const owned = ['Checkout started', 'Checkout completed', 'Purchases pending', 'Purchases active', 'Assessment completed', 'Active entitlement rows', 'Acquisition recorded', 'Renewal rate', 'Stripe renewal rate'];
  const metrics = owned.map((label) => {
    const metric = byLabel(label);
    return metric
      ? {
        label: metric.label,
        value: metric.value,
        state: metric.state,
        owner: metric.owner,
        freshAt: metric.freshAt,
        source: metric.source,
        writer: metric.writer,
      }
      : { label, value: null, state: 'missing', owner: '', freshAt: null, source: '', writer: '' };
  });

  const grantRows = await supabaseAdmin
    .from('person_entitlements')
    .select('entitlement_key, source, source_ref')
    .eq('note', ENTITLEMENT_NOTE)
    .limit(10);
  const storedOffer = await supabaseAdmin.from('checkout_events').select('offer_key').eq('session_id', STARTED).limit(1);
  const summary = {
    projectRef: 'kifelefcrypszqmelokc',
    sqlRole: identity[0]?.current_user ?? 'unread',
    database: identity[0]?.current_database ?? 'unread',
    offerKey,
    storedOfferKey: storedOffer.data?.[0]?.offer_key ?? null,
    entitlementRows: (grantRows.data ?? []).map((row) => ({
      entitlementKey: row.entitlement_key,
      source: row.source,
      sourceRef: row.source_ref,
    })),
    entitlementRead: grantRows.error?.message ?? null,
    personCreated,
    personEmail: PERSON_EMAIL,
    writes,
    runtimeRows: proofRows,
    gaps: report?.gaps ?? null,
    period: report?.period ?? null,
    reportError,
    metrics,
    stripeCalled: false,
    priceActivated: false,
    commercialFactsHandInserted: false,
  };
  process.stdout.write(`${JSON.stringify(summary)}\n`);
  await closeCommercialPostgresPool();
}

main().catch(async (error: unknown) => {
  const message = error instanceof Error ? error.message : 'proof failed';
  process.stderr.write(`${message}\n`);
  try {
    const { closeCommercialPostgresPool } = await import('../../lib/commercial/store/postgresStore');
    await closeCommercialPostgresPool();
  } catch {
    // The pool may not have opened.
  }
  process.exit(1);
});
