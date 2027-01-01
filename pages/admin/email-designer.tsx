import Head from 'next/head';
import Link from 'next/link';
import type { GetServerSideProps } from 'next';
import { HybridDesigner } from '@/components/admin/HybridDesigner';
import { isAuthRedirect, requireCampaignEditorFromSSR } from '@/lib/campaigns/campaignAdminAuth';
import type { Hybrid } from '@/lib/campaigns/hybrid';
import { designerEnabled, readVersion, sourceFor } from '@/lib/campaigns/hybridServer';

type Props = { scope:string; initial:{ name:string; design:Hybrid; revision:number; savedAt:string|null } };
export default function EmailDesignerPage({scope, initial}:Props) {
  const [kind,id] = scope.split(':');
  const back = kind === 'single' ? '/admin/campaigns/'+id : '/admin/campaign-landings/'+id+'/emails';
  return <main className="min-h-screen bg-gray-50">
    <Head><title>{initial.name} · Email designer V2</title><meta name="robots" content="noindex,nofollow"/></Head>
    <HybridDesigner key={scope} scope={scope} initial={initial}/>
    <div className="mx-auto max-w-[1420px] px-4 pb-10 text-sm text-gray-800">
      <Link href={back}>← Return to builder</Link>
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
  const source = await sourceFor(scope);
  if (!source) return {notFound:true};
  const saved = await readVersion(scope);
  const initial = { name:source.name, ...(saved || {design:source.design,revision:0,savedAt:null}) };
  return {props:{scope,initial:JSON.parse(JSON.stringify(initial))}};
};
