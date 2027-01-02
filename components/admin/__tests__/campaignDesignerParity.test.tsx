/** Disposable staging-like records; no network or production data. */
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {block,blockTypes,fromSource,newLegalFooter,hybridSchema} from '@/lib/campaigns/hybrid';
import {CAMPAIGN_EMAIL_KEYS} from '@/lib/campaigns/campaignLandingTypes';
import {renderHybrid} from '@/lib/campaigns/renderHybrid';
import {selectSequenceKey, campaignSequenceHref, singleCampaignHref} from '@/lib/campaigns/designerEntry';
import Standalone from '@/pages/admin/email-designer';
import SequencePage,{getServerSideProps as sequenceSSR} from '@/pages/admin/campaign-landings/[landingSlug]/emails';
import SinglePage,{getServerSideProps as singleSSR} from '@/pages/admin/campaigns/[id]';
import proofApi from '@/pages/api/admin/email-designs/index';

const id='bc4d620c-239f-4af5-bee4-3915b14a6ab1';
const single='single:'+id;
const sequence='sequence:qa-campaign-alpha:E1';
const service='sequence:qa-campaign-alpha:T0';
const mockSource={subject:'Synthetic staging only',preheader:'Preview',title:'QA',body:'Disposable sample',label:'',href:''};
const mockDesign=fromSource(mockSource);
const mockRows=new Map<string,{revision:number;savedAt:string;design:typeof mockDesign}>();
const mockLoad=jest.fn(async(scope:string)=>({name:scope,...(mockRows.get(scope)||{revision:0,savedAt:null,design:fromSource(mockSource,scope===service)})}));
const mockGate=jest.fn(()=>true);
const mockRole=jest.fn(async()=>({id:'editor-qa',role:'editor'}));
const mockCampaign={id,status:'draft',name:'Disposable single',content_json:{},template_key:'fine_print_weekly',slug:'qa-single',subject:'Disposable single',preview_text:'',created_at:'2026-12-31',updated_at:'2026-12-31'};
const mockEmails=CAMPAIGN_EMAIL_KEYS.map(key=>({key,category:key==='T0'?'transactional':'education',timing:'held',eligibility:'synthetic',subject:key,preheader:'',body:['original'],ctaLabel:'',ctaDestination:''}));
const mockLanding={landingSlug:'qa-campaign-alpha',assessmentSlug:'qa-assessment',title:'Disposable sequence',status:'draft'};
const mockSequence={landingSlug:'qa-campaign-alpha',assessmentSlug:'qa-assessment',activation:'disabled',deliveryStatus:'not-configured',senderVerified:false,emails:mockEmails};

jest.mock('next/head',()=>({__esModule:true,default:({children}:any)=><>{children}</>}),{virtual:true});
jest.mock('next/link',()=>({__esModule:true,default:({children,href,...rest}:any)=><a href={href} {...rest}>{children}</a>}),{virtual:true});
jest.mock('@/lib/authServer',()=>({getCurrentUserWithRoleFromSSR:()=>mockRole(),requireRoleFromApi:()=>mockRole()}),{virtual:true});
jest.mock('@/lib/campaigns/campaignAdminAuth',()=>({requireCampaignEditorFromSSR:()=>mockRole(),isAuthRedirect:(a:any)=>!a||!!a.redirect}),{virtual:true});
jest.mock('@/lib/campaigns/campaignLandingApi',()=>({getCampaignLandingDraft:async()=>({data:mockLanding}),getCampaignEmailsDraft:async()=>({data:mockSequence,updatedAt:'baseline'})}),{virtual:true});
jest.mock('@/components/admin/ImageFieldWithPicker',()=>({ImageFieldWithPicker:()=>null}),{virtual:true});
jest.mock('@/lib/emailCampaignTypes',()=>({CAMPAIGN_STATUS_LABELS:{draft:'Draft'},CAMPAIGN_STATUS_COLORS:{draft:'gray'},CAMPAIGN_TYPE_OPTIONS:[],AUDIENCE_OPTIONS:[],TEMPLATE_OPTIONS:[],STATUS_TRANSITIONS:{draft:[]}}),{virtual:true});
jest.mock('@/lib/supabaseServerClient',()=>({supabaseAdmin:{from:()=>({select:()=>({eq:()=>({single:async()=>({data:mockCampaign})})})})}}),{virtual:true});
jest.mock('@/lib/campaigns/hybridServer',()=>({
  designerEnabled:()=>mockGate(),readInitialDesigner:(scope:string)=>mockLoad(scope),
  sourceFor:async(scope:string)=>({name:scope,design:fromSource(mockSource,scope===service)}),
  readVersion:async(scope:string)=>mockRows.get(scope)||null,
  versions:()=>({insert:(row:any)=>({select:()=>({single:async()=>{
    mockRows.set(row.scope,{revision:row.revision,savedAt:'saved-qa',design:hybridSchema.parse(row.design)});
    return {data:{revision:row.revision,created_at:'saved-qa'}};
  }})})})
}));

