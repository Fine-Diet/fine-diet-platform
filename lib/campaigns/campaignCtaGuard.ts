/**
 * Campaign CTA safety for draft preview and published landings.
 *
 * Assessment destinations stay held unless the assessment is registered and
 * publicly active. Checkout and Stripe destinations stay held independently of
 * assessment activation. Stored hrefs are rewritten at render time and are
 * never treated as a checkout or assessment release.
 */

import { getAssessmentEntry, isSupportedAssessmentSlug } from '@/lib/assessments/assessmentRegistry';
import type { PageComposition } from '@/lib/modules/types';
import {
  intendedAssessmentHref,
  type CampaignLandingRecord,
} from './campaignLandingTypes';

export const HELD_CTA_HREF = '#campaign-cta-held';

const HREF_KEYS = new Set([
  'href',
  'ctaHref',
  'ctaPrimaryHref',
  'ctaSecondaryHref',
  'ctaDestination',
]);

export interface CampaignCtaAssessmentState {
  assessmentSlug: string;
  registered: boolean;
  publicActive: boolean;
  intendedHref: string;
  held: boolean;
  checkoutHeld: boolean;
  reason: string | null;
  checkoutReason: string;
}

export const CHECKOUT_HELD_REASON =
  'Checkout remains disabled. Campaign landings cannot start checkout, Stripe, or paid entitlement.';

export function resolveCampaignCtaState(
  landing: Pick<CampaignLandingRecord, 'assessmentSlug' | 'destinationMode'>,
): CampaignCtaAssessmentState {
  const intendedHref = intendedAssessmentHref(
    landing.assessmentSlug,
    landing.destinationMode ?? 'first-question',
  );
  const entry = getAssessmentEntry(landing.assessmentSlug);
  const publicActive = isSupportedAssessmentSlug(landing.assessmentSlug);
  const checkoutHeld = true;

  if (!entry) {
    return {
      assessmentSlug: landing.assessmentSlug,
      registered: false,
      publicActive: false,
      intendedHref,
      held: true,
      checkoutHeld,
      reason: `Assessment "${landing.assessmentSlug}" is not registered on this release. Preview CTAs are held.`,
      checkoutReason: CHECKOUT_HELD_REASON,
    };
  }

  if (!publicActive) {
    return {
      assessmentSlug: landing.assessmentSlug,
      registered: true,
      publicActive: false,
      intendedHref,
      held: true,
      checkoutHeld,
      reason: `Assessment "${landing.assessmentSlug}" is not publicly active. Preview CTAs are held.`,
      checkoutReason: CHECKOUT_HELD_REASON,
    };
  }

  return {
    assessmentSlug: landing.assessmentSlug,
    registered: true,
    publicActive: true,
    intendedHref,
    held: false,
    checkoutHeld,
    reason: null,
    checkoutReason: CHECKOUT_HELD_REASON,
  };
}

function isAssessmentHref(href: string, assessmentSlug: string): boolean {
  const normalized = href.trim();
  return (
    normalized === `/assessments/${assessmentSlug}` ||
    normalized.startsWith(`/assessments/${assessmentSlug}/`) ||
    normalized === `/admin/assessments/${assessmentSlug}` ||
    normalized.startsWith(`/admin/assessments/${assessmentSlug}/`) ||
    normalized === `/lp/${assessmentSlug}`
  );
}

function isCheckoutHref(href: string): boolean {
  const normalized = href.trim().toLowerCase();
  return normalized.includes('/checkout') || normalized.includes('stripe.com');
}

function isAnyAssessmentHref(href: string): boolean {
  const normalized = href.trim().toLowerCase();
  return (
    normalized.startsWith('/assessments/') ||
    normalized.startsWith('/admin/assessments/') ||
    normalized.startsWith('/lp/')
  );
}

function rewriteValue(
  value: unknown,
  assessmentSlug: string,
  holdAssessmentHrefs: boolean,
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => rewriteValue(item, assessmentSlug, holdAssessmentHrefs));
  }
  if (!value || typeof value !== 'object') return value;

  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (typeof child === 'string' && HREF_KEYS.has(key)) {
      const shouldHold =
        isCheckoutHref(child) ||
        (holdAssessmentHrefs && (isAssessmentHref(child, assessmentSlug) || isAnyAssessmentHref(child))) ||
        (!holdAssessmentHrefs && isAnyAssessmentHref(child) && !isAssessmentHref(child, assessmentSlug));
      next[key] = shouldHold ? HELD_CTA_HREF : child;
    } else {
      next[key] = rewriteValue(child, assessmentSlug, holdAssessmentHrefs);
    }
  }
  return next;
}

export function guardCampaignCompositionCtas(
  composition: PageComposition,
  landing: Pick<CampaignLandingRecord, 'assessmentSlug' | 'destinationMode'>,
): { composition: PageComposition; cta: CampaignCtaAssessmentState } {
  const cta = resolveCampaignCtaState(landing);

  return {
    cta,
    composition: {
      ...composition,
      modules: composition.modules.map((mod) => ({
        ...mod,
        content: rewriteValue(mod.content, landing.assessmentSlug, cta.held),
      })) as PageComposition['modules'],
    },
  };
}
