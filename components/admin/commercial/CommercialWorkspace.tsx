import Link from 'next/link';
import { useRouter } from 'next/router';
import { FormEvent, type ReactNode, useState } from 'react';

import type { OperationalView } from '@/lib/commercial/operationalView';
import { campaignLabel } from '@/lib/marketing/campaigns';
import {
  CLOUDFLARE_ZONE_VISITORS_URL,
  ZONE_TRAFFIC_LABEL,
  ZONE_TRAFFIC_NOTE,
} from '@/components/admin/commercial/zoneTrafficLink';

function formatRatio(value: number | null): string {
  if (value == null) return '—';
  return `${Math.round(value * 1000) / 10}%`;
}

function moneyOrCount(row: { topic: string; state?: string; value: number | null }): string {
  if (row.state === 'no_records') return 'No records';
  if (row.value == null) return 'Unavailable';
  if (/cash|charge|refund|dispute|processing|delivery|practitioner|contribution/i.test(row.topic)) {
    return formatCents(row.value);
  }
  if (/completion|rate|conversion/i.test(row.topic)) return formatRatio(row.value);
  return String(row.value);
}

function formatCents(cents: number | null): string {
  if (cents == null) return '—';
  return `$${(cents / 100).toFixed(2)}`;
}

export type CommercialSection =
  | 'overview'
  | 'pricing'
  | 'traffic'
  | 'landings'
  | 'assessments'
  | 'sales'
  | 'financial'
  | 'affiliates'
  | 'agreements'
  | 'targets';

const NAV: Array<{ href: string; label: string; section: CommercialSection }> = [
  { href: '/admin/commercial', label: 'Overview', section: 'overview' },
  { href: '/admin/commercial/pricing', label: 'Pricing & offers', section: 'pricing' },
  { href: '/admin/commercial/traffic', label: 'Traffic & conversion', section: 'traffic' },
  { href: '/admin/commercial/landing-pages', label: 'Landing pages', section: 'landings' },
  { href: '/admin/commercial/assessments', label: 'Assessments', section: 'assessments' },
  { href: '/admin/commercial/sales', label: 'Sales & customers', section: 'sales' },
  { href: '/admin/commercial/financial', label: 'Financial performance', section: 'financial' },
  { href: '/admin/commercial/affiliates', label: 'Affiliates & partnerships', section: 'affiliates' },
  { href: '/admin/commercial/agreements', label: 'Agreements', section: 'agreements' },
  { href: '/admin/commercial/targets', label: 'Targets & planning', section: 'targets' },
];

export function AccessDenied() {
  return (
    <main className="min-h-screen bg-brand-50 px-6 py-16 text-brand-900">
      <h1 className="text-3xl font-semibold">Commercial workspace</h1>
      <p className="mt-3 max-w-xl text-brand-700">
        This workspace is limited to admins. Editors keep the rest of the CMS and do not see commercial finance or partner records.
      </p>
      <Link href="/admin" className="mt-6 inline-block text-sm font-medium underline">
        Back to admin
      </Link>
    </main>
  );
}

export function CommercialWorkspace({
  section,
  view,
  email,
  trafficSupplement,
}: {
  section: CommercialSection;
  view: OperationalView;
  email: string;
  trafficSupplement?: ReactNode;
}) {
  return (
    <div className="min-h-screen bg-brand-50 text-brand-900 lg:grid lg:grid-cols-[240px_1fr]">
      <aside className="bg-brand-900 text-brand-50 px-4 py-6">
        <p className="font-serif text-xl">Fine Diet</p>
        <p className="mt-1 text-xs uppercase tracking-wide text-accent-300">Commercial</p>
        <nav className="mt-6 space-y-1">
          {NAV.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`block rounded-md px-3 py-2 text-sm ${
                item.section === section ? 'bg-brand-700 text-white' : 'text-brand-100 hover:bg-brand-800'
              }`}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <Link href="/admin" className="mt-8 block text-xs text-accent-300 underline">
          CMS hub
        </Link>
      </aside>
      <div className="px-4 py-6 sm:px-8">
        <div className="mb-4 rounded-md bg-neutral-900 px-4 py-3 text-sm text-brand-50">{view.banner}</div>
        <div className="mb-6 flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-wide text-accent-700">Admin · {view.reportingZone}</p>
            <h1 className="text-3xl font-semibold">{NAV.find((item) => item.section === section)?.label}</h1>
          </div>
          <p className="text-sm text-brand-700">{email}</p>
        </div>
        <PeriodFilter offers={view.perOffer.map((offer) => ({ offerKey: offer.offerKey, name: offer.name }))} />
        {section === 'overview' && <Overview view={view} />}
        {section === 'pricing' && <Pricing view={view} />}
        {section === 'traffic' && <>{trafficSupplement}<Traffic view={view} /></>}
        {section === 'landings' && <Landings view={view} />}
        {section === 'assessments' && <Assessments view={view} />}
        {section === 'sales' && <Sales view={view} />}
        {section === 'financial' && <Financial view={view} />}
        {section === 'affiliates' && <Affiliates view={view} />}
        {section === 'agreements' && <Agreements view={view} />}
        {section === 'targets' && <Targets view={view} />}
      </div>
    </div>
  );
}

function PeriodFilter({ offers }: { offers: Array<{ offerKey: string; name: string }> }) {
  const router = useRouter();
  return (
    <form method="get" className="mb-6 flex flex-wrap items-end gap-3 text-sm">
      <label>
        From
        <input name="from" type="date" defaultValue={typeof router.query.from === 'string' ? router.query.from : ''} className="mt-1 block rounded-md border border-brand-100 bg-white px-2 py-1" />
      </label>
      <label>
        To
        <input name="to" type="date" defaultValue={typeof router.query.to === 'string' ? router.query.to : ''} className="mt-1 block rounded-md border border-brand-100 bg-white px-2 py-1" />
      </label>
      <label>
        Source
        <select name="source" defaultValue={typeof router.query.source === 'string' ? router.query.source : ''} className="mt-1 block rounded-md border border-brand-100 bg-white px-2 py-1">
          <option value="">All sources</option>
          {['organic', 'direct', 'email', 'social', 'affiliate', 'unknown'].map((source) => (
            <option key={source} value={source}>{source}</option>
          ))}
        </select>
      </label>
      <label>
        Channel
        <select name="channel" defaultValue={typeof router.query.channel === 'string' ? router.query.channel : ''} className="mt-1 block rounded-md border border-brand-100 bg-white px-2 py-1">
          <option value="">All channels</option>
          {['web', 'native', 'ai_agent', 'unknown'].map((channel) => (
            <option key={channel} value={channel}>{channel}</option>
          ))}
        </select>
      </label>
      <label>
        Offer
        <select name="offerKey" defaultValue={typeof router.query.offerKey === 'string' ? router.query.offerKey : ''} className="mt-1 block rounded-md border border-brand-100 bg-white px-2 py-1">
          <option value="">All offers</option>
          {offers.map((offer) => (
            <option key={offer.offerKey} value={offer.offerKey}>{offer.name}</option>
          ))}
        </select>
      </label>
      <button type="submit" className="rounded-md bg-brand-900 px-3 py-2 text-brand-50">Apply period</button>
    </form>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-[14px] border border-[#d8d3c6] bg-[#fffcf6] p-4">
      <h2 className="text-lg font-semibold">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

function MetricGrid({ items }: { items: OperationalView['overview'] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="rounded-[14px] border border-[#d8d3c6] bg-[#fffcf6] p-4">
          <p className="text-xs uppercase tracking-wide text-accent-700">{item.label}</p>
          <p className="mt-2 text-2xl font-semibold">{item.meaning === 'blank' ? 'Blank' : item.display}</p>
          <p className="mt-2 text-xs text-brand-700">{item.source}</p>
        </div>
      ))}
    </div>
  );
}