function ctx(query:any={},params:any={}):any{return {query,params,res:{setHeader:jest.fn()},resolvedUrl:'/admin/qa'};}
function req(method:string,scope:string,body?:any):any{return {method,query:{scope},body,headers:{host:'qa.invalid',origin:'https://qa.invalid','content-type':'application/json'}};}
function response(){const out:any={code:200,data:null,setHeader:jest.fn()};out.status=(n:number)=>{out.code=n;return out};out.json=(d:any)=>{out.data=d;return out};return out;}
function fixture(){
  const d=fromSource(mockSource);
  for(const count of [2,3,4]){
    d.modules.push({...block('image-row','row'+count),rowGap:0,inset:0,top:0,bottom:0,rowItems:Array.from({length:count},(_,i)=>({picture:{asset:{path:'qa/img'+i+'.png',width:600,height:300},alt:'Image '+i,transcript:'',decorative:false},href:'https://example.com/'+count+'/'+i+'?utm_source=qa'}))});
  }
  d.footer.modules=[{...block('social-icons','icons'),rowItems:Array.from({length:4},(_,i)=>({picture:{asset:{path:'qa/icon'+i+'.png',width:64,height:64},alt:'Icon '+i,transcript:'',decorative:false},href:'https://example.com/icon/'+i}))}];
  d.footer.legal={...newLegalFooter(),company:'Synthetic legal',address:'Disposable address',notice:'Test only'};
  d.canvas='#ABCDEF';
  return hybridSchema.parse(d);
}
beforeEach(()=>{mockRows.clear();mockLoad.mockClear();mockGate.mockReturnValue(true);mockCampaign.status='draft';mockRole.mockImplementation(async()=>({id:'editor-qa',role:'editor'}));});
test('default marketing entry, explicit T0 and original navigation retain the correct scopes',()=>{
  expect(selectSequenceKey(mockEmails as any,undefined)).toBe('E1');
  expect(selectSequenceKey(mockEmails as any,'T0')).toBe('T0');
  expect(selectSequenceKey(mockEmails as any,undefined,true)).toBe('T0');
  expect(selectSequenceKey(mockEmails as any,'E9')).toBeNull();
  expect(selectSequenceKey(mockEmails as any,['E1','E2'])).toBeNull();
  expect(campaignSequenceHref('qa-campaign-alpha','E3',true)).toBe('/admin/campaign-landings/qa-campaign-alpha/emails?email=E3&editor=legacy');
  expect(singleCampaignHref(id,true)).toContain('?editor=legacy');
});
test('actual campaign SSR handlers select the same saved V2 scope as standalone, not legacy',async()=>{
  const design=fixture();mockRows.set(sequence,{revision:4,savedAt:'saved-qa',design});mockRows.set(single,{revision:5,savedAt:'saved-qa',design});
  const a:any=await sequenceSSR(ctx({}, {landingSlug:'qa-campaign-alpha'}));
  const b:any=await singleSSR(ctx({}, {id}));
  expect(a.props.v2.scope).toBe(sequence);expect(b.props.v2.scope).toBe(single);
  expect(a.props.v2.initial.revision).toBe(4);expect(b.props.v2.initial.revision).toBe(5);
  const ar=renderToStaticMarkup(<SequencePage {...a.props}/>),br=renderToStaticMarkup(<SinglePage {...b.props}/>);
  const standalone=renderToStaticMarkup(<Standalone {...a.props.v2}/>);
  for(const html of [ar,br,standalone]){
    for(const label of ['Email designer V2','Save V2 draft','Design layouts','Revision history &amp; reuse','image-row','social-icons','Footer modules','Custom live legal text','Canvas','Outer','V2 email preview','Images off','Plain text','Force Arial fallback','Show empty image slots','Upload or choose image','Reload shared library','Test email'])
      expect(html).toContain(label);
    for(const type of blockTypes)expect(html).toContain('value="'+type+'"');
    expect(html).not.toContain('Create image design');
    expect(html).toContain('Campaign delivery is disabled');
  }
  expect(ar).toContain('aria-current="page"');expect(ar).toContain('email=T0');
  expect(ar).toContain('email=E1&amp;editor=legacy');expect(br).toContain('?editor=legacy');
  expect(JSON.stringify(a.props.sequence)).toBe(JSON.stringify(mockSequence));
});
test('legacy escape hatch, disabled feature gate, non-drafts and unauthorized access do not load V2',async()=>{
  const a:any=await sequenceSSR(ctx({editor:'legacy',email:'E2'}, {landingSlug:'qa-campaign-alpha'}));
  const b:any=await singleSSR(ctx({editor:'legacy'}, {id}));
  expect(a.props.v2).toBeNull();expect(a.props.initialKey).toBe('E2');expect(b.props.v2).toBeUndefined();
  mockGate.mockReturnValue(false);
  expect((await sequenceSSR(ctx({}, {landingSlug:'qa-campaign-alpha'})) as any).props.v2).toBeNull();
  expect((await singleSSR(ctx({}, {id})) as any).props.v2).toBeUndefined();
  mockGate.mockReturnValue(true);mockCampaign.status='sent';
  expect((await singleSSR(ctx({}, {id})) as any).props.v2).toBeUndefined();expect(mockLoad).not.toHaveBeenCalled();
  mockRole.mockImplementation(async()=>({id:'member-qa',role:'member'}));expect((await singleSSR(ctx({}, {id})) as any).props.campaign).toBeNull();
});
test('T0 remains live-text only, no marketing galleries, footer modules or inbox proof',async()=>{
  const a:any=await sequenceSSR(ctx({email:'T0'}, {landingSlug:'qa-campaign-alpha'}));
  expect(a.props.v2.scope).toBe(service);
  const html=renderToStaticMarkup(<SequencePage {...a.props}/>);
  expect(html).toContain('Results layout only');expect(html).not.toContain('value="image-row"');expect(html).not.toContain('value="social-icons"');expect(html).not.toContain('Custom live legal text');expect(html).not.toContain('Test email');
});
test.each([sequence,single])('real V2 revision API saves and reloads synthetic full-feature design in %s; stale save rejected',async scope=>{
  const design=fixture(),initial=JSON.stringify(design);
  const res=response();await proofApi(req('POST',scope,{expected:0,design}),res);expect(res.code).toBe(200);expect(res.data.revision).toBe(1);
  const get=response();await proofApi(req('GET',scope),get);expect(get.data.design).toEqual(design);
  const stale=response();await proofApi(req('POST',scope,{expected:0,design}),stale);expect(stale.code).toBe(409);
  const preview=renderHybrid(get.data.design);expect(preview.html).not.toContain('href=');
  const inbox=renderHybrid(get.data.design,false,'',{proofLinks:true});expect(inbox.html).toContain('utm_source=qa');expect(inbox.html).toContain('Synthetic legal');expect(inbox.text).toContain('Disposable address');
  for(const count of [2,3,4])for(let i=0;i<count;i++)expect(inbox.html).toContain('https://example.com/'+count+'/'+i+'?utm_source=qa');
  for(let i=0;i<4;i++)expect(inbox.html).toContain('https://example.com/icon/'+i);
  expect(renderHybrid(design,true).html).not.toContain('<img');
  expect(JSON.stringify(design)).toBe(initial);
  expect(mockRows.size).toBe(1);
});
test('API rejects marketing content in T0 and does not write any revision',async()=>{
  const res=response();await proofApi(req('POST',service,{expected:0,design:fixture()}),res);expect(res.code).toBe(400);expect(mockRows.size).toBe(0);
});
