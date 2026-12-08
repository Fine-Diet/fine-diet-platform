import type { AcceptanceStatus, DeploymentStatus, LiveState } from '@/lib/commercial/liveStatus';
import type { CommissionVisibility } from '@/lib/commercial/reconciliation';
import type { CheckoutFact, AmountFact } from '@/lib/commercial/reconciliation';
import type { AssessmentObservation, LandingPageRecord, PageViewFact } from '@/lib/commercial/traffic';

export type CommercialCategory =
  | 'Nutrition OS'
  | 'Integrative Care'
  | 'Innovative Care'
  | 'Media & Sponsorships'
  | 'Affiliate, Commerce & Partnerships';

export type PriceInterval = 'annual' | 'quarterly' | 'monthly_held' | 'one_time' | 'package';
export type BillingShape = 'recurring' | 'one_time' | 'package';

export interface PriceVersion {
  id: string;
  offerId: string;
  version: number;
  name: string;
  interval: PriceInterval;
  billingShape: BillingShape;
  /** CMS entitlement or offer keys for a package. Empty unless billingShape is package. Not a catalog copy. */
  packageKeys: string[];
  /** Prepaid renewing term length in months. Quarterly is 3. One-time and package use 0. Not an installment count. */
  termMonths: number;
  amountCents: number;
  trialDays: number;
  currency: 'usd';
  classification: 'standard' | 'held';
  includesBaseline: boolean;
  baselineDuringTrial: false;
  stripePriceId: null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  createdAt: string;
}

export interface KpiTarget {
  id: string;
  version: number;
  label: string;
  comparator: 'between' | 'at_least' | 'below';
  low: number | null;
  high: number | null;
  unit: 'ratio' | 'count' | 'usd';
  /** Stored actuals stay null. The report fills a measured actual only when actualSource names a stored metric. */
  actual: number | null;
  actualSource: string | null;
}

export interface CommercialOffer {
  id: string;
  offerKey: string;
  name: string;
  category: CommercialCategory;
  acceptance: AcceptanceStatus;
  deployment: DeploymentStatus;
  channelAvailable: boolean;
  waitlistOnly: boolean;
  liveActivationAuthorized: false;
  createdAt: string;
  prices: PriceVersion[];
  targets: KpiTarget[];
}

export interface OfferView extends CommercialOffer {
  live: LiveState;
  liveReasons: string[];
}

export type OnboardingStatus =
  | 'invited'
  | 'applied'
  | 'in_review'
  | 'approved'
  | 'onboarding'
  | 'active'
  | 'paused'
  | 'terminated';

export interface PartnerRecord {
  id: string;
  displayName: string;
  kind: 'person' | 'organization';
  partnership: 'affiliate' | 'non_commission';
  onboarding: OnboardingStatus;
  /** Internal assignment to a commercial offer key. Null until someone records it. */
  assignedOfferKey: string | null;
  authUserId: string | null;
  /** Always null in this workspace unless a test supplies a real ledger projection. */
  ledger: null;
}

export interface AgreementVersion {
  id: string;
  partnerId: string;
  title: string;
  version: number;
  status: 'draft' | 'signed' | 'superseded';
  effectiveFrom: string | null;
  effectiveTo: string | null;
  body: string;
  createdAt: string;
}

export interface SignoffRecord {
  id: string;
  agreementVersionId: string;
  actorId: string;
  signedAt: string;
  documentSha256: string;
  method: 'recorded_acknowledgement';
  note: string;
}

export interface PartnerResource {
  id: string;
  partnerId: string;
  title: string;
  kind: 'guide' | 'link_label';
}

export interface AutomationSpec {
  id: string;
  key: string;
  label: string;
  status: 'not_sent';
  delivery: 'disabled_this_milestone';
  idempotencyKey: string;
}

export interface AuditEvent {
  id: string;
  at: string;
  actor: string;
  action: string;
  detail: string;
}

export interface SalesCustomer {
  id: string;
  displayName: string;
  personStatus: string;
  entitlementKeys: string[];
  offerInstanceStatus: string | null;
  acquisitionSource: string;
}

export interface SubscriptionCount {
  id: string;
  status: 'pending' | 'active' | 'ended' | 'canceled';
  count: number;
  source: 'synthetic_stripe_offer_instances';
}

export interface CostLine {
  id: string;
  kind: 'processing' | 'delivery' | 'trial' | 'commission_liability' | 'overhead' | 'practitioner_replacement';
  amountCents: number | null;
  source: 'not_stored' | 'governed_input';
  note: string;
  enteredBy: string | null;
  /** America/Chicago calendar day. Null costs are not matched to a filtered period. */
  effectiveOn: string | null;
}

/** A renewal observation that was stored. An empty list means the rate is unavailable. */
export interface RenewalFact {
  id: string;
  offerKey: string;
  termStartedAt: string;
  renewed: boolean;
  source: 'stored_renewal_fact';
}

export interface CommercialState {
  persistence: 'synthetic' | 'local_postgres' | 'fine_diet';
  productionWrite: false;
  liveActivationAuthorized: false;
  reportingZone: 'America/Chicago';
  offers: CommercialOffer[];
  checkouts: CheckoutFact[];
  amounts: AmountFact[];
  pageViews: PageViewFact[];
  landings: LandingPageRecord[];
  assessments: AssessmentObservation[];
  partners: PartnerRecord[];
  agreements: AgreementVersion[];
  signoffs: SignoffRecord[];
  resources: PartnerResource[];
  automations: AutomationSpec[];
  customers: SalesCustomer[];
  subscriptions: SubscriptionCount[];
  costs: CostLine[];
  renewals: RenewalFact[];
  audit: AuditEvent[];
}

export interface PartnerDeskSlice {
  mode: 'self' | 'admin_preview' | 'none' | 'unavailable';
  /** Set when the read did not succeed. Partner rows stay empty. */
  closed: null | 'unsuccessful' | 'ambiguous' | 'unauthorized';
  closedReason: string | null;
  partner: PartnerRecord | null;
  agreements: AgreementVersion[];
  signoffs: SignoffRecord[];
  resources: PartnerResource[];
  performance: {
    attributedCheckouts: null;
    clicks: null;
    reason: string;
  };
  payments: CommissionVisibility;
  /** Line history stays empty. Affiliate Payout owns the ledger. */
  paymentHistory: [];
  paymentHistoryReason: string;
  automations: AutomationSpec[];
}
