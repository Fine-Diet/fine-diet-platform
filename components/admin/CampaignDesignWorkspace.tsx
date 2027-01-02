import Head from 'next/head';
import { HybridDesigner } from './HybridDesigner';
import type { DesignerVersion } from '@/lib/campaigns/designerEntry';

type Props={
  scope:string; initial:DesignerVersion; backHref:string; backLabel:string; legacyHref:string;
  messages?:{key:string;subject:string;href:string}[]; activeKey?:string;
};

/**
 * Campaign-native shell only: the actual V2 controls, revision state, media,
 * legal text, and proof panel are always the same HybridDesigner as standalone.
 * Native document navigation deliberately preserves its beforeunload guard.
 */
export function CampaignDesignWorkspace({scope,initial,backHref,backLabel,legacyHref,messages,activeKey}:Props){
  return <main className="min-h-screen bg-gray-50">
    <Head><title>{initial.name+' · Email designer V2'}</title><meta name="robots" content="noindex,nofollow"/></Head>
    <nav aria-label="Campaign email workspace" className="mx-auto max-w-[1420px] px-4 pt-24 text-sm text-gray-800">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <a className="underline" href={backHref}>← {backLabel}</a>
        <a className="rounded-lg border border-gray-300 bg-white px-4 py-2" href={legacyHref}>Campaign settings &amp; original draft</a>
      </div>
      {messages&&<div aria-label="Sequence messages" className="mt-4 flex flex-wrap gap-2">
        {messages.map(message=><a key={message.key} href={message.href} title={message.subject}
          aria-current={activeKey===message.key?'page':undefined}
          className={'rounded-lg border px-3 py-2 '+(activeKey===message.key?'bg-gray-900 text-white':'bg-white text-gray-800')}>{message.key}</a>)}
      </div>}
    </nav>
    <HybridDesigner key={scope} scope={scope} initial={initial} embedded/>
  </main>;
}
