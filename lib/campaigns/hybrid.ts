import { z } from 'zod';
import { asset, assetUrl, link, spacing, surface, themeColor, hexColor, type EmailDesign, type EmailSurface } from './emailDesign';

export const blockTypes = ['text','letter','media','gallery','image-row','social-icons','details','feature','callout','image','cta','announcement','divider','spacer','disclosure','social'] as const;
export const headers = ['minimal','welcome','banner','hero','none'] as const;
export const footers = ['support','statement','split','minimal'] as const;
export const scopePattern = /^(?:single:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|sequence:[a-z0-9]+(?:-[a-z0-9]+)*:(?:T0|E[123]|A[12]|C[123]))$/;
export const isService = (scope: string) => scope.endsWith(':T0');
const short = z.string().max(300);
const copy = z.string().max(12000);
const action = {label: short, href: z.union([link,z.literal('')])};
const picture = z.object({asset, alt: short, transcript: z.string().max(6000), decorative:z.boolean()}).strict();
export const rowGaps=[0,4,8,12,16,24] as const;
export const iconSizes=[16,20,24,32,40,48] as const;
export const textSizes=[12,13,14,16,17,18,20,22,24] as const;
const rowItem=z.object({picture:picture.optional(),href:action.href}).strict();
const artwork=z.object({asset,alt:short}).strict();
const layout = {surface, align:z.enum(['left','center','right']), inset:spacing, top:spacing, bottom:spacing};
const blockSchema = z.object({
  ...layout, label:short, href:z.union([link,z.literal('')]), id:z.string().regex(/^[\w-]{1,96}$/), type:z.enum(blockTypes),
  hidden:z.boolean(), eyebrow:short, title:short, body:copy, picture:picture.optional(), second:picture.optional(),
  pictureHref:action.href.optional(), secondHref:action.href.optional(),
  rowItems:z.array(rowItem).min(2).max(4).optional(), rowGap:z.union([z.literal(0),z.literal(4),z.literal(8),z.literal(12),z.literal(16),z.literal(24)]).optional(),
  iconSize:z.union([z.literal(16),z.literal(20),z.literal(24),z.literal(32),z.literal(40),z.literal(48)]).optional(),
  textColor:hexColor.optional(), textSize:z.union([z.literal(12),z.literal(13),z.literal(14),z.literal(16),z.literal(17),z.literal(18),z.literal(20),z.literal(22),z.literal(24)]).optional(),
  size:z.enum(['small','regular','large']), style:z.enum(['open','card']), side:z.enum(['left','right']),
  radius:z.enum(['square','soft','round']), button:z.enum(['solid','pale','outline','link']),
  mobile:z.enum(['stack','paired']), height:spacing,
}).strict();
const legalSchema=z.object({...layout,textColor:hexColor.optional(),company:short,address:copy,notice:copy,
  privacyLabel:short,privacyHref:action.href,termsLabel:short,termsHref:action.href,unsubscribeLabel:short,
  size:z.union([z.literal(12),z.literal(13),z.literal(14),z.literal(16)])}).strict();
