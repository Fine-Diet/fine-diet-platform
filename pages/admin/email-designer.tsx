import Head from 'next/head';
import type { GetServerSideProps } from 'next';
import { HybridDesigner } from '@/components/admin/HybridDesigner';
import { isAuthRedirect, requireCampaignEditorFromSSR } from '@/lib/campaigns/campaignAdminAuth';
import { campaignSequenceHref, singleCampaignHref, type DesignerVersion } from '@/lib/campaigns/designerEntry';
import { designerEnabled, readInitialDesigner } from '@/lib/campaigns/hybridServer';

type Props = { scope:string; initial:DesignerVersion };
export default function EmailDesignerPage({scope, initial}:Props) {
  const [kind,id,key] = scope.split(':');
  const back = kind === 'single' ? singleCampaignHref(id) : campaignSequenceHref(id,key);
  return <main className="min-h-screen bg-gray-50">
    <Head><title>{initial.name+' · Email designer V2'}</title><meta name="robots" content="noindex,nofollow"/></Head>
    <HybridDesigner key={scope} scope={scope} initial={initial}/>
    <div className="mx-auto max-w-[1420px] px-4 pb-10 text-sm text-gray-800">
      <a href={back}>← Return to builder</a>
    </div>
  </main>;
}

export const getServerSideProps:GetServerSideProps<Props> = async context => {
  context.res.setHeader('Cache-Control','private, no-store');
  if (!designerEnabled()) return {notFound:true};
  const auth = await requireCampaignEditorFromSSR(context);
  if (isAuthRedirect(auth)) {
    if (auth.redirect.destination.startsWith('/login?')) {
      auth.redirect.destination = '/login?ctx=generic&redirect='+encodeURIComponent(context.resolvedUrl);
    }
    return auth;
  }
  const scope = String(context.query.scope || '');
  const initial = await readInitialDesigner(scope);
  if (!initial) return {notFound:true};
  return {props:{scope,initial:JSON.parse(JSON.stringify(initial))}};
};
