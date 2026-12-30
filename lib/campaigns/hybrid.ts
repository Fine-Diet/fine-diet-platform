import { z } from 'zod';
import { asset, assetUrl, link, spacing, surface, themeColor, type EmailDesign } from './emailDesign';

export const blockTypes = ['text','letter','media','gallery','details','feature','callout','image','cta','announcement','divider','spacer','disclosure','social'] as const;
export const headers = ['minimal','welcome','banner','hero','none'] as const;
export const footers = ['support','statement','split','minimal'] as const;
export const scopePattern = /^(?:single:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|sequence:[a-z0-9]+(?:-[a-z0-9]+)*:(?:T0|E[123]|A[12]|C[123]))$/;
export const isService = (scope: string) => scope.endsWith(':T0');
const short = z.string().max(300);
const copy = z.string().max(12000);
const socialLink=z.string().max(300).regex(/^https:\/\/(?:www\.)?(?:instagram|facebook|linkedin|tiktok|youtube|x)\.com\/[A-Za-z0-9_@.\/-]+$/, 'Use a public social profile');
const action = {label: short, href: z.union([link,z.literal('')])};
const picture = z.object({asset, alt: short, transcript: z.string().max(6000), decorative:z.boolean()}).strict();
const artwork=z.object({asset,alt:short}).strict();
const layout = {surface, align:z.enum(['left','center','right']), inset:spacing, top:spacing, bottom:spacing};
const blockSchema = z.object({
  ...layout, label:short, href:z.union([link,socialLink,z.literal('')]), id:z.string().regex(/^[\w-]{1,96}$/), type:z.enum(blockTypes),
  hidden:z.boolean(), eyebrow:short, title:short, body:copy, picture:picture.optional(), second:picture.optional(),
  size:z.enum(['small','regular','large']), style:z.enum(['open','card']), side:z.enum(['left','right']),
  radius:z.enum(['square','soft','round']), button:z.enum(['solid','pale','outline','link']),
  mobile:z.enum(['stack','paired']), height:spacing,
}).strict();
export const hybridSchema = z.object({
  finish:z.enum(['original','editorial']).optional(),version:z.literal(2),subject:short,preheader:z.string().max(1000),canvas:themeColor,outer:themeColor,
  header:z.object({...layout,...action,kind:z.enum(headers),artwork:artwork.optional(),headlineAlt:short.optional(),position:z.enum(['top','middle','bottom']).optional(),headlineArt:asset.optional(),title:short,body:copy,photo:asset.optional(),logo:asset.optional(),brand:short}).strict(),
  footer:z.object({kind:z.enum(footers),artwork:artwork.optional(),surface,statement:short,contact:z.boolean(),links:z.array(z.object(action).strict()).max(8)}).strict(),
  modules:z.array(blockSchema).max(64)
}).strict().superRefine((d,ctx)=>{
  const ids=new Set<string>();
  const issue=(path:(string|number)[],message:string)=>ctx.addIssue({code:'custom',path,message});
  if(d.header.headlineArt&&d.header.headlineAlt===undefined&&(!d.header.title.trim()||d.header.title.includes('{{first_name}}')))issue(['header','title'],'Describe the artwork separately.');
  for(const alt of [d.header.headlineAlt,d.header.artwork?.alt,d.footer.artwork?.alt]){
    if(alt?.includes('{{first_name}}'))issue(['artwork'],'Use a fixed image description. Keep names in the live greeting.');
  }
  if(/[\r\n]/.test(d.subject))issue(['subject'],'Subject must be one line.');
  d.modules.forEach((b,i)=>{
    if(ids.has(b.id))issue(['modules',i],'Duplicate block ID.');
    ids.add(b.id);
    if(b.href&&b.type!=='social'&&!link.safeParse(b.href).success)issue(['modules',i,'href'],'Use a Fine Diet destination.');
    for(const p of [b.picture,b.second])if(p&&!p.decorative&&!p.alt.trim())issue(['modules',i],'Describe the image or mark it decorative.');
  });
});
export type Hybrid = z.infer<typeof hybridSchema>;
export type Block = Hybrid['modules'][number];
export type SourceCopy = {subject:string;preheader:string;title:string;body:string;label:string;href:string;hero?:string|null;design?:EmailDesign};
export function block(type:Block['type'], id:string=crypto.randomUUID()):Block {
  return {id,type,hidden:false,eyebrow:'',title:'',body:'',label:'',href:'',size:'regular',style:['callout','media'].includes(type)?'card':'open',
    side:'left',mobile:type==='gallery'?'paired':'stack',radius:type==='image'?'square':'soft',button:type==='social'?'link':'solid',height:24,surface:'theme',align:['letter','details','media'].includes(type)?'left':'center',
    top:type==='image'||type==='spacer'?0:16,bottom:type==='image'||type==='spacer'?0:16,inset:['image','spacer'].includes(type)?0:24};
}
export function fromSource(s:SourceCopy,service=false):Hybrid {
  const legacy=service?undefined:s.design;
  const d:Hybrid={finish:'editorial',version:2,subject:s.subject,preheader:s.preheader,canvas:'#FCFBF5',outer:'#ECEDE9',
    header:{kind:'minimal',brand:'FINE DIET',title:'',body:'',label:'',href:'',align:'left',surface:'theme',inset:24,top:32,bottom:8},
    footer:{kind:service?'minimal':'support',statement:'Nutrition that fits into real life.',contact:true,surface:'theme',links:[]},modules:[]};
  if(legacy?.modules.length){
    d.header.kind='none';
    d.outer=legacy.theme;
    d.canvas=legacy.canvas==='theme'?legacy.theme:legacy.canvas;
    if(legacy.outer!=='theme')d.outer=legacy.outer;
    d.footer.surface=legacy.footer.surface;
    d.footer.contact=legacy.footer.contact;
    d.modules=legacy.modules.map(m=>{
      const b=block(m.type,m.id);
      Object.assign(b,{surface:m.surface==='theme'?legacy.defaultSurface:m.surface,inset:m.inset,top:m.top,bottom:m.bottom});
      if('href' in m)b.href=m.href||'';
      if('text' in m)b.body=m.text;
      if(m.type==='cta')b.label=m.label;
      if(m.type==='spacer')b.height=m.height;
      if(m.type==='image')b.picture={asset:m.asset,alt:m.alt,transcript:m.transcript,decorative:m.decorative};
      if(m.type==='cta'&&m.asset)b.picture={asset:m.asset,alt:m.label,transcript:'',decorative:false};
      return b;
    });
  }else{
    const base=assetUrl('folder/test.png').split('folder/test.png')[0];
    const path=base&&s.hero?.startsWith(base)?s.hero.slice(base.length):'';
    if(path&&assetUrl(path)){
      Object.assign(d.header,{kind:'banner',surface:'dark',align:'center',top:48,bottom:48,photo:{path,width:600,height:240}});
    }
    d.modules.push({...block('text','copy'),align:'left',title:s.title,body:s.body,size:'large'});
    if(s.label)d.modules.push({...block('cta','action'),label:s.label,href:!service&&link.safeParse(s.href).success?s.href:''});
  }
  return d;
}
export function serviceAllowed(d:Hybrid){
  return ['minimal','welcome','none'].includes(d.header.kind)&&!d.header.artwork&&!d.footer.artwork&&!d.header.photo&&!d.header.headlineArt&&!d.header.href&&!d.header.label&&
    d.footer.kind==='minimal'&&!d.footer.links.length&&d.modules.every(m=>
      ['text','letter','cta','spacer','divider','disclosure'].includes(m.type)&&!m.href&&!m.picture&&!m.second);
}
export function designAssets(d:Hybrid){
  const files=[d.header.artwork?.asset,d.footer.artwork?.asset,d.header.headlineArt,d.header.logo,d.header.photo,...d.modules.flatMap(m=>[m.picture?.asset,m.second?.asset])];
  return Array.from(new Set(files.flatMap(a=>a?[a.path]:[])));
}
export function proofReady(d:Hybrid){
  if(d.header.artwork&&!d.header.artwork.alt.trim()||d.footer.artwork&&!d.footer.artwork.alt.trim()||
     d.header.kind!=='none'&&d.header.headlineArt&&d.header.headlineAlt!==undefined&&!d.header.headlineAlt.trim())return false;
  return !!d.subject.trim()&&d.modules.some(m=>!m.hidden&&!!(m.title.trim()||m.body.trim()||m.picture||m.label.trim()));
}
