import {useState} from 'react';
import {serviceAllowed,type Hybrid} from '@/lib/campaigns/hybrid';
import {insertPart,kinds,portion,type Binding,type Entry,type Kind,type LibraryRow} from '@/lib/campaigns/designLibrary';
import {layouts} from '@/lib/campaigns/hybridLayouts';

const field='block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900';
const button='rounded-lg border bg-white px-3 py-2 font-medium hover:bg-gray-50 disabled:opacity-40';
const primary='rounded-lg bg-gray-900 px-3 py-2 font-medium text-white disabled:opacity-40';
const endpoint='/api/admin/email-designs/library';
type Target={scope:string;revision:number;title:string};
type Props={design:Hybrid; service:boolean; rows:LibraryRow[]; refresh:()=>Promise<void>; load:(d:Hybrid)=>void;
  targets:Target[]; selected:string;footerSelected?:string;lock:(v:boolean)=>void; valid:boolean};

export function DesignLibrary({design,service,rows,refresh,load,targets,selected,footerSelected,lock,valid}:Props){
  const [kind,setKind]=useState<Kind>('footer');
  const [name,rename]=useState('');
  const [item,select]=useState('');
  const [moduleId,setModule]=useState('');
  const [source,setSource]=useState<'body'|'footer'>('body');
  const [destination,setDestination]=useState<'body'|'footer'>('body');
  const [revision,choose]=useState(0);
  const [target,setTarget]=useState<string>(service?'Results notice':layouts[0]);
  const [picked,pick]=useState<string[]>([]);
  const [message,notify]=useState('');
  const [error,fail]=useState('');
  const items=rows.filter((r):r is Entry=>r.kind!=='defaults'&&(!service||serviceAllowed(r.payload)));
  const current=items.find(x=>x.item===item&&x.kind===kind);
  const defaults=rows.find((r):r is Binding=>r.kind==='defaults'&&r.item==='defaults:'+target);
  const sourceModules=source==='footer'?design.footer.modules||[]:design.modules;
  const destinationModules=destination==='footer'?design.footer.modules||[]:design.modules;
  const block=sourceModules.find(x=>x.id===(moduleId||(source==='footer'?footerSelected:selected)))||sourceModules[0];
  function changeItem(id:string){
    select(id);rename(items.find(x=>x.item===id)?.name||'');choose(0);pick([]);notify('');fail('');
  }
  async function perform(action:'new'|'update'|'load'|'duplicate'|'defaults'|'apply',form?:FormData){
    fail('');notify('');
    lock(true);
    try{
      let body:object;
      if(action==='load'||action==='duplicate'){
        if(!current)return;
        let entry=current;
        if(revision&&revision!==current.revision){
          const r=await fetch(endpoint+'?item='+current.item+'&revision='+revision,{cache:'no-store'});
          if(!r.ok)throw Error('Unable to load the selected version.');
          entry=(await r.json()).entry;
        }
        if(action==='load'){
          if(kind!=='module'&&!confirm('Replace the working '+kind+'? Your saved draft stays intact until you save.'))return;
          const next=insertPart(design,entry,service,undefined,destination);
          if(kind==='module'){const modules=destination==='footer'?next.footer.modules||[]:next.modules;setSource(destination);setModule(modules[modules.length-1].id);}
          load(next);
          notify('Loaded into the editor. Edit below, then save a draft or update the library.');return;
        }
        body={action:'save',expected:0,kind,name:(current.name.slice(0,92)+' copy'),payload:entry.payload};
      }else if(action==='defaults'){
        const header=String(form?.get('header')||''),footer=String(form?.get('footer')||'');
        body={action,target,expected:defaults?.revision||0,payload:{header,footer}};
      }else if(action==='apply'){
        if(!current||!picked.length||!confirm('Apply '+current.name+' to '+picked.length+' saved drafts? Each receives a new revision. Open tabs may need refreshing.'))return;
        body={action,item,revision:current.revision,targets:targets.filter(t=>picked.includes(t.scope)).map(t=>({scope:t.scope,expected:t.revision}))};
      }else{
        if(action==='update'&&(!current||!confirm('Save a new version of '+current.name+' using the current editor content? Linked templates will use it for future drafts.')))return;
        body={action:'save',item:action==='update'?item:undefined,expected:action==='update'?current?.revision:0,
          name:name.trim(),kind,payload:portion(design,kind,sourceModules.findIndex(m=>m.id===block?.id),source)};
      }
      const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      const result=await r.json();
      if(!r.ok)throw Error(result.error||'Could not save.');
      if(action==='apply'){pick([]);notify('Created '+result.updated+' new draft revisions.')}
      else if(action==='defaults')notify('Template defaults saved. Existing drafts are unchanged.');
      else{select(result.item);choose(0);pick([]);if(action==='duplicate')rename((current?.name||'').slice(0,92)+' copy');notify('Saved version '+result.revision+' in the shared library.')}
      await refresh();
    }catch(e){fail(e instanceof Error?e.message:'Unable to complete the operation.')}
    finally{lock(false)}
  }
  return <details className="space-y-3 rounded-xl border border-gray-200 bg-white p-4">
    <summary className="cursor-pointer font-semibold">Saved designs & template defaults</summary>
    <div className="flex flex-wrap gap-1">{kinds.map(k=><button type="button" key={k} className={(kind===k?primary:button)+' capitalize'}
      aria-pressed={kind===k} onClick={()=>{setKind(k);changeItem('');setModule('')}}>{k}</button>)}</div>
    <label className="block">Saved {kind}
      <select className={field} value={item} onChange={e=>changeItem(e.target.value)}>
        <option value="">New {kind}</option>
        {items.filter(x=>x.kind===kind).map(x=><option key={x.item} value={x.item}>{x.name} · v{x.revision}</option>)}
      </select>
    </label>
    {current&&<div className="flex flex-wrap items-center gap-2">
      <select aria-label="Saved design version" className="rounded-lg border bg-white p-2" value={revision||current.revision} onChange={e=>choose(Number(e.target.value))}>
        {Array.from({length:current.revision},(_,i)=>current.revision-i).map(n=><option value={n} key={n}>Version {n}</option>)}
      </select>
      {kind==='module'&&!service&&<label className="block">Insert into<select className={field} value={destination} onChange={e=>setDestination(e.target.value as 'body'|'footer')}><option value="body">Body</option><option value="footer">Footer</option></select></label>}
      <button className={button} disabled={kind==='module'&&destinationModules.length>=(destination==='footer'?32:64)} onClick={()=>perform('load')}>{kind==='module'?'Add to '+destination:'Load in editor'}</button>
      <button className={button} onClick={()=>perform('duplicate')}>Duplicate</button>
    </div>}
    <div className="space-y-2 border-t pt-3">
      {kind==='module'&&<>{!service&&<label className="block">Save module from<select className={field} value={source} onChange={e=>{setSource(e.target.value as 'body'|'footer');setModule('')}}><option value="body">Body</option><option value="footer">Footer</option></select></label>}<label className="block">Module from this email<select className={field} value={block?.id||''} onChange={e=>setModule(e.target.value)}>
        {sourceModules.map((m,i)=><option key={m.id} value={m.id}>{i+1}. {m.type} · {(m.title||m.label||m.body||m.picture?.alt||'').slice(0,38)}</option>)}</select></label></>}
      <label className="block">Library name<input className={field} maxLength={100} value={name} onChange={e=>rename(e.target.value)} placeholder={'Name this '+kind}/></label>
      <p className="text-xs text-gray-600">Saves the {kind} currently in the editor. Subjects and preview text stay with each campaign.</p>
      <div className="flex flex-wrap gap-2">{(['new','update'] as const).map(a=>a==='update'&&!current?null:
        <button key={a} className={a==='new'?primary:button} disabled={!name.trim()||!valid||(kind==='module'&&!block)} onClick={()=>perform(a)}>{a==='new'?'Save as new '+kind:'Update saved '+kind}</button>)}</div>
    </div>
    <details className="border-t pt-3">
      <summary className="cursor-pointer font-medium">Template defaults</summary>
      <form className="mt-3 space-y-3" key={target+'-'+defaults?.revision} onSubmit={e=>{e.preventDefault();perform('defaults',new FormData(e.currentTarget))}}>
        <label className="block">Template<select value={target} className={field} onChange={e=>setTarget(e.target.value)}>
          {layouts.filter(k=>!service||k==='Results notice').map(k=><option key={k}>{k}</option>)}
          {!service&&items.filter(x=>x.kind==='template').map(x=><option key={x.item} value={x.item}>{x.name}</option>)}
        </select></label>
        {(['header','footer'] as const).map(k=><label className="block" key={k}>Default {k}
          <select name={k} className={field} defaultValue={defaults?.payload[k]||''}>
            <option value="">Use template’s own {k}</option>
            {items.filter(x=>x.kind===k&&(target!=='Results notice'||serviceAllowed(x.payload))).map(x=><option key={x.item} value={x.item}>{x.name}</option>)}
          </select></label>)}
        <p className="text-xs text-gray-600">Future uses of this template will load the latest saved versions. Existing drafts stay unchanged.</p>
        <button type="submit" className={primary}>Save defaults</button>
      </form>
    </details>
    {!service&&current&&['header','footer'].includes(kind)&&<details className="border-t pt-3">
      <summary className="cursor-pointer font-medium">Apply latest {kind} to other V2 drafts</summary>
      <p className="my-2 text-xs">Choose up to 25 saved drafts. For the open email, use Load in editor and Save V2 draft.</p>
      {!targets.length&&<p>No other saved V2 drafts yet.</p>}
      {targets.map(t=><label key={t.scope} className="block break-all py-1"><input type="checkbox" disabled={!picked.includes(t.scope)&&picked.length>=25} checked={picked.includes(t.scope)} onChange={e=>pick(e.target.checked?[...picked,t.scope]:picked.filter(x=>x!==t.scope))}/> {t.title} · {t.scope}</label>)}
      <button className={button} disabled={!picked.length} onClick={()=>perform('apply')}>Apply to selected ({picked.length})</button>
    </details>}
    {message&&<p role="status" className="text-green-800">{message}</p>}
    {error&&<p role="alert" className="text-red-800">{error}</p>}
    <button className="text-xs underline" onClick={()=>{pick([]);refresh().catch(()=>fail('Could not refresh.'))}}>Refresh library</button>
  </details>;
}
