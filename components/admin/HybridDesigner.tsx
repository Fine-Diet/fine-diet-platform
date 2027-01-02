import { useEffect, useState } from 'react';
import type { DesignerVersion } from '@/lib/campaigns/designerEntry';
import { AssetButton, ColorSelect } from './EmailDesigner';
import { EmailProofPanel } from './EmailProofPanel';
import { spaces, surfaces, tones, type EmailAsset, type EmailSurface, type EmailTheme, type HexColor } from '@/lib/campaigns/emailDesign';
import { block, blockTypes, imageDestination, headers, footers, rowGaps, iconSizes, textSizes, newLegalFooter, legalSizes, hybridSchema, isService, proofReady, type Block, type Hybrid } from '@/lib/campaigns/hybrid';
import { DesignLibrary } from './DesignLibrary';
import { templateDesign,type LibraryRow } from '@/lib/campaigns/designLibrary';
import { layouts } from '@/lib/campaigns/hybridLayouts';
import { renderHybrid } from '@/lib/campaigns/renderHybrid';

const field='block mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900';
const btn='rounded-lg bg-white border border-gray-300 px-3 py-2 text-sm text-gray-800 hover:bg-gray-100 disabled:opacity-40';
const card='space-y-3 rounded-xl border border-gray-200 bg-white p-4';
const grid='grid grid-cols-2 gap-3';
const summary='cursor-pointer font-semibold capitalize';
function input(label:string,value:string,set:(s:string)=>void,rows=0){
  return <label className="block min-w-0">{label}
    {rows?<textarea className={field} value={value} rows={rows} onChange={e=>set(e.target.value)}/>:
      <input className={field} value={value} onChange={e=>set(e.target.value)}/>}
  </label>;
}
function pick<T extends number|string>(label:string,v:T,items:readonly T[],set:(n:T)=>void){
  return <label className="block min-w-0">{label}
    <select className={field} value={v} onChange={e=>set(items[e.target.selectedIndex])}>
      {items.map(i=><option key={i} value={i}>{i==='gallery'?'Gallery · two images':i}</option>)}
    </select></label>;
}
function layout(m:Pick<Block,'align'|'surface'|'top'|'bottom'|'inset'>,patch:(p:Partial<Pick<Block,'align'|'surface'|'top'|'bottom'|'inset'>>)=>void){
  return <div className={grid}>
    <ColorSelect<EmailSurface> label="Background" value={m.surface} options={surfaces} set={surface=>patch({surface})}/>
    {pick<Block['align']>('Align',m.align,['left','center','right'] as const,align=>patch({align}))}
    {(['top','bottom','inset'] as const).map(k=><div key={k} className="capitalize">{pick<Block['inset']>(k,m[k],spaces,v=>patch({[k]:v}))}</div>)}
  </div>;
}
export function HybridDesigner({scope,initial,embedded=false}:{scope:string;initial:DesignerVersion;embedded?:boolean}){
  const [d,setDesign]=useState(initial.design);
  const [version,saved]=useState(initial.revision);
  const [stamp,setStamp]=useState(initial.savedAt);
  const [dirty,flag]=useState(false);
  const [busy,lock]=useState(false);
  const [error,fail]=useState('');
  const [rev,choose]=useState(initial.revision);
  const [width,setWidth]=useState(390);
  const [view,setView]=useState('Images');
  const [name,sample]=useState('');
  const [preset,setPreset]=useState<string>(isService(scope)?'Results notice':'Journal introduction');
  const [rows,setRows]=useState<LibraryRow[]>([]);
  const [ready,setReady]=useState(false);
  async function refresh(){
    const r=await fetch('/api/admin/email-designs/library',{cache:'no-store'});
    const a=await r.json();
    if(!r.ok||!Array.isArray(a.rows))throw Error('Could not load the shared library.');
    setRows(a.rows);setReady(true);
    if(!service){
      const reply=await fetch(api+query+'&library=1',{cache:'no-store'});
      if(reply.ok)list((await reply.json()).library||[]);
    }
  }
  const [undo,setUndo]=useState<{design:Hybrid;dirty:boolean}|null>(null);
  const [arial,setArial]=useState(false);
  const [guides,setGuides]=useState(false);
  const editorial=d.finish==='editorial';
  const [selected,open]=useState('');
  const selectedBody=selected,setSelectedBody=open;
  const [kind,setKind]=useState<Block['type']>('text');
  const selectedKind=kind,setSelectedKind=setKind;
  const [footerKind,setFooterKind]=useState<Block['type']>('social-icons');
  const [footerSelected,setFooterSelected]=useState('');
  const [reuse,selectReuse]=useState('');
  const [part,selectPart]=useState('Append body blocks');
  const [library,list]=useState<{scope:string;revision:number;title:string}[]>([]);
  const service=isService(scope);
  const query='?scope='+encodeURIComponent(scope);
  const api='/api/admin/email-designs';
  const folder='campaigns/v2/'+scope.toLowerCase().replaceAll(':','/');
  const h=d.header,f=d.footer,blocks=d.modules;
  const parsed=hybridSchema.safeParse(d);
  const preview=parsed.success?renderHybrid(parsed.data,view==='Images off',name,{arial:arial&&view==='Images',guides}):null;
  const types:readonly Block['type'][]=service?blockTypes.filter(t=>['text','letter','cta','spacer','divider','disclosure'].includes(t)):blockTypes;
  useEffect(()=>{
    if(!dirty&&!busy)return;
    const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=''};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty,busy]);
  useEffect(()=>{
    refresh().catch(()=>{setReady(false);fail('Library unavailable. Your draft is still editable.')});
  },[query,service,version]);
  function change(p:Partial<Hybrid>){setDesign(prev=>({...prev,...p}));flag(true);fail('')}
  const head=(patch:Partial<typeof h>)=>change({header:{...h,...patch}});
  const foot=(patch:Partial<typeof f>)=>change({footer:{...f,...patch}});
  async function request(mode:'save'|'restore'|'reuse'){
    if(busy)return;
    if(mode==='reuse'&&part!=='Append body blocks'&&!confirm('Replace this part of your working design? Your saved revisions will stay intact.'))return;
    if(mode==='restore'&&dirty&&!confirm('Discard your unsaved changes and load this revision?'))return;
    lock(true);fail('');
    try{
      const path=mode==='reuse'?'?scope='+encodeURIComponent(reuse):query+(mode==='restore'?'&revision='+rev:'');
      const res=await fetch(api+path,mode==='save'?{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({expected:version,design:d})}:{cache:'no-store'});
      const result=await res.json();
      if(!res.ok)throw new Error(result.error||'Unable to complete request');
      if(mode==='save'){
        setUndo(null);saved(result.revision);choose(result.revision);setStamp(result.savedAt);flag(false);
      }else if(mode==='reuse'){
        const other=hybridSchema.parse(result.design);
        if(part==='Copy header')change({header:other.header,finish:other.finish==='editorial'?'editorial':d.finish});
        else if(part==='Copy footer')change({footer:other.footer,finish:other.finish==='editorial'?'editorial':d.finish});
        else if(part==='Copy colors')change({canvas:other.canvas,outer:other.outer});
        else {
          if(blocks.length+other.modules.length>64)throw new Error('Too many blocks to append.');
          change({modules:[...blocks,...other.modules.map(b=>({...b,id:crypto.randomUUID()}))]});
        }
      }else{setUndo(null);setGuides(false);setDesign(result.design);flag(true);open('')}
    }catch(e){fail(e instanceof Error?e.message:'Check your connection.')}
    finally{lock(false)}
  }
  function art(title:string,a:EmailAsset|undefined,set:(a?:EmailAsset)=>void){
    return <div className="space-y-1"><p>{title}</p><AssetButton folder={folder} asset={a} set={set}/>
      {a&&<button type="button" className="text-sm underline" onClick={()=>set()}>Clear image</button>}</div>;
  }
  function fixedArt(section:'header'|'footer'){
    const current=d[section].artwork;
    const set=(artwork:Hybrid['header']['artwork'])=>section==='header'?head({artwork}):foot({artwork});
    return <div className="space-y-2 rounded-lg bg-gray-50 p-3">
      {art('Fixed '+section+' image',current?.asset,asset=>set(asset?{asset,alt:current?.alt||''}:undefined))}
      <p className="text-xs">Full width · 1,200 px recommended. {section==='header'?'Replaces the logo and background. Choose none for artwork alone.':'Replaces the brand or statement. Links and contact stay live.'}</p>
      {current&&input('Image description · required for test',current.alt,alt=>set({...current,alt}))}
    </div>;
  }
  function moduleEditor(section:'body'|'footer'){
    const inFooter=section==='footer';
    const blocks=inFooter?(f.modules||[]):d.modules;
    const limit=inFooter?32:64;
    const selected=inFooter?footerSelected:selectedBody;
    const open=inFooter?setFooterSelected:setSelectedBody;
    const kind=inFooter?footerKind:selectedKind;
    const setKind=inFooter?setFooterKind:setSelectedKind;
    const saveBlocks=(modules:Block[])=>inFooter?foot({modules}):change({modules});
    const insert=(m:Block,i=blocks.length)=>{const next=blocks.slice();next.splice(i,0,m);saveBlocks(next);open(m.id);};
    const move=(i:number,j:number)=>{const next=blocks.slice();next.splice(j,0,...next.splice(i,1));saveBlocks(next);};
    return <>
      <h2 className="pt-3 font-semibold">{section==='body'?'Body':'Footer modules'} · {blocks.length} / {limit}</h2>
      {blocks.map((m,i)=>{
        const patch=(p:Partial<Block>)=>saveBlocks(blocks.map(x=>x.id===m.id?{...x,...p}:x));
        const media=['media','gallery','image','feature','cta','social'].includes(m.type)&&!service;
        const rowModule=m.type==='image-row'||m.type==='social-icons';
        const words=!rowModule&&!['image','spacer','divider','cta'].includes(m.type);
        const picture=(key:'picture'|'second')=>{
          const a=m[key];
          return <div className="space-y-2" key={key}>
            {art(key==='picture'?'Image':'Second image',a?.asset,asset=>patch({[key]:asset?{alt:'',transcript:'',decorative:false,...a,asset}:undefined}))}
            {a&&m.type==='gallery'&&input(key==='picture'?'Image 1 destination · HTTPS URL':'Image 2 destination · HTTPS URL',imageDestination(m,key),href=>patch(key==='picture'?{pictureHref:href}:{secondHref:href}))}
            {a&&<><label><input type="checkbox" checked={a.decorative} onChange={e=>patch({[key]:{...a,decorative:e.target.checked}})}/> Decorative</label>
              {!a.decorative&&<>{input('Alt text',a.alt,alt=>patch({[key]:{...a,alt}}))}
              {input('Text equivalent',a.transcript,transcript=>patch({[key]:{...a,transcript}}),2)}</>}</>}
          </div>;
        };
        return <article className={card} key={m.id}>
          <button className="flex w-full items-center justify-between gap-2 text-left" aria-expanded={selected===m.id} onClick={()=>open(selected===m.id?'':m.id)}>
            <strong className="shrink-0 capitalize">{i+1}. {m.type}{m.hidden?' (hidden)':''}</strong><span className="truncate text-gray-500">{m.title||m.label||m.body||m.picture?.alt}</span><span>{selected===m.id?'−':'+'}</span></button>
          {selected===m.id&&<>
            <div className="flex flex-wrap gap-1">
              <button className={btn} disabled={!i} onClick={()=>move(i,i-1)}>Up</button>
              <button className={btn} disabled={i===blocks.length-1} onClick={()=>move(i,i+1)}>Down</button>
              <button className={btn} disabled={blocks.length>=limit} onClick={()=>insert({...m,id:crypto.randomUUID()},i+1)}>Duplicate</button>
              <button className={btn} onClick={()=>patch({hidden:!m.hidden})}>{m.hidden?'Show':'Hide'}</button>
              <button className={btn} onClick={()=>{if(confirm('Remove this block?'))saveBlocks(blocks.filter(x=>x.id!==m.id))}}>Remove</button>
            </div>
            {m.type==='gallery'&&<p>Choose two images with matching proportions. Assign each an optional destination. Paired keeps them side by side on phones.</p>}{media&&picture('picture')}{m.type==='gallery'&&picture('second')}
            {rowModule&&<>
              <p className="text-xs">{m.type==='social-icons'?'Use square icon artwork. Each icon has its own destination and stays on one row on mobile.':'Use images with matching proportions. Each has its own optional destination.'}</p>
              {pick<number>('Images',(m.rowItems||[]).length,[2,3,4],n=>{
                const existing=m.rowItems||[];
                if(n<existing.length&&existing.slice(n).some(x=>x.picture||x.href)&&!confirm('Remove the last image slots and their links?'))return;
                patch({rowItems:Array.from({length:n},(_,i)=>existing[i]||{href:''})});
              })}
              <div className={grid}>
                {pick<NonNullable<Block['rowGap']>>('Gap',m.rowGap??12,rowGaps,rowGap=>patch({rowGap}))}
                {m.type==='social-icons'&&pick<NonNullable<Block['iconSize']>>('Icon width (px)',m.iconSize??24,iconSizes,iconSize=>patch({iconSize}))}
              </div>
              {(m.rowItems||[]).map((item,j)=>{
                const update=(next:Partial<typeof item>)=>patch({rowItems:(m.rowItems||[]).map((x,i)=>i===j?{...x,...next}:x)});
                const p=item.picture;
                return <div className="space-y-2 rounded-lg border p-3" key={j}>
                  {art((m.type==='social-icons'?'Icon ':'Image ')+(j+1),p?.asset,asset=>update({picture:asset?{alt:'',transcript:'',decorative:false,...p,asset}:undefined}))}
                  {input('HTTPS destination',item.href,href=>update({href,picture:p&&href?{...p,decorative:false}:p}))}
                  {p&&<>{input('Alt text',p.alt,alt=>update({picture:{...p,alt}}))}
                    {!item.href&&m.type!=='social-icons'&&<label><input type="checkbox" checked={p.decorative} onChange={e=>update({picture:{...p,decorative:e.target.checked}})}/> Decorative</label>}
                    {!p.decorative&&input('Text equivalent',p.transcript,transcript=>update({picture:{...p,transcript}}),2)}</>}
                </div>;
              })}
            </>}
            {words&&<>{input('Eyebrow',m.eyebrow,eyebrow=>patch({eyebrow}))}
              {input('Heading',m.title,title=>patch({title}))}
              {input(m.type==='details'?'Details · use **labels** and blank lines':'Body',m.body,body=>patch({body}),m.type==='letter'?8:4)}</>}
            {m.type==='spacer'&&pick<Block['height']>('Height',m.height,spaces,height=>patch({height}))}
            {!rowModule&&!['divider','spacer'].includes(m.type)&&<>
              {m.type!=='image'&&input('Action label',m.label,label=>patch({label}))}
              {!service&&(m.type!=='gallery'||m.label)&&input(m.type==='social'?'Social profile HTTPS URL':m.type==='gallery'?'Button destination · HTTPS URL':'Destination · HTTPS URL',m.href,href=>patch(m.type==='gallery'?{href,pictureHref:imageDestination(m,'picture'),secondHref:imageDestination(m,'second')}:{href}))}
              {m.label&&pick<Block['button']>('Button',m.button,['solid','outline','pale','link'] as const,button=>patch({button}))}
            </>}
            <div className={grid}>
              {words&&pick<Block['size']>('Type scale',m.size,['small','regular','large'] as const,size=>patch({size}))}
              {words&&pick<number|string>('Body size (px)',m.textSize??'Automatic',['Automatic',...textSizes],v=>patch({textSize:typeof v==='number'?v as Block['textSize']:undefined}))}
              {words&&input('Text color · optional hex',m.textColor||'',v=>patch({textColor:v?v as HexColor:undefined}))}
              {words&&pick<Block['style']>('Frame',m.style,['open','card'] as const,style=>patch({style}))}
              {m.type==='media'&&pick<Block['side']>('Image side',m.side,['left','right'] as const,side=>patch({side}))}
              {['gallery','media'].includes(m.type)&&pick<Block['mobile']>('Mobile',m.mobile,['stack','paired'] as const,mobile=>patch({mobile}))}
              {(media||m.type==='image-row'||m.style==='card')&&pick<Block['radius']>('Corners',m.radius,['square','soft','round'] as const,radius=>patch({radius}))}
            </div>
            {layout(m,patch)}
          </>}
        </article>
      })}
      <div className="flex items-end gap-2"><div className="flex-1">{pick<Block['type']>('New block',kind,types,setKind)}</div>
        <button className={btn} disabled={blocks.length>=limit} onClick={()=>insert({...block(kind),surface:section==='footer'?f.surface:'theme'})}>+ Add block</button></div>
    </>;
  }
  return <div className={'mx-auto max-w-[1420px] px-4 pb-16 text-sm text-gray-900 '+(embedded?'pt-6':'pt-28')}>
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-gray-600">{initial.name}</p><h1 className="text-2xl font-semibold">Email designer V2</h1></div>
      <div className="flex items-center gap-3"><span aria-live="polite">{dirty?'Unsaved changes':version?'Saved revision '+version:'Starting from original'}</span>
      <button className="rounded-lg bg-gray-900 px-4 py-3 font-medium text-white disabled:opacity-50" disabled={busy||!parsed.success||(!dirty&&!!version)}
        onClick={()=>request('save')}>{busy?'Working…':'Save V2 draft'}</button></div>
    </div>
    <p className="mb-4 rounded-lg bg-[#f3f3ea] px-4 py-3">Your original stays intact. {service?'Results layout only. No test sends or changes to result notifications.':'Campaign delivery is disabled. Assigned links will work in inbox tests.'}</p>
    {error&&<p role="alert" className="mb-3 text-red-800">{error}</p>}
    {editorial&&!service&&(h.artwork&&!h.artwork.alt.trim()||f.artwork&&!f.artwork.alt.trim()||h.kind!=='none'&&h.headlineArt&&h.headlineAlt!==undefined&&!h.headlineAlt.trim())&&
      <p className="mb-3 text-amber-800">Add the missing image description before sending a test. Preview and draft saves are available.</p>}
    {!service&&<EmailProofPanel slug={scope} endpoint={api+'/proof'+query} messageKey="V2" enabled={!!stamp} version={stamp} dirty={dirty||busy||!proofReady(d)}/>}
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(340px,5fr)_minmax(0,7fr)]">
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      <div className={card}>
        <h2 className="font-semibold">Design layouts</h2>
        <label className="block">Starting layout<select className={field} value={preset} onChange={e=>setPreset(e.target.value)}>
          {layouts.filter(k=>!service||k==='Results notice').map(k=><option key={k}>{k}</option>)}
          {!service&&rows.filter(r=>r.kind==='template').map(r=><option key={r.item} value={r.item}>{r.name} · v{r.revision}</option>)}
        </select></label>
        {preset==='Results notice'&&<p className="text-xs">Sample layout only. Real results notifications stay separate.</p>}
        <p className="text-xs leading-5 text-gray-600">Replaces the working layout with the selected design. Keeps your subject and preview text. A saved header can replace your logo. Assign your own images and links before testing.</p>
        <div className="flex flex-wrap gap-2">
          <button disabled={!ready} type="button" className={btn} onClick={async()=>{
            if((dirty||undo)&&!confirm('Replace the working layout? You can undo the most recent layout change until you save.'))return;
            lock(true);
            try{
              const result=await fetch(api+'/library',{cache:'no-store'});
              if(!result.ok)throw Error('Unable to load template defaults.');
              const latest=(await result.json()).rows;
              const next=templateDesign(d,preset,latest,service);
              setRows(latest);setUndo({design:d,dirty});setDesign(next);flag(true);fail('');open('');setGuides(true);
            }catch(e){fail(e instanceof Error?e.message:'Could not load template.')}
            finally{lock(false)}
          }}>Try layout</button>
          {undo&&<button type="button" className={btn} onClick={()=>{
            if(!confirm('Return to the content from before the layout change? Edits since that change will be discarded.'))return;
            setDesign(undo.design);flag(undo.dirty);setUndo(null);setGuides(false);open('');fail('');
          }}>Undo layout</button>}
        </div>
        {!editorial&&<button type="button" className={btn} onClick={()=>change({finish:'editorial'})}>Apply new styling to existing copy</button>}
        {editorial&&<p className="text-xs leading-5 text-gray-600">Live type uses locally available Eina 03, Avenir Next or a system fallback. Use an image for an exact fixed headline.</p>}
      </div>
      {ready?<DesignLibrary service={service} rows={rows} refresh={refresh} design={d} targets={library}
        selected={selected} footerSelected={footerSelected} lock={lock} valid={parsed.success}
        load={next=>{setUndo({design:d,dirty});setDesign(next);flag(true);fail('');open('')}}/>:
        <button className={btn} onClick={()=>refresh().catch(()=>fail('Library unavailable.'))}>Reload shared library</button>}
      <details className={card}><summary className={summary}>Revision history & reuse</summary>
        <p>Load a prior version, then save as a new revision. The original uses the current saved campaign copy.</p>
        <select aria-label="Revision" value={rev} className={field} onChange={e=>choose(Number(e.target.value))}>
          {Array.from({length:version+1},(_,i)=>version-i).map(v=><option value={v} key={v}>{v?'Revision '+v:'Original'}</option>)}
        </select>
        <button className={btn} onClick={()=>request('restore')}>Load into editor</button>
        {!!library.length&&<><select aria-label="Reuse body blocks from" className={field} value={reuse} onChange={e=>selectReuse(e.target.value)}>
          <option value="">Choose a saved V2 draft</option>
          {library.map(row=><option key={row.scope} value={row.scope}>{row.title} • {row.scope}</option>)}</select>
          {pick<string>('Reuse',part,['Append body blocks','Copy header','Copy footer','Copy colors'],selectPart)}
          <button className={btn} disabled={!reuse} onClick={()=>request('reuse')}>{part}</button></>}
      </details>
      <div className={card}>{input('Subject',d.subject,subject=>change({subject}))}{input('Preview text',d.preheader,preheader=>change({preheader}))}
        <div className={grid}>{(['canvas','outer'] as const).map(k=><ColorSelect<EmailTheme> key={k} label={k==='canvas'?'Canvas':'Outer'} value={d[k]} options={tones} set={v=>change({[k]:v})}/>)}</div>
        <p className="text-xs text-gray-600">In body copy, use **bold** for emphasis and {'{{first_name}}'} for a greeting. Missing names display as “there”.</p>
      </div>
      <details className={card}><summary className={summary}>Header · {h.kind}</summary>
        {pick<Hybrid['header']['kind']>('Style',h.kind,service?headers.filter(k=>k!=='hero'&&k!=='banner'):headers,kind=>head({kind,
          surface:kind==='hero'||kind==='banner'?'dark':kind==='welcome'?'#D8D5CC':'theme',
          align:kind==='minimal'?'left':'center',top:kind==='banner'?48:32,bottom:kind==='minimal'?8:48}))}
        {editorial&&!service&&fixedArt('header')}
        {h.kind!=='none'&&<>
          {!h.artwork&&<>
          {input('Wordmark / logo alt',h.brand,brand=>head({brand}))}
          {art('Logo',h.logo,logo=>head({logo}))}
          {['hero','banner'].includes(h.kind)&&<>{art('Background photo',h.photo,photo=>head({photo}))}
            {editorial&&pick<'top'|'middle'|'bottom'>('Content position',h.position||'middle',['top','middle','bottom'],position=>head({position}))}
            <p>Choose a photo with a quiet area behind the type. The center crop changes with screen width. Check the fallback color with images off.</p></>}
          </>}
          {input(h.headlineArt?'Headline · names stay live, fixed text becomes the image alternative':'Headline',h.title,title=>head({title,headlineAlt:h.headlineArt?(title.includes('{{first_name}}')?(h.title.includes('{{first_name}}')?h.headlineAlt||'':''):title):undefined}),2)}
          {editorial&&!service&&<details><summary className="cursor-pointer">Exact headline artwork</summary>
            <p className="my-2 text-xs">Use a transparent PNG with fixed lettering. Aim for 1,104 px wide with the default inset. Personalized greetings stay above the image. For artwork alone use a fixed headline.</p>
            {art('Headline image',h.headlineArt,headlineArt=>head({headlineArt,headlineAlt:headlineArt?(h.title.includes('{{first_name}}')?h.headlineAlt||'':h.title):undefined}))}
            {h.headlineArt&&h.title.includes('{{first_name}}')&&input('Headline image description · required for test',h.headlineAlt||'',headlineAlt=>head({headlineAlt}))}</details>}{input('Introduction',h.body,body=>head({body}),3)}
          {!service&&<div className={grid}>{input('Button label',h.label,label=>head({label}))}{input('HTTPS destination',h.href,href=>head({href}))}</div>}
          {layout(h,head)}
        </>}
      </details>
      {moduleEditor('body')}
      <details className={card}><summary className={summary}>Footer · {f.kind}</summary>
        {!service&&pick<Hybrid['footer']['kind']>('Style',f.kind,footers,kind=>foot({kind,surface:kind==='statement'?'dark':'theme'}))}
        <ColorSelect<EmailSurface> label="Footer background" value={f.surface} options={surfaces} set={surface=>foot({surface})}/>
        {editorial&&!service&&fixedArt('footer')}
        {!f.artwork&&f.kind==='statement'&&input('Statement',f.statement,statement=>foot({statement}),3)}
        <label className="block"><input type="checkbox" checked={f.contact} onChange={e=>foot({contact:e.target.checked})}/> Contact</label>
        {!service&&<>{f.links.map((l,i)=><div key={i} className="space-y-2 border-t pt-2">
          {(['label','href'] as const).map(k=><div key={k}>{input(k==='label'?'Navigation label':'HTTPS destination',l[k],v=>foot({links:f.links.map((x,j)=>i===j?{...x,[k]:v}:x)}))}</div>)}
          <button className={btn} onClick={()=>foot({links:f.links.filter((_,j)=>i!==j)})}>Remove link</button></div>)}
        <button disabled={f.links.length>=8} className={btn} onClick={()=>foot({links:[...f.links,{label:'',href:''}]})}>Add footer link</button>
        {moduleEditor('footer')}
        <div className="space-y-3 border-t pt-3">
          <label className="block"><input type="checkbox" checked={!!f.legal} onChange={e=>foot({legal:e.target.checked?newLegalFooter(f.surface):undefined})}/> Custom live legal text</label>
          {f.legal&&(()=>{
            const legal=f.legal;
            const update=(patch:Partial<typeof legal>)=>foot({legal:{...legal,...patch}});
            return <>
              {input('Company name',legal.company,company=>update({company}))}
              {input('Mailing address',legal.address,address=>update({address}),3)}
              {input('Additional disclosure',legal.notice,notice=>update({notice}),3)}
              {input('Privacy label',legal.privacyLabel,privacyLabel=>update({privacyLabel}))}
              {input('Privacy HTTPS URL',legal.privacyHref,privacyHref=>update({privacyHref}))}
              {input('Terms label',legal.termsLabel,termsLabel=>update({termsLabel}))}
              {input('Terms HTTPS URL',legal.termsHref,termsHref=>update({termsHref}))}
              {input('Unsubscribe label',legal.unsubscribeLabel,unsubscribeLabel=>update({unsubscribeLabel}))}
              <p className="text-xs text-gray-600">Unsubscribe is a test-only label here. A live recipient-specific destination must be connected before campaign sending is enabled.</p>
              {pick<typeof legal.size>('Legal font size',legal.size,legalSizes,size=>update({size}))}
              {input('Legal text color · optional hex',legal.textColor||'',v=>update({textColor:v?v as HexColor:undefined}))}
              {layout(legal,update)}
            </>;
          })()}
        </div></>}
      </details>
    </fieldset>
    <aside className="min-w-0 space-y-3 lg:sticky lg:top-24">
      <div className="flex flex-wrap items-end gap-3">
        {pick<number>('Width',width,[320,375,390,600,800],setWidth)}
        {pick<string>('Preview',view,['Images','Images off','Plain text'],setView)}
        <div className="min-w-0 flex-1">{input('Sample first name · preview only',name,sample)}</div>
      </div>
      {editorial&&view==='Images'&&<div className="flex flex-wrap gap-4 text-xs">
        <label><input type="checkbox" checked={arial} onChange={e=>setArial(e.target.checked)}/> Force Arial fallback</label>
        <label><input type="checkbox" checked={guides} onChange={e=>setGuides(e.target.checked)}/> Show empty image slots</label>
        <span>Preview only</span>
      </div>}
      {preview?<><div className="overflow-auto rounded-lg border bg-gray-100">
        {view==='Plain text'?<pre className="max-h-[65vh] whitespace-pre-wrap break-words p-5">{preview.text}</pre>:
        <iframe className="mx-auto block h-[64vh] border-0" width={width} title="V2 email preview" referrerPolicy="no-referrer" sandbox="" srcDoc={preview.html}/>}</div>
        <details><summary className="cursor-pointer">Destinations ({preview.destinations.length}) · preview only</summary>
          {preview.destinations.map((x,i)=><p className="break-all" key={i}>{x}</p>)}</details></>:
        <div className="rounded-lg bg-red-50 p-4 text-red-800" role="alert">{!parsed.success&&parsed.error.issues.map((x,i)=>
          <p key={i}>{x.path.map(v=>typeof v==='number'?v+1:String(v)).join(' / ')} — {x.message}</p>)}</div>}
    </aside>
    </div>
  </div>;
}