export const legalSizes=[12,13,14,16] as const;
export const hybridSchema = z.object({
  finish:z.enum(['original','editorial']).optional(),version:z.literal(2),subject:short,preheader:z.string().max(1000),canvas:themeColor,outer:themeColor,
  header:z.object({...layout,...action,kind:z.enum(headers),artwork:artwork.optional(),headlineAlt:short.optional(),position:z.enum(['top','middle','bottom']).optional(),headlineArt:asset.optional(),title:short,body:copy,photo:asset.optional(),logo:asset.optional(),brand:short}).strict(),
  footer:z.object({kind:z.enum(footers),artwork:artwork.optional(),surface,statement:short,contact:z.boolean(),links:z.array(z.object(action).strict()).max(8),modules:z.array(blockSchema).max(32).optional(),legal:legalSchema.optional()}).strict(),
  modules:z.array(blockSchema).max(64)
}).strict().superRefine((d,ctx)=>{
  const ids=new Set<string>();
  const issue=(path:(string|number)[],message:string)=>ctx.addIssue({code:'custom',path,message});
  if(d.header.headlineArt&&d.header.headlineAlt===undefined&&(!d.header.title.trim()||d.header.title.includes('{{first_name}}')))issue(['header','title'],'Describe the artwork separately.');
  for(const alt of [d.header.headlineAlt,d.header.artwork?.alt,d.footer.artwork?.alt]){
    if(alt?.includes('{{first_name}}'))issue(['artwork'],'Use a fixed image description. Keep names in the live greeting.');
  }
  if(/[\r\n]/.test(d.subject))issue(['subject'],'Subject must be one line.');
  const validateBlocks=(blocks:typeof d.modules,path:(string|number)[])=>{
    ids.clear();
    blocks.forEach((b,i)=>{
    if(ids.has(b.id))issue([...path,i],'Duplicate block ID.');
    ids.add(b.id);
    if(b.type!=='gallery'&&(b.pictureHref!==undefined||b.secondHref!==undefined))issue([...path,i],'Separate image destinations are available only on galleries.');
    const isRow=b.type==='image-row'||b.type==='social-icons';
    if(isRow&&!b.rowItems)issue([...path,i],'Add two to four image slots.');
    if(!isRow&&(b.rowItems!==undefined||b.rowGap!==undefined||b.iconSize!==undefined))issue([...path,i],'Row settings are available only on image and icon rows.');
    if(b.type!=='social-icons'&&b.iconSize!==undefined)issue([...path,i],'Icon size is supported only on social icons.');
    (b.rowItems||[]).forEach((item,j)=>{
      if(item.picture&&item.href&&(item.picture.decorative||!item.picture.alt.trim()))issue([...path,i,'rowItems',j],'Linked images need descriptive alt text.');
    });
    for(const p of [b.picture,b.second,...(b.rowItems||[]).map(item=>item.picture)])if(p&&!p.decorative&&!p.alt.trim())issue([...path,i],'Describe the image or mark it decorative.');
    });
  };
  validateBlocks(d.modules,['modules']);
  validateBlocks(d.footer.modules||[],['footer','modules']);
});
export type Hybrid = z.infer<typeof hybridSchema>;
export type Block = Hybrid['modules'][number];
export type LegalFooter=NonNullable<Hybrid['footer']['legal']>;
export function newLegalFooter(surface:EmailSurface='theme'):LegalFooter{
  return {surface,align:'center',top:24,bottom:24,inset:24,size:13,company:'Fine Diet',address:'',notice:'',
    privacyLabel:'Privacy Policy',privacyHref:'',termsLabel:'Terms & Conditions',termsHref:'',unsubscribeLabel:'Unsubscribe'};
}
export function allBlocks(d:Hybrid):Block[]{return [...d.modules,...(d.footer.modules||[])];}
// Legacy galleries used a single URL. An explicitly empty new field unlinks that image.
export function imageDestination(block:Block,key:'picture'|'second'):string {
  return block.type==='gallery'?(key==='picture'?block.pictureHref:block.secondHref)??block.href:block.href;
}
export type SourceCopy = {subject:string;preheader:string;title:string;body:string;label:string;href:string;hero?:string|null;design?:EmailDesign};
export function block(type:Block['type'], id:string=crypto.randomUUID()):Block {
  return {id,type,...(type==='gallery'?{pictureHref:'',secondHref:''}:{}),
    ...((type==='image-row'||type==='social-icons')?{rowItems:[{href:''},{href:''}],rowGap:12 as const}:{}),
    ...(type==='social-icons'?{iconSize:24 as const}:{}),hidden:false,eyebrow:'',title:'',body:'',label:'',href:'',size:'regular',style:['callout','media'].includes(type)?'card':'open',
    side:'left',mobile:['gallery','image-row','social-icons'].includes(type)?'paired':'stack',radius:type==='image'?'square':'soft',button:type==='social'?'link':'solid',height:24,surface:'theme',align:['letter','details','media'].includes(type)?'left':'center',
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
    d.footer.kind==='minimal'&&!d.footer.links.length&&!d.footer.modules?.length&&!d.footer.legal&&d.modules.every(m=>
      ['text','letter','cta','spacer','divider','disclosure'].includes(m.type)&&!m.href&&!m.picture&&!m.second);
}
export function designAssets(d:Hybrid){
  const files=[d.header.artwork?.asset,d.footer.artwork?.asset,d.header.headlineArt,d.header.logo,d.header.photo,...allBlocks(d).flatMap(m=>[m.picture?.asset,m.second?.asset,...(m.rowItems||[]).map(i=>i.picture?.asset)])];
  return Array.from(new Set(files.flatMap(a=>a?[a.path]:[])));
}
export function proofReady(d:Hybrid){
  if(d.header.artwork&&!d.header.artwork.alt.trim()||d.footer.artwork&&!d.footer.artwork.alt.trim()||
     d.header.kind!=='none'&&d.header.headlineArt&&d.header.headlineAlt!==undefined&&!d.header.headlineAlt.trim())return false;
  if(allBlocks(d).some(m=>!m.hidden&&m.rowItems?.some(i=>!i.picture||(!i.picture.decorative&&!i.picture.alt.trim()))))return false;
  return !!d.subject.trim()&&d.modules.some(m=>!m.hidden&&!!(m.title.trim()||m.body.trim()||m.picture||m.rowItems?.some(i=>i.picture)||m.label.trim()));
}
