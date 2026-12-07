import type { CmsCatalogOffer } from '@/lib/commercial/catalogReconciliation';
import { buildMeasuredReport, type CountRow, type MeasuredInputs } from '@/lib/commercial/measuredReport';
import type { PeriodFilter } from '@/lib/commercial/reportingPeriod';
import { queryOperational } from '@/lib/commercial/store/postgresStore';

interface OfferSql {
  offer_key: string;
  name: string;
  is_active: boolean;
  billing_model: string;
  trial_period_days: number | null;
  has_stripe_price: boolean | null;
  has_phase_prices: boolean | null;
}

interface PriceSql {
  price_option_key: string;
  offer_key: string;
  name: string;
  billing_model: string;
  is_active: boolean;
}

interface EntitlementSql {
  offer_key: string;
  entitlement_key: string;
}

interface PageSql {
  slug: string;
  route_path: string;
  status: string;
  primary_offer_key: string;
}

interface GroupSql {
  key: string;
  n: number;
}

interface AmountSql {
  kind: string;
  n: number;
  cents: number;
}

interface RenewalSql {
  stored: number;
  renewed: number;
}

export async function readCmsCatalog(): Promise<CmsCatalogOffer[]> {
  const offers = await queryOperational<OfferSql>(
    `SELECT offer_key, name, is_active, billing_model, trial_period_days,
            presence.has_stripe_price, presence.has_phase_prices
     FROM public.offers
     LEFT JOIN LATERAL public.commercial_offer_price_presence(offers.offer_key) AS presence ON true
     ORDER BY offer_key`,
  );
  const prices = await queryOperational<PriceSql>(
    `SELECT price_option_key, offer_key, name, billing_model, is_active
     FROM public.price_options
     ORDER BY offer_key, sort_order`,
  );
  const entitlements = await queryOperational<EntitlementSql>(
    `SELECT offer_key, entitlement_key
     FROM public.offer_entitlements
     WHERE is_active
     ORDER BY offer_key, entitlement_key`,
  );
  const pages = await queryOperational<PageSql>(
    `SELECT slug, route_path, status, primary_offer_key
     FROM public.start_pages
     ORDER BY slug`,
  );
  const rows: CmsCatalogOffer[] = [];
  for (let index = 0; index < offers.length; index += 1) {
    const offer = offers[index];
    rows.push({
      offerKey: offer.offer_key,
      name: offer.name,
      cmsActive: offer.is_active,
      billingModel: offer.billing_model,
      trialPeriodDays: offer.trial_period_days,
      hasStripePrice: offer.has_stripe_price === true,
      hasPhasePrices: offer.has_phase_prices === true,
      entitlementKeys: entitlements
        .filter((item) => item.offer_key === offer.offer_key)
        .map((item) => item.entitlement_key),
      priceOptions: prices
        .filter((item) => item.offer_key === offer.offer_key)
        .map((item) => ({
          key: item.price_option_key,
          name: item.name,
          billingModel: item.billing_model,
          active: item.is_active,
        })),
      startPages: pages
        .filter((item) => item.primary_offer_key === offer.offer_key)
        .map((item) => ({ slug: item.slug, routePath: item.route_path, status: item.status })),
    });
  }
  return rows;
}

export async function readMeasuredInputs(period: PeriodFilter = {}): Promise<MeasuredInputs> {
  const params = [period.from ?? null, period.to ?? null];
  const checkout = await grouped(
    `SELECT event_type AS key, count(event_type)::int AS n FROM public.checkout_events
     WHERE ${periodPredicate('created_at')} GROUP BY event_type`,
    params,
  );
  const assessments = await grouped(
    `SELECT status AS key, count(status)::int AS n FROM public.assessment_sessions
     WHERE ${periodPredicate('started_at')} GROUP BY status`,
    params,
  );
  const purchases = await grouped(
    `SELECT status AS key, count(status)::int AS n FROM public.stripe_offer_instances
     WHERE ${periodPredicate('created_at')} GROUP BY status`,
    params,
  );
  const peopleEvents = await grouped(
    `SELECT event_type AS key, count(event_type)::int AS n FROM public.people_events
     WHERE ${periodPredicate('created_at')} GROUP BY event_type`,
    params,
  );
  const waitlistPresent = await queryOperational<{ present: boolean }>(
    `SELECT to_regclass('public.waitlist') IS NOT NULL AS present`,
  );
  const waitlist = waitlistPresent[0]?.present
    ? await grouped(
      `SELECT source AS key, count(source)::int AS n FROM public.waitlist
       WHERE ${periodPredicate('created_at')} GROUP BY source`,
      params,
    )
    : null;
  const entitlements = await grouped(
    `SELECT entitlement_key AS key, count(entitlement_key)::int AS n
     FROM public.person_entitlements
     WHERE is_active AND ${periodPredicate('starts_at')}
     GROUP BY entitlement_key`,
    params,
  );
  const amounts = await queryOperational<AmountSql>(
    `SELECT kind, count(id)::int AS n, coalesce(sum(amount_cents), 0)::int AS cents
     FROM public.commercial_amount_facts
     WHERE ${periodPredicate('occurred_at')}
     GROUP BY kind`,
    params,
  );
  const renewals = await queryOperational<RenewalSql>(
    `SELECT count(id)::int AS stored, count(id) FILTER (WHERE renewed)::int AS renewed
     FROM public.commercial_renewal_facts
     WHERE ${periodPredicate('term_started_at')}`,
    params,
  );
  const renewal = renewals[0] ?? { stored: 0, renewed: 0 };
  return {
    queried: true,
    reason: '',
    checkout,
    assessments,
    purchases,
    peopleEvents,
    waitlist,
    entitlements,
    amounts,
    renewalStored: renewal.stored,
    renewalRenewed: renewal.renewed,
  };
}

export async function readMeasuredReport(period: PeriodFilter = {}) {
  const report = buildMeasuredReport(await readMeasuredInputs(period));
  if (period.from || period.to) {
    report.period = `${period.from ?? 'open'} through ${period.to ?? 'open'}. The reporting zone is America/Chicago. Rows outside this range are excluded.`;
  }
  return report;
}

function periodPredicate(column: string): string {
  return `($1::date IS NULL OR (${column} AT TIME ZONE 'America/Chicago')::date >= $1::date)
    AND ($2::date IS NULL OR (${column} AT TIME ZONE 'America/Chicago')::date <= $2::date)`;
}

async function grouped(sql: string, params: Array<string | null> = []): Promise<CountRow[]> {
  const rows = await queryOperational<GroupSql>(sql, params);
  return rows.map((row) => ({ key: row.key, n: row.n }));
}
