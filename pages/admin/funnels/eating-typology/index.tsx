/**
 * Protected Eating Typology campaign landing review.
 * Uses the real public runtime ModuleRenderer and a code-versioned draft
 * composition. Authentication is identical to the Eating Typology review runner.
 *
 * This review URL must NOT be linked from public marketing surfaces.
 */
import type { GetServerSideProps } from 'next';
import Head from 'next/head';
import Link from 'next/link';
import { getCurrentUserWithRoleFromSSR } from '@/lib/authServer';
import { ModuleRenderer } from '@/components/modules/ModuleRenderer';
import { getComposition } from '@/lib/modules/compositionApi';
import type { PageComposition } from '@/lib/modules/types';

interface Props {
  allowed: boolean;
  composition: PageComposition | null;
}

export default function EatingTypologyFunnelReview({ allowed, composition }: Props) {
  if (!allowed || !composition) {
    return (
      <>
        <Head><title>Fine Diet · Restricted Funnel Preview</title><meta name="robots" content="noindex,nofollow,noarchive" /></Head>
        <main className="min-h-screen bg-stone-100 px-6 py-20 text-center">
          <h1 className="text-3xl font-semibold text-stone-800">Internal funnel review</h1>
          <p className="mt-4 text-stone-600">Fine Diet editor or admin access is required.</p>
        </main>
      </>
    );
  }

  return (
    <>
      <Head>
        <title>[Review] Discover Your Nutrition Type · Fine Diet</title>
        <meta name="robots" content="noindex,nofollow,noarchive" />
      </Head>
      <div className="relative z-[70] flex flex-wrap items-center justify-between gap-3 border-b border-amber-300 bg-amber-100 px-6 py-3 text-sm text-amber-950">
        <div>
          <strong>Funnel V1 · internal review only</strong>
          <span className="ml-2">No prospect collection, email sends or checkout.</span>
        </div>
        <nav aria-label="Funnel review links" className="flex flex-wrap items-center gap-4 font-medium">
          <Link className="underline underline-offset-2" href="/admin/funnels/eating-typology">Landing page</Link>
          <Link className="underline underline-offset-2" href="/admin/assessments/eating-typology/start">Assessment</Link>
          <Link className="underline underline-offset-2" href="/admin/funnels/eating-typology/emails">Email drafts</Link>
        </nav>
      </div>
      <main className="min-h-screen bg-brand-900">
        <ModuleRenderer composition={composition} layout="flat" />
      </main>
    </>
  );
}

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const user = await getCurrentUserWithRoleFromSSR(context);
  const allowed = user?.role === 'editor' || user?.role === 'admin';
  if (!allowed) return { props: { allowed: false, composition: null } };
  const composition = await getComposition('discover-your-nutrition-type');
  return { props: { allowed: true, composition } };
};
