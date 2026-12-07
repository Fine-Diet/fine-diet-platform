import type { OfferView } from '@/lib/commercial/types';

export interface CmsCatalogOffer {
  offerKey: string;
  name: string;
  cmsActive: boolean;
  billingModel: string;
  trialPeriodDays: number | null;
  hasStripePrice: boolean;
  hasPhasePrices: boolean;
  entitlementKeys: string[];
  priceOptions: Array<{ key: string; name: string; billingModel: string; active: boolean }>;
  startPages: Array<{ slug: string; routePath: string; status: string }>;
}

export interface CatalogRow {
  offerKey: string;
  cmsName: string | null;
  commercialName: string | null;
  cmsActive: boolean | null;
  liveAvailability: 'not_live';
  liveReason: string;
  billingModel: string | null;
  priceIdPresent: boolean | null;
  entitlementKeys: string[];
  priceOptionKeys: string[];
  startPages: string[];
  planning: 'linked' | 'not_planned_here' | 'draft_without_cms';
  links: {
    offers: '/admin/offers';
    startPages: '/admin/start-pages';
    navigationPricing: '/admin/navigation-pricing';
  };
}

export interface CatalogReconciliation {
  queried: boolean;
  source: string;
  limitation: string;
  cmsCount: number | null;
  commercialCount: number;
  rows: CatalogRow[];
}

const LINKS = {
  offers: '/admin/offers',
  startPages: '/admin/start-pages',
  navigationPricing: '/admin/navigation-pricing',
} as const;

const LIVE_REASON =
  'CMS active means checkout can select the offer. It is not commercial live availability. Live activation stays unauthorized.';

export function catalogNotQueried(limitation: string, commercialCount: number): CatalogReconciliation {
  return {
    queried: false,
    source: 'public.offers was not queried',
    limitation,
    cmsCount: null,
    commercialCount,
    rows: [],
  };
}

export function reconcileCatalog(cmsOffers: CmsCatalogOffer[], commercial: OfferView[]): CatalogReconciliation {
  const rows: CatalogRow[] = [];
  for (let index = 0; index < cmsOffers.length; index += 1) {
    const offer = cmsOffers[index];
    rows.push({
      offerKey: offer.offerKey,
      cmsName: offer.name,
      commercialName: null,
      cmsActive: offer.cmsActive,
      liveAvailability: 'not_live',
      liveReason: LIVE_REASON,
      billingModel: offer.billingModel,
      priceIdPresent: offer.hasStripePrice || offer.hasPhasePrices,
      entitlementKeys: offer.entitlementKeys,
      priceOptionKeys: offer.priceOptions.map((option) => option.key),
      startPages: offer.startPages.map((page) => page.slug),
      planning: 'not_planned_here',
      links: LINKS,
    });
  }
  for (let index = 0; index < commercial.length; index += 1) {
    const offer = commercial[index];
    const existing = rows.find((row) => row.offerKey === offer.offerKey);
    if (existing) {
      existing.commercialName = offer.name;
      existing.planning = 'linked';
    } else {
      rows.push({
        offerKey: offer.offerKey,
        cmsName: null,
        commercialName: offer.name,
        cmsActive: null,
        liveAvailability: 'not_live',
        liveReason: LIVE_REASON,
        billingModel: null,
        priceIdPresent: null,
        entitlementKeys: [],
        priceOptionKeys: [],
        startPages: [],
        planning: 'draft_without_cms',
        links: LINKS,
      });
    }
  }
  rows.sort((left, right) => left.offerKey.localeCompare(right.offerKey));
  return {
    queried: true,
    source: 'public.offers, public.price_options, public.offer_entitlements, public.start_pages',
    limitation:
      'This panel reads the CMS catalog. It does not copy offers into commercial_offers and it does not change checkout.',
    cmsCount: cmsOffers.length,
    commercialCount: commercial.length,
    rows,
  };
}
