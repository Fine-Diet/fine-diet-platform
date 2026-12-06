import { STRATEGIC_TARGETS } from '@/lib/commercial/acceptedStrategy';
import { reconcileCheckout } from '@/lib/commercial/reconciliation';
import { buildTrafficReport, type TrafficFilters } from '@/lib/commercial/traffic';
import { agreementSha256, commercialPersistence, getCommercialState, listOffers } from '@/lib/commercial/workspace';
import type { CommercialState, OfferView } from '@/lib/commercial/types';

export interface MetricView {
  label: string;
  display: string;
  source: string;
  meaning: 'value' | 'unknown' | 'zero' | 'blank';
}

export interface OperationalView {
  persistence: CommercialState['persistence'];
  productionWrite: false;
  reportingZone: 'America/Chicago';
  banner: string;
  offers: OfferView[];
  traffic: ReturnType<typeof buildTrafficReport>;
  reconciliation: ReturnType<typeof reconcileCheckout>;
  customers: CommercialState['customers'];
  subscriptions: CommercialState['subscriptions'];
  costs: CommercialState['costs'];
  partners: CommercialState['partners'];
  agreements: Array<CommercialState['agreements'][number] & { documentSha256: string }>;
  signoffs: CommercialState['signoffs'];
  resources: CommercialState['resources'];
  automations: CommercialState['automations'];
  audit: CommercialState['audit'];
  companyTargets: MetricView[];
  overview: MetricView[];
}

export function formatCount(value: number | null, unknownLabel = '—'): string {
  if (value == null) return unknownLabel;
  return String(value);
}

export function formatRatio(value: number | null): string {
  if (value == null) return '—';
  return `${Math.round(value * 1000) / 10}%`;
}

export function formatCents(cents: number | null, meaning: 'unknown' | 'blank' = 'unknown'): string {
  if (cents == null) return meaning === 'blank' ? '' : '—';
  return `$${(cents / 100).toFixed(2)}`;
}

export function buildOperationalView(filters: TrafficFilters, nowIso: string): OperationalView {
  const state = getCommercialState();
  const traffic = buildTrafficReport(
    state.checkouts,
    state.pageViews,
    state.landings,
    state.assessments,
    filters,
  );
  const reconciliation = reconcileCheckout(state.checkouts, state.amounts);
  const offers = listOffers(nowIso);

  const overview: MetricView[] = [
    {
      label: 'Checkout started',
      display: formatCount(traffic.started),
      source: 'Synthetic checkout sessions, deduped by session id. Not a visitor count.',
      meaning: traffic.started === 0 ? 'zero' : 'value',
    },
    {
      label: 'Checkout completed',
      display: formatCount(traffic.completed),
      source: 'Synthetic checkout_completed rows, one per Stripe session. Retries are not extra sales.',
      meaning: traffic.completed === 0 ? 'zero' : 'value',
    },
    {
      label: 'Collected cash',
      display: formatCents(reconciliation.collectedCashCents),
      source: 'Blank until every completed session has a stored charge amount. List prices are not summed.',
      meaning: 'unknown',
    },
    {
      label: 'Commission owed',
      display: '',
      source: 'Affiliate Payout ledger. No contract is connected, so the amount stays blank.',
      meaning: 'blank',
    },
  ];

  const companyTargets: MetricView[] = [
    {
      label: 'Paying customers',
      display: `${STRATEGIC_TARGETS.payingCustomersMin}–${STRATEGIC_TARGETS.payingCustomersMax}`,
      source: 'Strategic target. Actual is not measured in this fixture.',
      meaning: 'unknown',
    },
    {
      label: 'Trial to paid',
      display: '30–40%',
      source: 'Strategic target. No trial object is joined to a charge.',
      meaning: 'unknown',
    },
    {
      label: 'Annual share',
      display: 'At least 60%',
      source: 'Strategic target. Nutrition OS price options are not live.',
      meaning: 'unknown',
    },
    {
      label: 'First quarterly renewal',
      display: 'At least 60%',
      source: 'Strategic target. Renewal facts are not stored.',
      meaning: 'unknown',
    },
    {
      label: 'Refund rate',
      display: 'Below 5%',
      source: 'Strategic target. Refund amounts are not stored.',
      meaning: 'unknown',
    },
    {
      label: 'Company operating margin',
      display: '40% target',
      source: 'Company-wide target. Not computed from contribution.',
      meaning: 'unknown',
    },
  ];

  return {
    persistence: state.persistence,
    productionWrite: false,
    reportingZone: 'America/Chicago',
    banner: workspaceBanner(),
    offers,
    traffic,
    reconciliation,
    customers: state.customers,
    subscriptions: state.subscriptions,
    costs: state.costs,
    partners: state.partners,
    agreements: state.agreements.map((agreement) => ({
      ...agreement,
      documentSha256: agreementSha256(agreement.body),
    })),
    signoffs: state.signoffs,
    resources: state.resources,
    automations: state.automations,
    audit: state.audit,
    companyTargets,
    overview,
  };
}

function workspaceBanner(): string {
  const persistence = commercialPersistence();
  if (persistence.blocked) {
    return `The local workspace file could not be read, so it was left unchanged. ${persistence.blocked}`;
  }
  if (persistence.durable) {
    return 'Synthetic workspace saved on this machine. A restart keeps these writes. Nothing here is a live result, a Stripe price, or a payout. Cash stays blank where an amount was not stored.';
  }
  return 'Synthetic fixture in process memory. Nothing here is a live result, a Stripe price, or a payout. Cash stays blank where an amount was not stored.';
}

export function offerReport(view: OperationalView, offerKey: string) {
  const offer = view.offers.find((item) => item.offerKey === offerKey) ?? null;
  const completed = view.traffic.completed;
  const started = view.traffic.started;
  return {
    offer,
    started,
    completed,
    completionRatio: view.traffic.completionRatio,
    collected: view.reconciliation.collectedCashCents,
    trialToPaid: null as null,
  };
}