function Overview({ view }: { view: OperationalView }) {
  const live = view.offers.filter((offer) => offer.live === 'live').length;
  return (
    <div className="space-y-4">
      <MetricGrid items={view.overview} />
      {view.trafficSource === 'measured' ? (
        <Card title={`First-touch funnel (${view.marketing.windowDays}-day window)`}>
          <MarketingStateNote marketing={view.marketing} />
          <div className="mt-3">
            <SimpleTable
              headers={['Step', 'Mature journeys', 'Rate of mature cohort']}
              rows={[
                ['Journeys started', count(view.marketing.cohort.mature), '—'],
                ['Assessment completed', outcomeCount(view.marketing, view.marketing.cohort.matureOutcomes?.assessmentCompleted), rate(view.marketing.cohort.rates.assessmentCompleted)],
                ['Attributed checkout started', outcomeCount(view.marketing, view.marketing.cohort.matureOutcomes?.checkoutStarted), rate(view.marketing.cohort.rates.checkoutStarted)],
                ['Attributed checkout completed', outcomeCount(view.marketing, view.marketing.cohort.matureOutcomes?.checkoutCompleted), rate(view.marketing.cohort.rates.checkoutCompleted)],
                ['Verified first payment', outcomeCount(view.marketing, view.marketing.cohort.matureOutcomes?.paidVerified), 'Unavailable'],
              ]}
            />
          </div>
          <p className="mt-2 text-xs text-brand-700">Attributed rows count first-touch journeys. The checkout cards above count checkout_events in the period. Those are different counts. {view.marketing.paymentObservation === 'partial' && 'Verified payment counts reflect partial observation. '}Paid conversion rates are unavailable because full cohort payment coverage has not been established. {count(view.marketing.cohort.immature)} journeys are still inside their window and are not in any rate.</p>
        </Card>
      ) : (
      <Card title="Funnel (fixture)">
        <SimpleTable
          headers={['Step', 'Count', 'Rate from previous']}
          rows={view.funnel.map((step) => [
            step.step,
            step.meaning === 'unavailable' || step.count == null ? 'Unavailable' : step.count,
            step.rate == null ? 'Unavailable' : formatRatio(step.rate),
          ])}
        />
        <p className="mt-2 text-xs text-brand-700">Completion rate is completed divided by started. It is not a visitor conversion rate. Collected cash stays unavailable until every completed session has a stored charge.</p>
      </Card>
      )}
      <Card title="Commercial intelligence">
        <p className="mb-2 text-sm">{view.intelligence.periodLabel}</p>
        <SimpleTable
          headers={['Topic', 'State', 'Value', 'Scope']}
          rows={view.intelligence.rows.map((row) => [
            row.topic,
            row.state,
            moneyOrCount(row),
            row.scope,
          ])}
        />
        <p className="mt-2 text-xs text-brand-700">{view.intelligence.partnerAttributionReason}</p>
        {view.trafficSource === 'measured' && (
          <p className="mt-2 text-xs text-brand-700">Checkout started and Checkout completed are total checkout_events activity, the same counts as the cards above. Attributed rows are first-touch journeys. Verified paid conversion stays unavailable.</p>
        )}
      </Card>
      <Card title="Offer reports">
        <SimpleTable
          headers={['Offer', 'Started', 'Completed', 'Completion', 'Collected', 'Refunds', 'Disputes', 'Renewal', 'Contribution']}
          rows={view.intelligence.offers.map((offer) => [
            offer.name,
            offer.started == null ? 'No records' : offer.started,
            offer.completed == null ? 'No records' : offer.completed,
            offer.completionRatio == null ? 'Unavailable' : formatRatio(offer.completionRatio),
            formatCents(offer.collectedCashCents),
            offer.refundCents == null ? 'Unavailable' : formatCents(offer.refundCents),
            offer.disputeCents == null ? 'Unavailable' : formatCents(offer.disputeCents),
            offer.renewalRate == null ? 'Unavailable' : formatRatio(offer.renewalRate),
            'Unavailable',
          ])}
        />
        <p className="mt-2 text-xs text-brand-700">Offer contribution stays unavailable. Costs are company-level and are not split across offers.</p>
      </Card>
      {view.trafficSource === 'measured' ? (
        <Card title="Consented traffic trend">
          {view.marketing.activity.byDay.length === 0 ? (
            <p className="text-sm">No consented visit is stored in this period. This is not zero traffic.</p>
          ) : (
            <SimpleTable
              headers={['Day (America/Chicago)', 'Page views', 'Sessions']}
              rows={view.marketing.activity.byDay.map((row) => [row.day, row.pageViews, row.sessions])}
            />
          )}
          <p className="mt-2 text-xs text-brand-700">Only days with a stored row are listed. Empty days are not filled in.</p>
        </Card>
      ) : (
      <Card title="Checkout trend (fixture)">
        {view.traffic.trend.length === 0 ? (
          <p className="text-sm">Unavailable. No checkout events are stored in this period.</p>
        ) : (
          <SimpleTable
            headers={['Day (America/Chicago)', 'Started', 'Completed']}
            rows={view.traffic.trend.map((row) => [row.day, row.started, row.completed])}
          />
        )}
        <p className="mt-2 text-xs text-brand-700">Only days with a stored checkout event are listed. Empty days are not filled in.</p>
      </Card>
      )}
      <Card title="Offer drill-down">
        <SimpleTable
          headers={['Offer', 'Status', 'Started', 'Completed', 'Completion', 'Landing conversion', 'Customers']}
          rows={view.perOffer.map((offer) => [
            offer.name,
            offer.live === 'live' ? 'Live' : 'Not live',
            offer.started,
            offer.completed,
            offer.completionRatio == null ? 'Unavailable' : formatRatio(offer.completionRatio),
            offer.landingConversion == null ? 'Unavailable' : formatRatio(offer.landingConversion),
            offer.customers,
          ])}
        />
        <ul className="mt-3 space-y-1 text-sm">
          {view.perOffer.map((offer) => (
            <li key={offer.offerKey}>
              <Link className="underline" href={`/admin/commercial/traffic?offerKey=${offer.offerKey}`}>{offer.name} traffic</Link>
              {' · '}
              <Link className="underline" href={`/admin/commercial/sales?offerKey=${offer.offerKey}`}>{offer.name} sales</Link>
              {' · '}
              <Link className="underline" href={`/admin/commercial/financial?offerKey=${offer.offerKey}`}>{offer.name} finance</Link>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Offer availability">
        <p className="text-sm">{live} live · {view.offers.length - live} not live. Accepted strategy is not the same thing as a live price.</p>
        <p className="mt-2 text-sm">Planning assumption, not a live price: Nutrition OS is $79.99 annual prepaid and $29.99 quarterly prepaid, with a 14-day trial. The full 21-Day Baseline is included after the trial starts being paid and is excluded from the free trial. Quarterly renews every three months. It is not an installment. CMS active is not live availability.</p>
      </Card>
      <Card title="Operational sources">
        <p className="text-sm">{view.measured.period}</p>
        <SimpleTable
          headers={['Measure', 'Value', 'Coverage', 'Owner', 'Freshness', 'Source']}
          rows={view.measured.metrics.map((metric) => [
            metric.label,
            metric.value == null ? 'Unavailable' : String(metric.value),
            metric.state,
            metric.owner,
            metric.freshAt ?? 'Unread',
            `${metric.source}. ${metric.writer}. ${metric.limitation}`,
          ])}
        />
        <p className="mt-2 text-xs text-brand-700">
          Completed checkout without a purchase row: {view.measured.gaps.completedWithoutPurchase == null ? 'Unread' : view.measured.gaps.completedWithoutPurchase}. Purchase without a completed checkout: {view.measured.gaps.purchaseWithoutCompletion == null ? 'Unread' : view.measured.gaps.purchaseWithoutCompletion}. {view.measured.gaps.limitation}
        </p>
      </Card>
    </div>
  );
}

function Pricing({ view }: { view: OperationalView }) {
  return (
    <div className="space-y-4">
      <Card title="Offer catalog and access">
        <p className="text-sm">{view.catalog.limitation}</p>
        <p className="mt-2 text-sm">
          Source: {view.catalog.source}. CMS offers: {view.catalog.cmsCount == null ? 'not queried' : view.catalog.cmsCount}. Commercial planning records: {view.catalog.commercialCount}.
        </p>
        <p className="mt-2 text-xs text-brand-700">
          <a className="underline" href="/admin/offers">Offers and bundles</a>
          {' · '}
          <a className="underline" href="/admin/start-pages">Start pages</a>
          {' · '}
          <a className="underline" href="/admin/navigation-pricing">Price presentation copy</a>
        </p>
        {view.catalog.rows.length === 0 ? (
          <p className="mt-3 text-sm">No catalog rows are in this view. {view.catalog.queried ? 'The CMS query returned none.' : 'The CMS query did not run.'}</p>
        ) : (
          <SimpleTable
            headers={['Offer key', 'CMS active', 'Live availability', 'Billing', 'Planning', 'Price id present']}
            rows={view.catalog.rows.map((row) => [
              row.offerKey,
              row.cmsActive == null ? 'No CMS row' : row.cmsActive ? 'Active in CMS' : 'Inactive in CMS',
              'Not live',
              row.billingModel ?? 'Not in CMS',
              row.planning,
              row.priceIdPresent == null ? 'Not in CMS' : row.priceIdPresent ? 'Present' : 'Missing',
            ])}
          />
        )}
      </Card>
      {view.offers.map((offer) => (
        <Card key={offer.id} title={offer.name}>
          <p className="text-sm">
            <Status label={offer.live === 'live' ? 'Live' : 'Not live'} tone={offer.live === 'live' ? 'good' : 'warn'} />
            <span className="mx-2">Acceptance: {offer.acceptance}</span>
            <span>Deployment: {offer.deployment}</span>
          </p>
          <ul className="mt-2 list-disc pl-5 text-sm text-brand-700">
            {offer.liveReasons.map((reason) => <li key={reason}>{reason}</li>)}
          </ul>
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-left text-accent-700">
                  <th className="py-1 pr-3">Version</th>
                  <th className="py-1 pr-3">Term</th>
                  <th className="py-1 pr-3">Price</th>
                  <th className="py-1 pr-3">Trial</th>
                  <th className="py-1">Baseline</th>
                </tr>
              </thead>
              <tbody>
                {offer.prices.map((price) => (
                  <tr key={price.id} className="border-t border-[#d8d3c6]">
                    <td className="py-2 pr-3">{price.name} v{price.version}</td>
                    <td className="py-2 pr-3">{termLabel(price.interval)}{price.packageKeys.length > 0 ? ` (${price.packageKeys.join(', ')})` : ''}</td>
                    <td className="py-2 pr-3">${(price.amountCents / 100).toFixed(2)}</td>
                    <td className="py-2 pr-3">{price.trialDays} days</td>
                    <td className="py-2">{price.baselineDuringTrial ? 'In trial' : 'Paid term only'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-brand-700">
            Traffic in this period: {view.traffic.started} started, {view.traffic.completed} completed ({formatRatio(view.traffic.completionRatio)}). Collected cash {formatCents(view.reconciliation.collectedCashCents)}. Trial to paid is not measured.
          </p>
          <div className="mt-3">
            <p className="text-sm font-medium">KPI targets</p>
            <ul className="mt-1 text-sm">
              {offer.targets.map((target) => (
                <li key={target.id}>{target.label} v{target.version}: target {target.low ?? '—'}{target.high != null ? ` to ${target.high}` : ''} · actual not measured</li>
              ))}
            </ul>
          </div>
          <AcceptanceForm offerId={offer.id} />
          <DeploymentForm offerId={offer.id} />
        </Card>
      ))}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Create an offer">
          <CreateOfferForm />
        </Card>
        <Card title="Add a price version">
          <PriceVersionForm offers={view.offers.map((offer) => ({ id: offer.id, name: offer.name }))} />
          <p className="mt-3 text-xs text-brand-700">A new version is appended. The previous version stays as it was. Stripe activation stays off.</p>
          <button type="button" disabled className="mt-3 rounded-md bg-brand-100 px-3 py-2 text-sm text-brand-700">
            Activate in Stripe — not authorized
          </button>
        </Card>
      </div>
    </div>
  );
}

type MarketingView = OperationalView['marketing'];

function count(value: number | null): string {
  return value == null ? 'Unavailable' : String(value);
}

function rate(value: number | null): string {
  return value == null ? 'No mature cohort' : formatRatio(value);
}

function outcomeCount(marketing: MarketingView, value: number | null | undefined): string {
  if (marketing.state === 'no_records') return 'No records';
  if (marketing.state !== 'measured' || value == null) return 'Unavailable';
  return String(value);
}

function MarketingStateNote({ marketing }: { marketing: MarketingView }) {
  const period = marketing.period ? `${marketing.period.from} through ${marketing.period.to} (America/Chicago)` : 'No period';
  return (
    <p className="text-sm">
      <Status label={marketing.state === 'measured' ? 'Measured' : marketing.state.replace('_', ' ')} tone={marketing.state === 'measured' ? 'good' : 'warn'} />
      <span className="ml-2">{period}. {marketing.reason}</span>
      {marketing.measurementStartDay && <span className="ml-1">Measurement started {marketing.measurementStartDay}; latest consented visit {marketing.freshAtDay ?? 'none'}.</span>}
    </p>
  );
}

function MarketingLimitations({ marketing }: { marketing: MarketingView }) {
  return (
    <ul className="mt-2 list-disc pl-5 text-xs text-brand-700">
      {marketing.limitations.map((item) => <li key={item}>{item}</li>)}
    </ul>
  );
}

function CohortTable({ rows, label, keyLabel = (key) => key }: { rows: MarketingView['breakdowns']['source']; label: string; keyLabel?: (key: string) => string }) {
  if (rows.length === 0) return <p className="text-sm">No consented journeys started in this period.</p>;
  return (
    <SimpleTable
      headers={[label, 'Journeys', 'Mature', 'Assessment started', 'Checkout started', 'Checkout completed', 'Paid (verified)', 'Completed rate']}
      rows={rows.map((row) => [
        keyLabel(row.key),
        row.journeys,
        row.mature,
        row.assessmentStarted,
        row.checkoutStarted,
        row.checkoutCompleted,
        row.paidVerified ?? 'Unavailable',
        rate(row.rates.checkoutCompleted),
      ])}
    />
  );
}

function ObservedCashCard({ marketing }: { marketing: MarketingView }) {
  const cash = marketing.observedCash;
  const dollars = (cents: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
  return (
    <Card title="Observed captured payments">
      <p className="mb-2 text-sm">Amounts use the selected dates across all offers and sources. The ledger covers observed captures only. Net revenue, fees, refunds, disputes, and unique paying people are unavailable here.</p>
      {cash ? (
        <SimpleTable headers={['Measure', 'Observed']} rows={[
          ['Gross observed captures', dollars(cash.grossCapturedCents)],
          ['First payment at checkout or subscription start', dollars(cash.firstPaymentCents)],
          ['First paid conversion after trial', dollars(cash.firstAfterTrialCents)],
          ['Renewal collections', dollars(cash.renewalCents)],
          ['Unclassified captures (including historical records)', `${dollars(cash.unclassifiedCents)} across ${cash.unclassifiedRows} captures`],
          ['Distinct checkouts with a verified first payment', cash.firstPaymentCheckouts],
          ['Collections with a retained consent link', dollars(cash.consentLinkedCents)],
          ['Collections without a retained consent link', dollars(cash.unlinkedCents)],
        ]} />
      ) : <p className="text-sm">Unavailable. No captured-payment amount was verified for these dates.</p>}
    </Card>
  );
}

function MeasuredTraffic({ view }: { view: OperationalView }) {
  const marketing = view.marketing;
  const cohort = marketing.cohort;
  return (
    <div className="space-y-4">
      <Card title="Consented traffic">
        <MarketingStateNote marketing={marketing} />
      </Card>
      <Card title="Website zone traffic">
        <p className="text-sm">{ZONE_TRAFFIC_NOTE}</p>
        <a
          className="mt-3 inline-block text-sm font-medium underline"
          href={CLOUDFLARE_ZONE_VISITORS_URL}
          target="_blank"
          rel="noreferrer"
        >
          {ZONE_TRAFFIC_LABEL}
        </a>
      </Card>
      <MetricGrid items={[
        { label: 'Page views', display: count(marketing.activity.pageViews), source: 'Consented public page views in the period.', meaning: marketing.activity.pageViews == null ? 'unknown' : 'value' },
        { label: 'Sessions', display: count(marketing.activity.sessions), source: 'Consented sessions; 30 minutes of inactivity ends one.', meaning: marketing.activity.sessions == null ? 'unknown' : 'value' },
        { label: 'Journeys started', display: count(cohort.journeys), source: 'First consented touch in the period. Journeys are browsers, not people.', meaning: cohort.journeys == null ? 'unknown' : 'value' },
        { label: 'Checkout completed rate', display: rate(cohort.rates.checkoutCompleted), source: `Mature journeys (${count(cohort.mature)}) that completed checkout within ${marketing.windowDays} days of first touch. ${count(cohort.immature)} journeys are still inside their window and are excluded.`, meaning: cohort.rates.checkoutCompleted == null ? 'unknown' : 'value' },
      ]} />
      <ObservedCashCard marketing={marketing} />
      <Card title={`First-touch cohort funnel (${marketing.windowDays}-day window)`}>
        <SimpleTable
          headers={['Milestone', 'Mature journeys reaching it', 'Rate of mature cohort', 'Immature so far (no rate)']}
          rows={[
            ['Assessment started', cohort.matureOutcomes?.assessmentStarted ?? 'Unavailable', rate(cohort.rates.assessmentStarted), cohort.immatureOutcomesSoFar?.assessmentStarted ?? 'Unavailable'],
            ['Assessment completed', cohort.matureOutcomes?.assessmentCompleted ?? 'Unavailable', rate(cohort.rates.assessmentCompleted), cohort.immatureOutcomesSoFar?.assessmentCompleted ?? 'Unavailable'],
            ['Attributed checkout started', outcomeCount(marketing, cohort.matureOutcomes?.checkoutStarted), rate(cohort.rates.checkoutStarted), outcomeCount(marketing, cohort.immatureOutcomesSoFar?.checkoutStarted)],
            ['Attributed checkout completed', outcomeCount(marketing, cohort.matureOutcomes?.checkoutCompleted), rate(cohort.rates.checkoutCompleted), outcomeCount(marketing, cohort.immatureOutcomesSoFar?.checkoutCompleted)],
            ['Verified first payment', outcomeCount(marketing, cohort.matureOutcomes?.paidVerified), 'Unavailable', outcomeCount(marketing, cohort.immatureOutcomesSoFar?.paidVerified)],
          ]}
        />
        <p className="mt-2 text-xs text-brand-700">
          Every rate divides members of the same mature start cohort by that cohort. Checkout completed of started, within the cohort: {rate(cohort.rates.checkoutCompletion)}.{' '}
          {marketing.paymentObservation === 'partial' && 'Verified payment counts reflect partial observation. '}
          Paid conversion rates are unavailable because full cohort payment coverage has not been established.
          A 30-day trial starting after first touch will ordinarily convert outside the 720-hour window.
          Returning journeys: {count(cohort.returning)}. Journeys touched by more than one source: {count(cohort.assisted)}.
          Completed checkouts from single-source journeys: {count(cohort.checkoutCompletedDirect)}; from multi-source journeys: {count(cohort.checkoutCompletedAssisted)}.
        </p>
      </Card>
      <Card title="Acquisition source (first touch)">
        <CohortTable rows={marketing.breakdowns.source} label="Source" />
        <p className="mt-2 text-xs text-brand-700">Unknown stays in the denominator as its own row.</p>
      </Card>
      <Card title="Access channel (first touch)">
        <CohortTable rows={marketing.breakdowns.channel} label="Channel" />
      </Card>
      <Card title="Campaign (first touch)">
        <CohortTable rows={marketing.breakdowns.campaign} label="Campaign" keyLabel={campaignLabel} />
        <p className="mt-2 text-xs text-brand-700">Only campaign keys registered in lib/marketing/campaigns.ts are stored. Any other campaign value is grouped as Unregistered campaign without its text.</p>
      </Card>
      {marketing.offerScope && (
        <Card title="Offer scope">
          <p className="text-sm">
            The cohort is journeys whose first landing page promotes {marketing.offerScope.offerKey}. Mature journeys that first landed elsewhere and completed a checkout for this offer: {count(marketing.offerScope.matureCheckoutCompletedOutsideCohort)}. They are not in these rates.
          </p>
        </Card>
      )}
      <Card title="Completion-date activity">
        {marketing.completionActivity.scope === 'all' ? (
          <p className="text-sm">Checkout completions dated in this period: {count(marketing.completionActivity.checkoutCompleted)} ({count(marketing.completionActivity.linked)} linked to a consented journey, {count(marketing.completionActivity.unlinked)} unlinked). This is an activity view by completion date, not a cohort rate.</p>
        ) : (
          <p className="text-sm">Checkout completions dated in this period that are linked to a consented journey matching the filters: {count(marketing.completionActivity.checkoutCompleted)}. Unlinked completions cannot be placed under a filter and are not shown. This is an activity view by completion date, not a cohort rate.</p>
        )}
        <SimpleTable headers={['First-touch source', 'Checkout completed']} rows={marketing.completionActivity.byFirstSource.map((row) => [row.key, row.checkoutCompleted])} />
      </Card>
      <Card title="Trends">
        <SimpleTable headers={['Week starting (Monday)', 'Page views']} rows={marketing.activity.byWeek.map((row) => [row.weekStart, row.pageViews])} />
        <div className="mt-3">
          <SimpleTable
            headers={['Cohort day', 'Journeys', 'Mature', 'Checkout completed', 'Completed rate']}
            rows={marketing.cohortByDay.map((row) => [row.day, row.journeys, row.mature, row.checkoutCompleted, rate(row.checkoutCompletedRate)])}
          />
        </div>
        <p className="mt-2 text-xs text-brand-700">Only days with a stored row are listed. Empty days are not filled in.</p>
      </Card>
      <Card title="Coverage and reconciliation">
        <p className="text-sm">
          Purchases started in this period: {count(marketing.coverage.purchasesStartedInPeriod)}; linked to a consented journey: {count(marketing.coverage.purchasesLinkedToJourney)}.
          Checkout links with no purchase row: {count(marketing.coverage.unmatchedCheckoutLinks)}. Assessment links with no session row: {count(marketing.coverage.unmatchedAssessmentLinks)}.
          Excluded probe events: {count(marketing.excludedProbeEvents)}.
        </p>
        <MarketingLimitations marketing={marketing} />
      </Card>
    </div>
  );
}

function MeasuredLandings({ view }: { view: OperationalView }) {
  const marketing = view.marketing;
  const cohorts = new Map(marketing.breakdowns.landing.map((row) => [row.key, row]));
  return (
    <Card title="Landing pages">
      <MarketingStateNote marketing={marketing} />
      <div className="mt-3">
        {marketing.activity.byLanding.length === 0 && marketing.breakdowns.landing.length === 0 ? (
          <p className="text-sm">No consented visit to a published /start landing in this period.</p>
        ) : (
          <SimpleTable
            headers={['Landing', 'Page views', 'CTA clicks', 'Sessions', 'Journeys first landing here', 'Mature', 'Checkout completed', 'Completed rate']}
            rows={Array.from(new Set([...marketing.activity.byLanding.map((row) => row.key), ...marketing.breakdowns.landing.map((row) => row.key)])).map((key) => {
              const activity = marketing.activity.byLanding.find((row) => row.key === key);
              const cohort = cohorts.get(key);
              return [
                key === 'none' ? 'Not a /start landing' : `/start/${key}`,
                activity?.pageViews ?? 0,
                activity?.ctaClicks ?? 0,
                activity?.sessions ?? 0,
                cohort?.journeys ?? 0,
                cohort?.mature ?? 0,
                cohort?.checkoutCompleted ?? 0,
                rate(cohort?.rates.checkoutCompleted ?? null),
              ];
            })}
          />
        )}
      </div>
      <div className="mt-3">
        <SimpleTable headers={['CTA', 'Clicks', 'Sessions']} rows={marketing.activity.byCta.map((row) => [row.key, row.clicks, row.sessions])} />
      </div>
      <p className="mt-3 text-xs text-brand-700">Landing conversion is the first-touch cohort rate for journeys whose first consented page was that landing. Only published start_pages slugs are stored.</p>
    </Card>
  );
}

function MeasuredAssessments({ view }: { view: OperationalView }) {
  const marketing = view.marketing;
  const metric = (label: string) => view.measured.metrics.find((item) => item.label === label);
  const completed = metric('Assessment completed');
  const abandoned = metric('Assessment abandoned');
  return (
    <div className="space-y-4">
      <MetricGrid items={[
        { label: 'Completed sessions', display: completed?.value == null ? 'Unavailable' : String(completed.value), source: `${completed?.source ?? 'public.assessment_sessions'}. ${completed?.limitation ?? ''}`, meaning: completed?.value == null ? 'unknown' : 'value' },
        { label: 'Abandoned sessions', display: abandoned?.value == null ? 'Unavailable' : String(abandoned.value), source: `${abandoned?.source ?? 'public.assessment_sessions'}. ${abandoned?.limitation ?? ''}`, meaning: abandoned?.value == null ? 'unknown' : 'value' },
        { label: 'Journeys starting an assessment', display: rate(marketing.cohort.rates.assessmentStarted), source: `Mature first-touch journeys with a linked assessment session started within ${marketing.windowDays} days.`, meaning: marketing.cohort.rates.assessmentStarted == null ? 'unknown' : 'value' },
        { label: 'Journeys completing an assessment', display: rate(marketing.cohort.rates.assessmentCompleted), source: 'Same mature cohort. Completion is read from assessment_sessions, not from the browser.', meaning: marketing.cohort.rates.assessmentCompleted == null ? 'unknown' : 'value' },
      ]} />
      <Card title="Assessment measurement">
        <MarketingStateNote marketing={marketing} />
        <p className="mt-2 text-xs text-brand-700">Session counts are all stored assessment sessions in the period, consented or not. Cohort rates cover consented journeys only. Answers, scores and results are never read by this report.</p>
      </Card>
    </div>
  );
}

function FixtureNotice() {
  return (
    <p className="rounded-[14px] border border-[#ffe7c2] bg-[#fff6e5] p-3 text-sm text-[#5c3b08]">
      Fixture data. This view is not reading the Fine Diet database, so these rows are workspace fixtures, not measured traffic.
    </p>
  );
}

function Traffic({ view }: { view: OperationalView }) {
  if (view.trafficSource === 'measured') return <MeasuredTraffic view={view} />;
  return (
    <div className="space-y-4">
      <FixtureNotice />
      <MetricGrid items={[
        { label: 'Started', display: String(view.traffic.started), source: 'Unique checkout sessions. America/Chicago dates.', meaning: 'value' },
        { label: 'Completed', display: String(view.traffic.completed), source: 'Deduped completed sessions. Retries are not extra sales.', meaning: 'value' },
        { label: 'Failed', display: String(view.traffic.failed), source: 'Unique failed sessions.', meaning: 'value' },
        { label: 'Completion ratio', display: formatRatio(view.traffic.completionRatio), source: 'Completed divided by started. Not a landing conversion rate.', meaning: view.traffic.completionRatio == null ? 'unknown' : 'value' },
      ]} />
      <Card title="Acquisition source">
        <SimpleTable headers={['Source', 'Started', 'Completed']} rows={view.traffic.bySource.map((row) => [row.source, row.started, row.completed])} />
      </Card>
      <Card title="Access channel">
        <p className="mb-2 text-sm text-brand-700">Channel is separate from source. Native and AI agent stay at zero only when the fixture recorded that channel.</p>
        <SimpleTable headers={['Channel', 'Started', 'Completed']} rows={view.traffic.byChannel.map((row) => [row.channel, row.started, row.completed])} />
      </Card>
      <Card title="Journeys">
        <SimpleTable headers={['Journey', 'Completed']} rows={view.traffic.byJourney.map((row) => [row.journey, row.completed])} />
        <p className="mt-2 text-xs text-brand-700">Assisted and direct are recorded on the event. They are not inferred from UTM. Unknown stays unknown.</p>
      </Card>
    </div>
  );
}

function Landings({ view }: { view: OperationalView }) {
  if (view.trafficSource === 'measured') return <MeasuredLandings view={view} />;
  return (
    <Card title="Landing pages (fixture)">
      <SimpleTable
        headers={['Route', 'Role', 'State', 'Views', 'Checkouts', 'Conversion']}
        rows={view.traffic.landings.map((page) => [
          page.route,
          page.classification,
          page.publication,
          page.views == null ? '—' : page.views,
          page.checkoutsCompleted,
          'Unavailable',
        ])}
      />
      <p className="mt-3 text-xs text-brand-700">{view.traffic.landings[0]?.conversionReason ?? 'Landing conversion is not published.'} A dash for views means those views were not measured. A published waitlist is not a live offer. Open a route with ?route= to drill in.</p>
    </Card>
  );
}

function Assessments({ view }: { view: OperationalView }) {
  if (view.trafficSource === 'measured') return <MeasuredAssessments view={view} />;
  const assessment = view.traffic.assessment;
  return (
    <div className="space-y-4">
      <FixtureNotice />
      <MetricGrid items={[
        { label: 'Completed', display: String(assessment.completed), source: 'Synthetic assessment observations. No answers are stored in this report.', meaning: 'value' },
        { label: 'Abandoned', display: String(assessment.abandoned), source: 'Abandoned observations in the selected period.', meaning: 'value' },
        { label: 'Completion rate', display: formatRatio(assessment.completionRate), source: 'Completed divided by completed plus abandoned in the period.', meaning: assessment.completionRate == null ? 'unknown' : 'value' },
        { label: 'Event rates', display: '—', source: assessment.eventRateReason, meaning: 'unknown' },
      ]} />
      <Card title="Abandonment by question position">
        {assessment.abandonmentByQuestion.length === 0 ? (
          <p className="text-sm">No abandoned observations in this period.</p>
        ) : (
          <SimpleTable headers={['Question position', 'Count']} rows={assessment.abandonmentByQuestion.map((row) => [row.questionIndex, row.count])} />
        )}
      </Card>
    </div>
  );
}

function Sales({ view }: { view: OperationalView }) {
  return (
    <div className="space-y-4">
      <Card title="Customers">
        <SimpleTable
          headers={['Member', 'Status', 'Entitlements', 'Purchase', 'Source']}
          rows={view.customers.map((person) => [
            person.displayName,
            person.personStatus,
            person.entitlementKeys.join(', '),
            person.offerInstanceStatus ?? '—',
            person.acquisitionSource,
          ])}
        />
        <p className="mt-2 text-xs text-brand-700">Sample names are synthetic. Trial rows include membership only. The 21-Day Baseline is not part of the free trial.</p>
      </Card>
      <Card title="Subscription records">
        <SimpleTable headers={['Status', 'Count', 'Source']} rows={view.subscriptions.map((row) => [row.status, row.count, row.source])} />
        <p className="mt-2 text-xs text-brand-700">A stored count of zero is a real zero in this fixture. Renewal rate is unavailable until a renewal fact is stored. {view.renewals.length === 0 ? 'No renewal facts are stored.' : `${view.renewals.length} renewal facts are stored.`}</p>
      </Card>
    </div>
  );
}

function Financial({ view }: { view: OperationalView }) {
  const recon = view.reconciliation;
  return (
    <div className="space-y-4">
      <MetricGrid items={[
        { label: 'Collected cash', display: formatCents(recon.collectedCashCents), source: `${recon.unreconciledCompletedSessions.length} completed session(s) have no stored amount, so total cash stays blank.`, meaning: 'unknown' },
        { label: 'Confirmed charges only', display: formatCents(recon.confirmedChargeCents), source: 'Sum of stored charge facts. This is not total cash.', meaning: 'value' },
        { label: 'Refunds', display: recon.confirmedRefundCents == null ? 'Unavailable' : formatCents(recon.confirmedRefundCents), source: recon.confirmedRefundCents == null ? 'No refund fact is stored. This is not a measured zero.' : 'Sum of stored refund facts.', meaning: recon.confirmedRefundCents == null ? 'unknown' : 'value' },
        { label: 'Commission liability', display: 'Blank', source: 'Affiliate Payout owns the ledger. This workspace does not estimate an amount owed.', meaning: 'blank' },
      ]} />
      <Card title="Reconciliation">
        <p className="text-sm">Duplicate completed events ignored: {recon.duplicateCompletedEventsIgnored}. List prices used as cash: no.</p>
        <p className="mt-2 text-sm">Unreconciled sessions: {recon.unreconciledCompletedSessions.join(', ') || 'None'}</p>
        <p className="mt-2 text-sm">Completed without a charge: {view.commercialGaps.completedWithoutCharge.join(', ') || 'None'}</p>
        <p className="mt-2 text-sm">Amounts without a checkout in this filter: {view.commercialGaps.amountsWithoutCheckout.join(', ') || 'None'}</p>
      </Card>
      <Card title="Costs">
        <SimpleTable
          headers={['Kind', 'Amount', 'Source', 'Effective day', 'Note']}
          rows={view.costs.map((cost) => [
            cost.kind,
            cost.source === 'governed_input' && cost.amountCents != null ? formatCents(cost.amountCents) : 'Unavailable',
            cost.source,
            cost.effectiveOn ?? 'Undated',
            cost.note,
          ])}
        />
        <GovernedCostForm />
      </Card>
      <Card title="Cash, revenue, and contribution">
        <SimpleTable
          headers={['Measure', 'State', 'Value', 'Scope']}
          rows={['Gross charges', 'Net cash', 'Revenue', 'Partial contribution', 'Fully reconciled contribution'].map((topic) => {
            const row = view.intelligence.rows.find((item) => item.topic === topic);
            return [topic, row?.state ?? 'unavailable', row ? moneyOrCount(row) : 'Unavailable', row?.scope ?? ''];
          })}
        />
        <p className="mt-2 text-sm">Company operating margin: Unavailable. Contribution is not operating margin. Revenue is not cash.</p>
        {view.contribution.missing.length > 0 ? (
          <p className="mt-2 text-xs text-brand-700">Missing: {view.contribution.missing.join(', ')}</p>
        ) : null}
      </Card>
    </div>
  );
}

function Affiliates({ view }: { view: OperationalView }) {
  return (
    <div className="space-y-4">
      <Card title="Relationships">
        <SimpleTable
          headers={['Partner', 'Kind', 'Relationship', 'Onboarding', 'Assigned offer', 'Owed']}
          rows={view.partners.map((partner) => [
            partner.displayName,
            partner.kind,
            partner.partnership,
            partner.onboarding,
            partner.assignedOfferKey ?? 'Unassigned',
            'Blank',
          ])}
        />
        <p className="mt-2 text-sm">{view.partnerPerformance.reason} Attributed conversions stay unavailable.</p>
        <p className="mt-2 text-xs text-brand-700">
          External agreements {view.partnerPerformance.externalAgreement}. Messaging {view.partnerPerformance.messaging}. Activation {view.partnerPerformance.activation}. Payouts {view.partnerPerformance.payout}. Ledger: {view.partnerPerformance.ledgerOwner}.
        </p>
        <RecruitForm />
        <AssignForm
          partners={view.partners.map((partner) => ({ id: partner.id, name: partner.displayName }))}
          offers={view.offers.map((offer) => ({ offerKey: offer.offerKey, name: offer.name }))}
        />
        <OnboardingForm partners={view.partners.map((partner) => ({ id: partner.id, name: partner.displayName }))} />
      </Card>
      <Card title="Resources">
        <ul className="text-sm">
          {view.resources.map((resource) => <li key={resource.id}>{resource.title}</li>)}
        </ul>
      </Card>
      <Card title="Standard automations">
        <SimpleTable headers={['Notice', 'Status']} rows={view.automations.map((item) => [item.label, 'Not sent'])} />
        <button type="button" disabled className="mt-3 rounded-md bg-brand-100 px-3 py-2 text-sm text-brand-700">
          Send partner message — not authorized
        </button>
      </Card>
    </div>
  );
}

function Agreements({ view }: { view: OperationalView }) {
  return (
    <div className="space-y-4">
      <Card title="Versioned agreements">
        <p className="mb-3 text-sm">Internal draft and recorded acknowledgement only. External agreement delivery stays disabled. This is not a binding external agreement.</p>
        {view.agreements.map((agreement) => {
          const signatures = view.signoffs.filter((item) => item.agreementVersionId === agreement.id);
          return (
            <article key={agreement.id} className="mb-4 border-t border-[#d8d3c6] pt-3 text-sm">
              <p className="font-medium">{agreement.title} · version {agreement.version} · {agreement.status}</p>
              <p className="mt-1 whitespace-pre-wrap text-brand-700">{agreement.body}</p>
              <p className="mt-1 text-xs">Copy fingerprint {agreement.documentSha256}</p>
              {signatures.length === 0 ? <p className="mt-1">No sign-off recorded.</p> : signatures.map((item) => (
                <p key={item.id} className="mt-1">Signed by {item.actorId} at {item.signedAt}. Method: recorded acknowledgement. {item.note}</p>
              ))}
            </article>
          );
        })}
        <h3 className="mt-4 font-medium">Audit</h3>
        {view.audit.length === 0 ? (
          <p className="text-sm">No audit events are stored.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-xs text-brand-700">
            {view.audit.slice(-8).map((event) => (
              <li key={event.id}>{event.at} · {event.actor} · {event.action} · {event.detail}</li>
            ))}
          </ul>
        )}
        <AgreementForm partners={view.partners.map((partner) => ({ id: partner.id, name: partner.displayName }))} />
        <SignoffForm agreements={view.agreements.map((agreement) => ({ id: agreement.id, label: `${agreement.title} v${agreement.version}`, hash: agreement.documentSha256 }))} />
      </Card>
    </div>
  );
}

function Targets({ view }: { view: OperationalView }) {
  return (
    <Card title="Target versus actual">
      <p className="mb-3 text-sm">Company targets below stay strategic. They are not calculated from stored rows.</p>
      <SimpleTable
        headers={['Target', 'Plan', 'Actual', 'Source']}
        rows={view.companyTargets.map((target) => [target.label, target.display, 'Unavailable', target.source])}
      />
      <h3 className="mt-4 font-medium">Stored offer targets</h3>
      <p className="mb-2 text-sm">{view.intelligence.periodLabel}</p>
      <SimpleTable
        headers={['Offer', 'Version', 'Target', 'Lower', 'Upper', 'Actual', 'Met', 'Scope']}
        rows={view.intelligence.comparisons.map((row) => [
          row.offerKey,
          row.version,
          `${row.label} (${row.comparator})`,
          row.low == null ? '—' : String(row.low),
          row.high == null ? '—' : String(row.high),
          row.actual == null ? 'Unavailable' : String(row.actual),
          row.met == null ? 'Unavailable' : row.met ? 'Met' : 'Not met',
          row.scope,
        ])}
      />
      <p className="mt-2 text-xs text-brand-700">
        An actual is filled only when the stored metric key is recognized. The database actual column stays empty. A missing source stays unavailable.
      </p>
      <KpiForm offers={view.offers.map((offer) => ({ id: offer.id, name: offer.name }))} />
      <p className="mt-3 text-sm">
        {view.workbook.linked && view.workbook.url ? (
          <>
            Planning workbook:{' '}
            <a className="underline" href={view.workbook.url} target="_blank" rel="noreferrer">
              {view.workbook.title}
            </a>
            . {view.workbook.reason}{' '}
          </>
        ) : (
          <>Workbook link is off. {view.workbook.reason}{' '}</>
        )}
        File SHA-256 {view.workbook.sha256}. {view.workbook.bytes} bytes. The Actual column above is measured performance. It is not copied from this sheet.
      </p>
    </Card>
  );
}

function SimpleTable({ headers, rows }: { headers: string[]; rows: Array<Array<string | number>> }) {
  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="text-left text-accent-700">
            {headers.map((header) => <th key={header} className="py-1 pr-3 font-medium">{header}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-t border-[#d8d3c6]">
              {row.map((cell, cellIndex) => <td key={cellIndex} className="py-2 pr-3">{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Status({ label, tone }: { label: string; tone: 'good' | 'warn' }) {
  const className = tone === 'good' ? 'bg-[#e5f0d8] text-[#2f4a1c]' : 'bg-[#ffe7c2] text-[#5c3b08]';
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${className}`}>{label}</span>;
}

function useAction() {
  const router = useRouter();
  const [message, setMessage] = useState('');
  async function submit(body: Record<string, unknown>) {
    const response = await fetch('/api/admin/commercial', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    setMessage(payload.message || payload.code || (response.ok ? 'Saved in this session only.' : 'Not saved.'));
    if (response.ok) router.replace(router.asPath);
  }
  return { message, submit };
}

function termLabel(interval: string): string {
  if (interval === 'quarterly') return '3-month prepaid renewal';
  if (interval === 'annual') return '12-month prepaid';
  if (interval === 'one_time') return 'One-time';
  if (interval === 'package') return 'Package';
  return 'Held, not for launch';
}

function GovernedCostForm() {
  const { message, submit } = useAction();
  return (
    <form
      className="mt-3 space-y-2 text-sm"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void submit({
          type: 'record_governed_cost',
          kind: String(data.get('kind') || ''),
          amountCents: Math.round(Number(data.get('dollars') || 0) * 100),
          note: String(data.get('note') || ''),
          ...(String(data.get('effectiveOn') || '') ? { effectiveOn: String(data.get('effectiveOn')) } : {}),
        });
      }}
    >
      <select name="kind" className="w-full rounded-md border border-brand-100 px-2 py-1">
        <option value="processing">Processing</option>
        <option value="delivery">Delivery</option>
        <option value="practitioner_replacement">Practitioner replacement</option>
        <option value="trial">Trial</option>
        <option value="overhead">Overhead</option>
      </select>
      <input name="dollars" type="number" min="0" step="0.01" placeholder="Governed dollars" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <input name="note" placeholder="Who set this and why" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <label className="block text-xs text-brand-700">
        Effective day, America/Chicago
        <input name="effectiveOn" type="date" className="mt-1 w-full rounded-md border border-brand-100 px-2 py-1" />
      </label>
      <button type="submit" className="rounded-md bg-brand-900 px-3 py-2 text-brand-50">Save governed cost</button>
      {message && <p>{message}</p>}
    </form>
  );
}

function CreateOfferForm() {
  const { message, submit } = useAction();
  return (
    <form
      className="space-y-2 text-sm"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const cmsOfferKey = String(data.get('cmsOfferKey') || '').trim();
        void submit({
          type: 'create_offer',
          name: String(data.get('name') || ''),
          category: String(data.get('category') || ''),
          ...(cmsOfferKey ? { cmsOfferKey } : {}),
        });
      }}
    >
      <input name="name" required placeholder="Planning name" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <input name="cmsOfferKey" placeholder="Existing CMS offer key, optional" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <select name="category" className="w-full rounded-md border border-brand-100 px-2 py-1">
        {['Nutrition OS', 'Integrative Care', 'Innovative Care', 'Media & Sponsorships', 'Affiliate, Commerce & Partnerships'].map((category) => (
          <option key={category}>{category}</option>
        ))}
      </select>
      <button type="submit" className="rounded-md bg-brand-900 px-3 py-2 text-brand-50">Save draft offer</button>
      {message && <p>{message}</p>}
    </form>
  );
}

function PriceVersionForm({ offers }: { offers: Array<{ id: string; name: string }> }) {
  const { message, submit } = useAction();
  return (
    <form
      className="space-y-2 text-sm"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void submit({
          type: 'add_price_version',
          offerId: String(data.get('offerId') || ''),
          name: String(data.get('name') || ''),
          interval: String(data.get('interval') || ''),
          amountCents: Math.round(Number(data.get('dollars') || 0) * 100),
          trialDays: 14,
          packageKeys: String(data.get('packageKeys') || '')
            .split(',')
            .map((item) => item.trim())
            .filter((item) => item.length > 0),
        });
      }}
    >
      <select name="offerId" className="w-full rounded-md border border-brand-100 px-2 py-1">
        {offers.map((offer) => <option key={offer.id} value={offer.id}>{offer.name}</option>)}
      </select>
      <input name="name" placeholder="Version name" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <select name="interval" className="w-full rounded-md border border-brand-100 px-2 py-1">
        <option value="annual">Annual prepaid</option>
        <option value="quarterly">Quarterly prepaid renewal</option>
        <option value="one_time">One-time</option>
        <option value="package">Package of existing CMS keys</option>
      </select>
      <input name="packageKeys" placeholder="entitlement:key or offer:key, comma separated" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <input name="dollars" type="number" min="0" step="0.01" placeholder="Dollars" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <button type="submit" className="rounded-md bg-brand-900 px-3 py-2 text-brand-50">Append price version</button>
      {message && <p>{message}</p>}
    </form>
  );
}

function AcceptanceForm({ offerId }: { offerId: string }) {
  const { message, submit } = useAction();
  return (
    <form
      className="mt-3 flex flex-wrap gap-2 text-sm"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void submit({
          type: 'set_acceptance',
          offerId,
          acceptance: String(data.get('acceptance') || 'draft'),
        });
      }}
    >
      <select name="acceptance" className="rounded-md border border-brand-100 px-2 py-1">
        <option value="draft">Draft</option>
        <option value="under_review">Under review</option>
        <option value="accepted">Accepted</option>
        <option value="rejected">Rejected</option>
      </select>
      <button type="submit" className="rounded-md border border-brand-900 px-3 py-1">Record acceptance</button>
      {message && <p className="w-full">{message}</p>}
    </form>
  );
}

function DeploymentForm({ offerId }: { offerId: string }) {
  const { message, submit } = useAction();
  return (
    <form
      className="mt-3 flex flex-wrap gap-2 text-sm"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void submit({
          type: 'record_deployment',
          offerId,
          deployment: String(data.get('deployment') || 'not_deployed'),
          channelAvailable: data.get('channel') === 'yes',
          waitlistOnly: data.get('waitlist') === 'yes',
          note: 'Recorded from the commercial workspace. Activation remains off.',
        });
      }}
    >
      <select name="deployment" className="rounded-md border border-brand-100 px-2 py-1">
        <option value="not_deployed">Not deployed</option>
        <option value="submitted">Submitted</option>
        <option value="verified_available">Verified available</option>
        <option value="withdrawn">Withdrawn</option>
      </select>
      <select name="channel" className="rounded-md border border-brand-100 px-2 py-1">
        <option value="no">Channel not available</option>
        <option value="yes">Channel available</option>
      </select>
      <select name="waitlist" className="rounded-md border border-brand-100 px-2 py-1">
        <option value="no">Not a waitlist</option>
        <option value="yes">Waitlist only</option>
      </select>
      <button type="submit" className="rounded-md border border-brand-900 px-3 py-1">Record deployment</button>
      {message && <p className="w-full">{message}</p>}
    </form>
  );
}

function KpiForm({ offers }: { offers: Array<{ id: string; name: string }> }) {
  const { message, submit } = useAction();
  return (
    <form
      className="mt-4 space-y-2 text-sm"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const low = data.get('low');
        const high = data.get('high');
        void submit({
          type: 'set_kpi_targets',
          offerId: String(data.get('offerId') || ''),
          targets: [
            {
              id: String(data.get('id') || ''),
              label: String(data.get('label') || ''),
              comparator: String(data.get('comparator') || 'at_least'),
              low: low == null || String(low) === '' ? null : Number(low),
              high: high == null || String(high) === '' ? null : Number(high),
              unit: String(data.get('unit') || 'ratio'),
              metric: String(data.get('metric') || ''),
            },
          ],
        });
      }}
    >
      <p className="font-medium">Append a target version</p>
      <select name="offerId" className="w-full rounded-md border border-brand-100 px-2 py-1">
        {offers.map((offer) => <option key={offer.id} value={offer.id}>{offer.name}</option>)}
      </select>
      <input name="id" required placeholder="New target id" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <input name="label" required placeholder="Label" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <select name="metric" className="w-full rounded-md border border-brand-100 px-2 py-1">
        <option value="checkout_completion">Checkout completion</option>
        <option value="renewal_rate">Renewal rate</option>
        <option value="collected_cash_cents">Collected cash</option>
        <option value="refund_rate">Refund rate</option>
        <option value="practitioner_replacement_cents">Practitioner replacement</option>
      </select>
      <select name="comparator" className="w-full rounded-md border border-brand-100 px-2 py-1">
        <option value="at_least">At least</option>
        <option value="below">Below</option>
        <option value="between">Between</option>
      </select>
      <select name="unit" className="w-full rounded-md border border-brand-100 px-2 py-1">
        <option value="ratio">Ratio</option>
        <option value="usd">US dollars, stored as cents for cash metrics</option>
        <option value="count">Count</option>
      </select>
      <input name="low" type="number" step="any" placeholder="Lower bound" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <input name="high" type="number" step="any" placeholder="Upper bound" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <button type="submit" className="rounded-md bg-brand-900 px-3 py-2 text-brand-50">Save target version</button>
      {message && <p>{message}</p>}
    </form>
  );
}

function RecruitForm() {
  const { message, submit } = useAction();
  return (
    <form
      className="mt-3 flex flex-wrap gap-2 text-sm"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void submit({
          type: 'recruit_partner',
          displayName: String(data.get('displayName') || ''),
          kind: String(data.get('kind') || 'person'),
          partnership: String(data.get('partnership') || 'affiliate'),
        });
      }}
    >
      <input name="displayName" required placeholder="Partner name" className="rounded-md border border-brand-100 px-2 py-1" />
      <select name="kind" className="rounded-md border border-brand-100 px-2 py-1">
        <option value="person">Person</option>
        <option value="organization">Organization</option>
      </select>
      <select name="partnership" className="rounded-md border border-brand-100 px-2 py-1">
        <option value="affiliate">Affiliate</option>
        <option value="non_commission">Non-commission</option>
      </select>
      <button type="submit" className="rounded-md bg-brand-900 px-3 py-1 text-brand-50">Record recruitment</button>
      {message && <p className="w-full">{message}</p>}
    </form>
  );
}

function AssignForm({
  partners,
  offers,
}: {
  partners: Array<{ id: string; name: string }>;
  offers: Array<{ offerKey: string; name: string }>;
}) {
  const { message, submit } = useAction();
  return (
    <form
      className="mt-3 flex flex-wrap gap-2 text-sm"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void submit({
          type: 'assign_partner',
          partnerId: String(data.get('partnerId') || ''),
          offerKey: String(data.get('offerKey') || ''),
        });
      }}
    >
      <select name="partnerId" className="rounded-md border border-brand-100 px-2 py-1">
        {partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
      </select>
      <select name="offerKey" className="rounded-md border border-brand-100 px-2 py-1">
        {offers.map((offer) => <option key={offer.offerKey} value={offer.offerKey}>{offer.name}</option>)}
      </select>
      <button type="submit" className="rounded-md border border-brand-900 px-3 py-1">Assign offer</button>
      {message && <p className="w-full">{message}</p>}
    </form>
  );
}

function OnboardingForm({ partners }: { partners: Array<{ id: string; name: string }> }) {
  const { message, submit } = useAction();
  return (
    <form
      className="mt-3 flex flex-wrap gap-2 text-sm"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void submit({
          type: 'set_onboarding',
          partnerId: String(data.get('partnerId') || ''),
          onboarding: String(data.get('onboarding') || ''),
        });
      }}
    >
      <select name="partnerId" className="rounded-md border border-brand-100 px-2 py-1">
        {partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
      </select>
      <select name="onboarding" className="rounded-md border border-brand-100 px-2 py-1">
        {['invited', 'applied', 'in_review', 'approved', 'onboarding', 'active', 'paused', 'terminated'].map((status) => (
          <option key={status}>{status}</option>
        ))}
      </select>
      <button type="submit" className="rounded-md bg-brand-900 px-3 py-1 text-brand-50">Update onboarding</button>
      {message && <p className="w-full">{message}</p>}
    </form>
  );
}

function AgreementForm({ partners }: { partners: Array<{ id: string; name: string }> }) {
  const { message, submit } = useAction();
  return (
    <form
      className="space-y-2 text-sm"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void submit({
          type: 'add_agreement_version',
          partnerId: String(data.get('partnerId') || ''),
          title: String(data.get('title') || ''),
          body: String(data.get('body') || ''),
        });
      }}
    >
      <select name="partnerId" className="w-full rounded-md border border-brand-100 px-2 py-1">
        {partners.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
      </select>
      <input name="title" placeholder="Agreement title" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <textarea name="body" required placeholder="Version text the partner can read" className="w-full rounded-md border border-brand-100 px-2 py-1" />
      <button type="submit" className="rounded-md bg-brand-900 px-3 py-2 text-brand-50">Save new version</button>
      {message && <p>{message}</p>}
    </form>
  );
}

function SignoffForm({ agreements }: { agreements: Array<{ id: string; label: string; hash: string }> }) {
  const { message, submit } = useAction();
  return (
    <form
      className="mt-4 space-y-2 text-sm"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const id = String(data.get('agreementVersionId') || '');
        const match = agreements.find((item) => item.id === id);
        void submit({
          type: 'record_signoff',
          agreementVersionId: id,
          documentSha256: match?.hash || '',
        });
      }}
    >
      <select name="agreementVersionId" className="w-full rounded-md border border-brand-100 px-2 py-1">
        {agreements.map((agreement) => <option key={agreement.id} value={agreement.id}>{agreement.label}</option>)}
      </select>
      <button type="submit" className="rounded-md border border-brand-900 px-3 py-2">Record sign-off</button>
      <p className="text-xs text-brand-700">This stores an acknowledgement of the version text. It does not call an e-sign vendor and it does not email the partner.</p>
      {message && <p>{message}</p>}
    </form>
  );
}
