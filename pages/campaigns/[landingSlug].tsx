/**
 * Public campaign landing.
 *
 * Route: /campaigns/[landingSlug]
 *
 * Reads one consistent published landing + composition pair. Draft rows are
 * never used as a public fallback. Missing, mismatched, or invalid pairs 404.
 * Assessment, checkout, unapproved public links, and disallowed module types
 * stay fail-closed. The route itself remains held unless
 * CAMPAIGN_PUBLIC_LANDING_ENABLED=true.
 */

import type { GetServerSideProps } from 'next';
import Head from 'next/head';

import { ModuleRenderer } from '@/components/modules/ModuleRenderer';
import { guardCampaignCompositionCtas, type CampaignCtaAssessmentState } from '@/lib/campaigns/campaignCtaGuard';
import { findDisallowedCampaignModules } from '@/lib/campaigns/campaignModuleAllowlist';
import { getPublishedCampaignSnapshot } from '@/lib/campaigns/campaignPublishApi';
import {
  isCampaignPublicLandingEnabled,
  parseCampaignPublicSlug,
} from '@/lib/campaigns/campaignPublicRoute';
import type { CampaignLandingRecord } from '@/lib/campaigns/campaignLandingTypes';
import type { PageComposition } from '@/lib/modules/types';

interface Props {
  landing: Pick<CampaignLandingRecord, 'title' | 'landingSlug' | 'status'>;
  composition: PageComposition;
  cta: CampaignCtaAssessmentState;
}

export default function CampaignPublicLandingPage({ landing, composition, cta }: Props) {
  return (
    <>
      <Head>
        <title>{landing.title}</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      {(cta.held || cta.checkoutHeld) && (
        <div id="campaign-cta-held" className="bg-amber-50 border-b border-amber-200 px-4 py-3 text-sm text-amber-900">
          {cta.held ? `${cta.reason} ` : ''}
          {cta.checkoutReason} Stored assessment destination remains{' '}
          <span className="font-mono">{cta.intendedHref}</span>.
        </div>
      )}
      <main className="min-h-screen bg-neutral-0">
        {composition.modules.length > 0 ? (
          <ModuleRenderer composition={composition} />
        ) : (
          <div className="max-w-2xl mx-auto px-6 py-20 text-center">
            <h1 className="text-xl font-semibold text-gray-900">{landing.title}</h1>
          </div>
        )}
      </main>
    </>
  );
}

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  if (!isCampaignPublicLandingEnabled()) {
    return { notFound: true };
  }

  const landingSlug = parseCampaignPublicSlug(context.params?.landingSlug);
  if (!landingSlug) return { notFound: true };

  const snapshot = await getPublishedCampaignSnapshot(landingSlug);
  if (!snapshot) return { notFound: true };
  if (findDisallowedCampaignModules(snapshot.composition.modules).length > 0) {
    return { notFound: true };
  }

  const guarded = guardCampaignCompositionCtas(snapshot.composition, snapshot.landing);
  return {
    props: {
      // Next.js serializes page props. Never spread a CMS record here, even
      // when reading an older publication with internal approval fields.
      landing: {
        title: snapshot.landing.title,
        landingSlug: snapshot.landing.landingSlug,
        status: snapshot.landing.status,
      },
      composition: guarded.composition,
      cta: guarded.cta,
    },
  };
};
