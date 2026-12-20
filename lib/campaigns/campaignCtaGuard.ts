/**
 * Campaign CTA safety for draft preview.
 *
 * Stored compositions may point at a public assessment runner that is not
 * activated. Preview must never send an editor through a broken or unreleased
 * public path. Guard rewrites those hrefs to a held in-preview anchor.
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
  reason: string | null;
}

export function resolveCampaignCtaState(
  landing: Pick<CampaignLandingRecord, 'assessmentSlug' | 'destinationMode'>,
): CampaignCtaAssessmentState {
  const intendedHref = intendedAssessmentHref(
    landing.assessmentSlug,
    landing.destinationMode ?? 'first-question',
  );
  const entry = getAssessmentEntry(landing.assessmentSlug);
  const publicActive = isSupportedAssessmentSlug(landing.assessmentSlug);

  if (!entry) {
    return {
      assessmentSlug: landing.assessmentSlug,
      registered: false,
      publicActive: false,
      intendedHref,
      held: true,
      reason: `Assessment "${landing.assessmentSlug}" is not registered on this release. Preview CTAs are held.`,
    };
  }

  if (!publicActive) {
    return {
      assessmentSlug: landing.assessmentSlug,
      registered: true,
      publicActive: false,
      intendedHref,
      held: true,
      reason: `Assessment "${landing.assessmentSlug}" is not publicly active. Preview CTAs are held.`,
    };
  }

  return {
    assessmentSlug: landing.assessmentSlug,
    registered: true,
    publicActive: true,
    intendedHref,
    held: false,
    reason: null,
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

function isUnsafePublicHref(href: string): boolean {
  const normalized = href.trim().toLowerCase();
  return (
    normalized.includes('/checkout') ||
    normalized.includes('stripe.com') ||
    normalized.startsWith('/assessments/')
  );
}

function rewriteValue(
  value: unknown,
  assessmentSlug: string,
  holdAllAssessmentHrefs: boolean,
): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => rewriteValue(item, assessmentSlug, holdAllAssessmentHrefs));
  }
  if (!value || typeof value !== 'object') return value;

  const next: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (typeof child === 'string' && HREF_KEYS.has(key)) {
      const shouldHold =
        isAssessmentHref(child, assessmentSlug) ||
        (holdAllAssessmentHrefs && isUnsafePublicHref(child));
      next[key] = shouldHold ? HELD_CTA_HREF : child;
    } else {
      next[key] = rewriteValue(child, assessmentSlug, holdAllAssessmentHrefs);
    }
  }
  return next;
}

export function guardCampaignCompositionCtas(
  composition: PageComposition,
  landing: Pick<CampaignLandingRecord, 'assessmentSlug' | 'destinationMode'>,
): { composition: PageComposition; cta: CampaignCtaAssessmentState } {
  const cta = resolveCampaignCtaState(landing);
  if (!cta.held) {
    return { composition, cta };
  }

  return {
    cta,
    composition: {
      ...composition,
      modules: composition.modules.map((mod) => ({
        ...mod,
        content: rewriteValue(mod.content, landing.assessmentSlug, true),
      })) as PageComposition['modules'],
    },
  };
}
