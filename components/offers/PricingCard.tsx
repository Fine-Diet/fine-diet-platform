/**
 * PricingCard — renders a single price option from a frontend-safe
 * `PricingCardDTO` using FIXED OPTIONAL ZONES.
 *
 * Zone order (each optional except where noted):
 *   Eyebrow, PlanHeaderZone (title required + inline badges), PriceDisplayZone
 *   (primaryPrice required + suffix/qualifier), SavingsCompareZone,
 *   DescriptionZone, TrialOrIntroZone, InclusionZone, BillingDisclosureZone,
 *   CTA and fine print. Mobile puts multi-rate choices above the CTA.
 *
 * Optional zones render only when real content exists. Missing display data must
 * collapse naturally instead of reserving vertical space.
 *
 * The CTA submits IDENTIFIERS only (offer_key + price_option_key) by linking
 * into the existing /buy flow. It never carries prices; billing truth is
 * resolved server-side at checkout.
 */

import type { ReactNode } from 'react';
import Link from 'next/link';
import type { PricingCardDTO } from '@/lib/access/pricingCardDTO';
import { ctaAttributes } from '@/lib/marketing/cta';

// Legacy offers supply the same display fields without a checkout mode.
export type DisplayCard = Omit<PricingCardDTO, 'behavior'> & {
  behavior: Pick<PricingCardDTO['behavior'], 'isFeatured' | 'isDisabled'>;
};

export function Rate({ card: { zones } }: { card: DisplayCard }) {
  return (
    <>
      <span className="block text-xl font-light leading-5">{zones.primaryPrice} {zones.primarySuffix}</span>
      {zones.billingQualifier && <span className="block text-sm font-light">{zones.billingQualifier}</span>}
    </>
  );
}

export interface PricingCardProps {
  card: DisplayCard;
  highlight?: boolean;
  /** Compact view only. Multiple payment choices replace the single rate. */
  children?: ReactNode;
  placement?: string;
  source?: string;
  /** Override the CTA destination; defaults to a /buy link with identifiers. */
  href?: string;
  /** `light` matches the /start cream-sheet pricing section; `dark` is the default. */
  variant?: 'light' | 'dark' | 'compact';
  className?: string;
}

function buildBuyHref(
  card: DisplayCard,
  placement?: string,
  source?: string,
): string {
  const params = new URLSearchParams();
  if (card.priceOptionKey) params.set('price_option', card.priceOptionKey);
  if (placement) params.set('placement', placement);
  if (source) params.set('source', source);
  const qs = params.toString();
  return `/buy/${card.offerKey}${qs ? `?${qs}` : ''}`;
}

