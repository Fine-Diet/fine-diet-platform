/** @jest-environment jsdom */
import React from 'react';
import {createRoot} from 'react-dom/client';
import {act} from 'react-dom/test-utils';
// React 18 runtime still exposes Simulate; the installed React 19 declaration omits it.
const {Simulate} = require('react-dom/test-utils') as {Simulate: {change: (node: Element) => void}};
import {CampaignDesignWorkspace} from '../CampaignDesignWorkspace';
import {assetUrl} from '@/lib/campaigns/emailDesign';
import {fromSource, hybridSchema, type Hybrid} from '@/lib/campaigns/hybrid';

jest.mock('next/head',()=>({__esModule:true,default:()=>null}));
const scopeList=['sequence:qa-campaign-alpha:E1','single:bc4d620c-239f-4af5-bee4-3915b14a6ab1'];
const source={subject:'Synthetic fixture',preheader:'QA only',title:'',body:'Example body',label:'',href:''};
const url=(i:number)=>'https://example.com/qa/'+i+'?utm_source=preview';
const path='qa/fixture.png';
let root:ReturnType<typeof createRoot>;let host:HTMLDivElement;
let saved:Hybrid;let revision:number;let calls:{url:string;method:string;body:any}[];
const originalFetch=global.fetch;
const originalUrl=process.env.NEXT_PUBLIC_SUPABASE_URL;
let mockIndex=0;
function byButton(text:string,within:ParentNode=host){const b=Array.from(within.querySelectorAll('button')).find(x=>x.textContent?.trim()===text);if(!b)throw Error('Missing button: '+text);return b;}
function field(label:string,within:ParentNode=host){const l=Array.from(within.querySelectorAll('label')).find(x=>x.firstChild?.textContent?.trim()===label);if(!l)throw Error('Missing label: '+label);return l.querySelector('input,select,textarea') as HTMLInputElement|HTMLSelectElement;}
async function click(b:HTMLElement){await act(async()=>{b.click()});}
async function change(control:HTMLInputElement|HTMLSelectElement,value:string){await act(async()=>{control.value=value;Simulate.change(control)});}
async function mount(scope:string){await act(async()=>root.render(<CampaignDesignWorkspace scope={scope} initial={{name:'QA',design:saved,revision,savedAt:'saved-qa'}} backHref="/admin" backLabel="Back" legacyHref="/admin?editor=legacy"/>));}
function article(type:string){const a=Array.from(host.querySelectorAll('article')).find(x=>x.querySelector('strong')?.textContent?.includes(type));if(!a)throw Error('Missing '+type);return a;}
beforeEach(()=>{
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
  process.env.NEXT_PUBLIC_SUPABASE_URL='https://synthetic.supabase.co';
  Object.defineProperty(global.crypto,'randomUUID',{configurable:true,value:()=>('qa-'+ ++mockIndex)});
  jest.spyOn(window,'confirm').mockReturnValue(true);
  host=document.createElement('div');document.body.append(host);root=createRoot(host);
  saved=fromSource(source);revision=1;calls=[];
  global.fetch=jest.fn(async(input,init)=>{
    const u=String(input),method=init?.method||'GET',body=init?.body?JSON.parse(String(init.body)):null;
    calls.push({url:u,method,body});
    const reply=(data:any)=>({ok:true,status:200,json:async()=>data} as Response);
    if(u.startsWith('/api/admin/email-designs/proof'))return reply({recipient:'synthetic@example.invalid',canChangeRecipient:false,history:[],success:true});
    if(u==='/api/admin/email-designs/library')return reply({rows:[]});
    if(u.includes('&library=1'))return reply({library:[]});
    if(u==='/api/admin/assets')return reply({success:true,assets:[{id:'qa-asset',path,filename:'fixture.png',public_url:assetUrl(path),width:600,height:300,bucket:'assets',mime_type:'image/png'}]});
    if(u.startsWith('/api/admin/email-designs?scope=')&&method==='POST'){saved=hybridSchema.parse(body.design);return reply({revision:++revision,savedAt:'saved-qa-'+revision});}
    throw Error('Unexpected request: '+u);
  }) as any;
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();global.fetch=originalFetch;jest.restoreAllMocks();if(originalUrl===undefined)delete process.env.NEXT_PUBLIC_SUPABASE_URL;else process.env.NEXT_PUBLIC_SUPABASE_URL=originalUrl;});
it.each(scopeList)('uses the real interactive V2 controls and guarded preview in %s',async scope=>{
  await mount(scope);
  expect(host.textContent).toContain('Saved designs & template defaults');
  expect(byButton('Send Test Email').disabled).toBe(false);
  await change(field('New block'),'image-row');
  await click(byButton('+ Add block'));
  const row=article('image-row');
  for(const n of ['3','4','2','4']){await change(field('Images',row),n);expect(row.querySelectorAll('input').length).toBe(Number(n));}
  for(let i=0;i<4;i++){
    const dest=Array.from(row.querySelectorAll('label')).filter(x=>x.firstChild?.textContent?.trim()==='HTTPS destination')[i].querySelector('input')!;
    await change(dest,url(i));
  }
  // Media picker and existing asset selection; upload input is present in the very same modal.
  await click(byButton('Upload or choose image',row));
  expect(host.textContent).toContain('Upload new image');expect(host.querySelector('input[type=file]')).not.toBeNull();
  await click(byButton('fixture.png'));
  await click(byButton('Select Image'));
  expect(row.textContent).toContain(path);
  // Complete each remaining image via the same picker so the saved layout is proof-ready.
  for(let i=1;i<4;i++){await click(byButton('Upload or choose image',row));await click(byButton('fixture.png'));await click(byButton('Select Image'));}
  const alts=Array.from(row.querySelectorAll('label')).filter(x=>x.firstChild?.textContent?.trim()==='Alt text');
  for(let i=0;i<4;i++)await change(alts[i].querySelector('input')!,'QA panel '+i);
  await change(field('Canvas'),'custom');
  expect(host.querySelector('input[type=color]')).not.toBeNull();
  await change(field('Width'),'320');
  expect(host.querySelector('iframe[title="V2 email preview"]')?.getAttribute('width')).toBe('320');
  await change(field('Preview'),'Plain text');expect(host.textContent).toContain('QA panel 0');
  expect(byButton('Send Test Email').disabled).toBe(true);
  // Save only the scoped draft; proof is an explicit separate action and is not invoked.
  await click(byButton('Save V2 draft'));
  expect(saved.modules.find(x=>x.type==='image-row')?.rowItems?.map(x=>x.href)).toEqual([0,1,2,3].map(url));
  expect(calls.filter(x=>x.method==='POST').map(x=>x.url)).toEqual(['/api/admin/email-designs?scope='+encodeURIComponent(scope)]);
  expect(byButton('Send Test Email').disabled).toBe(false);
  await act(async()=>root.unmount());root=createRoot(host);await mount(scope);
  expect(host.textContent).toContain('Saved revision 2');
  expect(host.textContent).toContain('image-row');
  expect(calls.some(x=>x.url==='/api/admin/assets')).toBe(true);
});
