import type { GetServerSideProps } from 'next';
import Head from 'next/head';
import Link from 'next/link';

import { ModuleRenderer } from '@/components/modules/ModuleRenderer';
import { isAuthRedirect, requireCampaignEditorFromSSR } from '@/lib/campaigns/campaignAdminAuth';
import { getCampaignCompositionForPreview, getCampaignLandingDraft } from '@/lib/campaigns/campaignLandingApi';
import { guardCampaignCompositionCtas, type CampaignCtaAssessmentState } from '@/lib/campaigns/campaignCtaGuard';
import { filterCampaignPublicModules, uniqueCampaignModuleTypes } from '@/lib/campaigns/campaignModuleAllowlist';
import type { CampaignLandingRecord } from '@/lib/campaigns/campaignLandingTypes';
import type { PageComposition } from '@/lib/modules/types';

interface Props {
  landing: CampaignLandingRecord;
  composition: PageComposition | null;
  cta: CampaignCtaAssessmentState;
  heldModuleTypes: string[];
}

export default function CampaignLandingPreview({ landing, composition, cta, heldModuleTypes }: Props) {
  return (
    <>
      <Head>
        <title>{`[Preview] ${landing.title}`}</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <div className="sticky top-0 z-[999] flex items-center justify-between gap-4 bg-amber-400 px-4 py-2 text-sm font-medium text-amber-900">
        <div className="flex items-center gap-3">
          <span className="font-semibold">Campaign draft preview</span>
          <span className="rounded-full bg-amber-600 px-2 py-0.5 text-xs font-semibold text-white">draft</span>
          <span className="font-mono text-xs opacity-70">{landing.landingSlug}</span>
        </div>
        <div className="flex items-center gap-4">
          <Link href={`/admin/campaign-landings/${landing.landingSlug}`} className="hover:underline">Edit metadata</Link>
          <Link href={`/admin/campaign-landings/${landing.landingSlug}/composition`} className="hover:underline">Edit modules</Link>
          <Link href="/admin/campaign-landings" className="hover:underline">← All campaigns</Link>
        </div>
      </div>
      {(cta.held || cta.checkoutHeld) && (
        <div id="campaign-cta-held" className="bg-amber-50 border-b border-amber-200 px-4 py-3 text-sm text-amber-900">
          {cta.held ? `${cta.reason} ` : ''}
          {cta.checkoutReason} Stored CTA destination remains <span className="font-mono">{cta.intendedHref}</span>. Preview links are held and do not open the public assessment, checkout, or email send path.
        </div>
      )}
      {heldModuleTypes.length > 0 && (
        <div id="campaign-modules-held" className="bg-amber-50 border-b border-amber-200 px-4 py-3 text-sm text-amber-900">
          Held from preview: {heldModuleTypes.join(', ')}. Resolver, checkout, waitlist, access-code, and billing modules are omitted and cannot publish.
        </div>
      )}
      <main className="min-h-screen bg-neutral-0">
        {composition && composition.modules.length > 0 ? (
          <ModuleRenderer composition={composition} />
        ) : (
          <div className="max-w-2xl mx-auto px-6 py-20 text-center">
            <h1 className="text-xl font-semibold text-gray-900">No renderable modules yet</h1>
            <p className="mt-2 text-sm text-gray-500">Add valid modules in the composition editor to preview this draft.</p>
          </div>
        )}
      </main>
    </>
  );
}

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const auth = await requireCampaignEditorFromSSR(context);
  if (isAuthRedirect(auth)) return auth;
  const landingSlug = String(context.params?.landingSlug ?? '');
  const landing = await getCampaignLandingDraft(landingSlug);
  if (!landing) return { notFound: true };
  const composition = await getCampaignCompositionForPreview(landingSlug);
  const filtered = composition
    ? filterCampaignPublicModules(composition.modules)
    : { allowed: [], held: [] };
  const previewComposition = composition
    ? { ...composition, modules: filtered.allowed }
    : null;
  const guarded = previewComposition
    ? guardCampaignCompositionCtas(previewComposition, landing.data)
    : { composition: null, cta: guardCampaignCompositionCtas({ key: 'empty', modules: [] }, landing.data).cta };
  return {
    props: {
      landing: landing.data,
      composition: guarded.composition,
      cta: guarded.cta,
      heldModuleTypes: uniqueCampaignModuleTypes(filtered.held),
    },
  };
};