function cleanText(value?: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function cleanList(values?: string[]): string[] {
  return (values ?? [])
    .map((value) => value.trim())
    .filter((value): value is string => value.length > 0);
}

export default function PricingCard({
  card,
  placement = 'start-plan',
  source = 'start',
  href,
  variant = 'dark',
  highlight = card.behavior.isFeatured,
  children,
  className = '',
}: PricingCardProps) {
  const { zones, behavior } = card;
  const isDisabled = Boolean(behavior.isDisabled);
  const ctaHref = href ?? buildBuyHref(card, placement, source);
  const isLight = variant !== 'dark';
  const compact = variant === 'compact';

  const eyebrow = cleanText(zones.eyebrow);
  const badge = cleanText(zones.badge);
  const savingsBadge = cleanText(zones.savingsBadge);
  const description = cleanText(zones.description);
  const primarySuffix = cleanText(zones.primarySuffix);
  const billingQualifier = cleanText(zones.billingQualifier);
  const compareAt = cleanText(zones.compareAt);
  const savingsLine = cleanText(zones.savingsLine);
  const trialCallout = cleanText(zones.trialCallout);
  const introCallout = cleanText(zones.introCallout);
  const inclusionHeading = cleanText(zones.inclusionHeading);
  const inclusionBullets = cleanList(zones.inclusionBullets);
  const billingDisclosure = cleanText(zones.billingDisclosure);
  const finePrint = cleanText(zones.finePrint);
  const ctaLabel = cleanText(zones.ctaLabel);
  const primaryPrice = cleanText(zones.primaryPrice) ?? zones.primaryPrice;
  const title = cleanText(zones.title) ?? zones.title;

  const hasBadges = Boolean(badge || savingsBadge);
  const priceMeta = [primarySuffix, billingQualifier].filter(Boolean).join(' / ');
  const hasCompareLine = Boolean(compareAt || savingsLine);
  const hasCallouts = Boolean(trialCallout || introCallout);
  const hasInclusions = Boolean(inclusionHeading || inclusionBullets.length > 0);

  const shellClass = compact
    ? 'text-neutral-900'
    : isLight
      ? 'flex flex-col rounded-[1.75rem] bg-neutral-900/[0.07] p-10 text-neutral-900'
      : `rounded-[1.75rem] border p-8 sm:p-10 text-white ${behavior.isFeatured ? 'border-denim-300/70 bg-white/[0.07]' : 'border-white/10 bg-white/[0.04]'}`;
  const zoneSpacing = compact ? 'mt-3' : 'mt-5';
  const bodyClass = compact ? 'font-light leading-5' : isLight ? 'text-neutral-900 leading-6' : 'text-white/70 leading-6';
  const mutedClass = isLight ? 'text-neutral-500 font-light' : 'text-white/60';
  const badgeClass = isLight ? 'border-neutral-900/70' : 'border-white/50';
  const buttonColor = !isLight
    ? 'bg-denim-500 text-white hover:bg-denim-400'
    : compact || highlight
      ? 'bg-neutral-900 text-white hover:bg-brand-700'
      : 'bg-neutral-900/15 text-neutral-900 hover:bg-neutral-900/25';
  const ctaClass = `inline-flex w-full items-center justify-center rounded-full px-5 ${compact ? 'py-3' : 'py-4'} text-center text-base font-semibold transition-colors focus-visible:outline-offset-4 ${buttonColor}`;

  return (
    <div className={`min-w-0 antialiased ${shellClass} ${isDisabled ? 'opacity-60' : ''} ${className}`}>
      {/* Eyebrow */}
      {!compact && eyebrow && (
        <p className={`text-sm leading-5 antialiased ${mutedClass}`}>
          {eyebrow}
        </p>
      )}

      {/* PlanHeaderZone */}
      <div className={`${eyebrow || compact ? 'mt-2' : ''} flex flex-wrap items-center gap-x-3 gap-y-2 empty:hidden`}>
        {!compact && <h3 className="text-2xl font-semibold leading-tight">{title}</h3>}
        {hasBadges && (
          <div className="flex flex-wrap items-center gap-2">
            {badge && (
              <span className={`inline-flex rounded-full border px-2.5 text-sm font-semibold leading-5 ${badgeClass}`}>
                {badge}
              </span>
            )}
            {savingsBadge && (
              <span className={`inline-flex rounded-full border px-2.5 text-sm font-semibold leading-5 ${badgeClass}`}>
                {savingsBadge}
              </span>
            )}
          </div>
        )}
      </div>

      {/* PriceDisplayZone */}
      {compact ? (
        !children && (
          <div className="mt-3 rounded-2xl border border-neutral-900/30 px-3 py-2.5">
            <Rate card={card} />
          </div>
        )
      ) : (
        <div className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="text-5xl font-light leading-none tracking-[-0.06em]">{primaryPrice}</span>
          {priceMeta && <span className={`text-sm leading-5 ${mutedClass}`}>{priceMeta}</span>}
        </div>
      )}

      {/* SavingsCompareZone */}
      {hasCompareLine && (
        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          {compareAt && (
            <span className={`text-sm leading-5 antialiased ${mutedClass}`}>
              Compare at <span className="line-through">{compareAt}</span>
            </span>
          )}
          {savingsLine && (
            <span className={`text-sm leading-5 antialiased ${mutedClass}`}>
              {savingsLine}
            </span>
          )}
        </div>
      )}

      {/* DescriptionZone */}
      {description && (
        <p className={`${zoneSpacing} text-base ${bodyClass}`}>
          {description}
        </p>
      )}

      {/* TrialOrIntroZone */}
      {hasCallouts && (
        <div className={`${zoneSpacing} space-y-1`}>
          {trialCallout && (
            <p className={`text-base ${bodyClass}`}>
              {trialCallout}
            </p>
          )}
          {introCallout && (
            <p className={`text-base ${bodyClass}`}>
              {introCallout}
            </p>
          )}
        </div>
      )}

      {/* InclusionZone */}
      {hasInclusions && (
        <div className={zoneSpacing}>
          {inclusionHeading && (
            <p className={`text-base ${bodyClass}`}>
              {inclusionHeading}
            </p>
          )}
          {inclusionBullets.length > 0 && (
            <ul className={`${inclusionHeading ? 'mt-1' : ''} list-disc space-y-0.5 pl-5`}>
              {inclusionBullets.map((bullet) => (
                <li
                  key={bullet}
                  className={`text-base ${bodyClass}`}
                >
                  {bullet}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* BillingDisclosureZone */}
      {billingDisclosure && (
        <p className={`${zoneSpacing} text-base ${bodyClass}`}>
          {billingDisclosure}
        </p>
      )}

      {compact && children}

      {/* Keep desktop buttons aligned and mobile reassurance under the CTA. */}
      {variant === 'light' && finePrint && (
        <p className={`mt-3 text-sm leading-4 ${mutedClass}`}>{finePrint}</p>
      )}
      {ctaLabel && (
        <div className={compact ? 'pt-4' : 'mt-auto pt-6'}>
          {isDisabled ? (
            <span aria-disabled="true" className="inline-flex w-full cursor-not-allowed items-center justify-center rounded-full bg-neutral-900/10 px-5 py-3 text-center text-base font-semibold">
              {ctaLabel}
            </span>
          ) : (
            <Link href={ctaHref} {...ctaAttributes(ctaHref)} className={ctaClass}>
              {ctaLabel}
            </Link>
          )}
        </div>
      )}

      {/* FinePrintZone */}
      {variant !== 'light' && finePrint && (
        <p className={`mt-3 text-sm leading-4 antialiased ${mutedClass}`}>
          {finePrint}
        </p>
      )}
    </div>
  );
}
