import { assetUrl, type EmailAsset, type EmailSurface } from './emailDesign';
import { hybridSchema, imageDestination, type Block, type Hybrid } from './hybrid';
import { colorPalette, escapeHtml as esc, emailAnchor } from './renderEmailDesign';
import {renderImageRow,renderLiveLegal} from './hybridExtras';
import { renderHybridOriginal } from './renderHybridOriginal';

const table='role="presentation" border="0" cellspacing="0" cellpadding="0" width="100%"';
const nest=(cells:string)=>`<table ${table} style="table-layout:fixed;color:inherit"><tr>${cells}</tr></table>`;
const styleSheet=`
html,body{margin:0!important;padding:0!important;width:100%!important;-webkit-text-size-adjust:100%}
table{border-spacing:0} td{overflow-wrap:anywhere;word-break:break-word}
@media screen and (max-width:500px){
  .stack{display:block!important;width:100%!important;box-sizing:border-box}
  .stack img{max-width:100%!important}
  .hero{height:400px!important}.banner{height:126px!important}.welcome{height:172px!important}
  .display{font-size:36px!important;line-height:38px!important;letter-spacing:-1.2px!important}
  .intro{font-size:16px!important;line-height:21px!important}
  .small{font-size:20px!important;line-height:23px!important}
  .regular{font-size:26px!important;line-height:29px!important}
  .large{font-size:31px!important;line-height:34px!important}
  .compact{padding:12px!important}.compact h2{font-size:17px!important;line-height:20px!important}
  .compact .prose{font-size:15px!important;line-height:19px!important}
  .statement{font-size:24px!important;line-height:28px!important}
  .letter .prose{font-size:17px!important;line-height:25px!important}
  .pill{font-size:16px!important;padding:11px 24px!important}
}
@media screen and (max-width:350px){
  .display{font-size:31px!important;line-height:34px!important}
  .compact{padding:9px!important}
}`;
const fontStack="'Eina 03','Eina03','Avenir Next',Avenir,'Century Gothic','Helvetica Neue',Arial,sans-serif";
const image=(a:EmailAsset,alt:string,width:number,radius='0px')=>{
  const url=assetUrl(a.path);
  return url?`<img src="${esc(url)}" width="${width}" alt="${esc(alt)}" style="display:block;width:100%;max-width:${width}px;height:auto;border:0;border-radius:${radius};font-size:16px;line-height:22px">`:esc(alt);
};
type Preview={arial?:boolean;guides?:boolean;proofLinks?:boolean};
export function renderHybrid(input:Hybrid,off=false,name='',preview:Preview={}){
  const d=hybridSchema.parse(input);
  const proofLinks=preview.proofLinks===true;
  if(d.finish!=='editorial')return renderHybridOriginal(d,off,name,proofLinks);
  const family=preview.arial?'Arial,sans-serif':fontStack;
  const personalize=(s:string)=>s.replaceAll('{{first_name}}',()=>name.trim()||'there');
  const live=(s:string)=>esc(personalize(s)).replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>').replace(/\n/g,'<br>');
  const text:string[]=[],destinations:string[]=[];
  const record=(...lines:string[])=>lines.filter(Boolean).forEach(s=>text.push(personalize(s)));
  const palette=(s:EmailSurface)=>{
    const tone=colorPalette(s==='theme'?d.canvas:s);
    const isLight=tone.ink.toLowerCase()==='#000000'||tone.ink===colorPalette('light').ink;
    const ink=isLight?'#26231B':'#FFFFFF';
    const soft=['#FFFFFF','#FDF9EE','#D2CFC8','#F0EDE3','#D8D5CC'].includes(tone.bg.toUpperCase());
    return {...tone,ink:soft?'#555348':isLight&&/^#F[0-9A-F][DEF][0-9A-F][CDEF]/i.test(tone.bg)?ink:tone.ink,
      button:isLight?'#252219':'#FCFBF5',onButton:isLight?'#FCFBF5':'#252219',
      line:isLight?'#CCCAC1':'#6D695E',card:isLight?'#FFFFFF':'#37342D',cardInk:ink};
  };
  const outer=colorPalette(d.outer).bg;
  let rows='';
  const row=(m:Pick<Block,'surface'|'align'|'top'|'bottom'|'inset'|'textColor'>,html:string,extra='',cls='')=>{
    const p=palette(m.surface);
    rows+=`<tr><td class="${cls}" align="${m.align}" bgcolor="${p.bg}" style="background-color:${p.bg};color:${m.textColor||p.ink};font-family:${family};font-size:17px;line-height:24px;text-align:${m.align};padding:${m.top}px ${m.inset}px ${m.bottom}px;${extra}">${html}</td></tr>`;
  };
  const action=(label:string,href:string,p:ReturnType<typeof palette>,style:Block['button']='solid',gap=22)=>{
    if(!label)return '';
    if(href)destinations.push(label+' — '+href);
    record(label);
    if(proofLinks&&href)record(href);
    const ink=style==='solid'?p.onButton:style==='pale'?'#22221D':p.ink;
    const fill=style==='solid'?p.button:style==='pale'?'#B7CAD9':'transparent';
    const link=style==='link';
    return `<div style="padding-top:${gap}px">${emailAnchor(`<span class="${link?'inline':'pill'}" style="display:inline-block;box-sizing:border-box;max-width:100%;padding:${link?'0':'13px 34px'};font-family:${family};font-size:${link?16:18}px;line-height:22px;color:${ink};background-color:${fill};border-radius:40px;text-align:center;${style==='outline'?'border:1px solid currentColor;':link?'font-weight:600;text-decoration:underline;':''}">${live(label)}</span>`,href,proofLinks)}</div>`;
  };
  const h=d.header;
  const fixed=(art:NonNullable<Hybrid['header']['artwork']>,surface:EmailSurface)=>{
    record(art.alt);
    row({surface,align:'center',inset:0,top:0,bottom:0},off?esc(art.alt):image(art.asset,art.alt,600),off?'':'font-size:0;line-height:0;');
  };
  if(h.artwork)fixed(h.artwork,h.surface);
  if(h.kind!=='none'&&(!h.artwork||h.title||h.body||h.label||h.headlineArt)){
    const photo=!h.artwork&&h.photo&&!off&&['hero','banner'].includes(h.kind)?assetUrl(h.photo.path):'';
    const p=palette(h.surface);
    const alt=h.headlineAlt??h.title;
    const greeting=!!h.headlineArt&&h.title.includes('{{first_name}}');
    const showTitle=!h.headlineArt||greeting;
    const intro=greeting&&h.body.trim()===h.title.trim()?'':h.body;
    record(h.artwork?'':h.brand,showTitle?h.title:'',h.headlineArt?alt:'',intro);
    const mark=h.artwork?'':h.logo&&!off?nest(`<td align="${h.align}">${image(h.logo,h.brand,102)}</td>`):
      `<strong style="font-size:17px;line-height:20px;letter-spacing:-.55px">${esc(h.brand)}</strong>`;
    const display=(s:string)=>s?`<h1 class="display" style="margin:${mark?26:0}px 0 0;font-family:${family};font-weight:400;font-size:46px;line-height:48px;letter-spacing:-1.6px">${live(s)}</h1>`:'';
    const title=(showTitle?display(h.title):'')+(h.headlineArt?
      (off?(greeting?'<div>'+esc(alt)+'</div>':display(alt)):
      '<div style="padding-top:25px">'+nest(`<td align="${h.align}">${image(h.headlineArt,alt,600-2*h.inset)}</td>`)+'</div>'):'');
    const height=h.artwork?0:{hero:462,banner:210,welcome:218,minimal:0}[h.kind];
    const pos=h.position||(h.kind==='welcome'?'top':'middle');
    const background=photo?`background-image:url('${esc(photo)}');background-position:center;background-size:cover;background-repeat:no-repeat;`:'';
    row(h,mark+title+(intro?`<div class="intro" style="padding-top:15px;font-size:18px;line-height:24px">${live(intro)}</div>`:'')+
      action(h.label,h.href,p,h.kind==='hero'?'pale':'solid'),(height?`height:${height}px;vertical-align:${pos};`:'')+background,h.kind);
  }
  function renderBlocks(blocks:Block[]){
  for(const m of blocks){
    if(m.hidden)continue;
    if(m.type==='image-row'||m.type==='social-icons'){
      const extra=renderImageRow(m,off,proofLinks,preview.guides);
      text.push(...extra.text);destinations.push(...extra.destinations);
      row(m,extra.html,off?'':'font-size:0;line-height:0;');continue;
    }
    const p=palette(m.surface), width=600-2*m.inset;
    if(m.type==='spacer'){row(m,`<div style="height:${m.height}px;font-size:0;line-height:0">&nbsp;</div>`);continue}
    if(m.type==='divider'){row(m,`<div style="border-top:1px solid ${p.line};font-size:0;line-height:0">&nbsp;</div>`);continue}
    const r={square:0,soft:12,round:24}[m.radius]+'px';
    const card=m.style==='card',media=m.type==='media',paired=m.mobile==='paired';
    const flush=card&&media&&paired;
    const corners=flush?(m.side==='left'?r+' 0 0 '+r:'0 '+r+' '+r+' 0'):r;
    const guide=preview.guides&&!off;
    const pic=(key:'picture'|'second',w:number,slot='')=>{
      const a=m[key];
      if(!a)return guide&&slot?nest(`<td height="${media?132:195}" align="center" bgcolor="#E3E4DC" style="border-radius:${corners};color:#53584E;font:14px/20px Arial,sans-serif">${slot}</td>`):'';
      if(!a.decorative)record(a.transcript||a.alt);
      const href=imageDestination(m,key);
      if(m.type==='gallery'&&href){
        destinations.push((a.alt|| (key==='picture'?'Image 1':'Image 2'))+' — '+href);
        if(proofLinks)record(href);
      }
      const alt=proofLinks&&href?(a.alt||m.label||'Open link'):(a.decorative?'':a.alt);
      return off?(a.decorative?'':emailAnchor(live(a.transcript||a.alt),href,proofLinks)):emailAnchor(image(a.asset,personalize(alt),w,corners),href,proofLinks,true);
    };
    const pair=m.type==='gallery'&&((m.second&&m.picture)||(guide&&!m.picture&&!m.second));
    const half=Math.floor((width-12)/2);
    const stack=paired?'':'class="stack"';
    const slot=media?'Card image':m.type==='feature'?'Feature image':m.type==='image'?'Full-width image':'';
    const ratio=card?50:36;
    let art=pair?nest(`<td ${stack} width="49%">${pic('picture',half,'Image 1')}</td><td ${stack} width="2%" height="10"></td><td ${stack} width="49%">${pic('second',half,'Image 2')}</td>`):
      pic(m.type==='gallery'&&!m.picture?'second':'picture',m.type==='social'?32:media?Math.floor(width*ratio/100):width,slot);
    if(m.type==='image'||(m.type==='cta'&&m.picture)){
      if(m.href)destinations.push((m.label||m.picture?.alt||'Image')+' — '+m.href);
      if(proofLinks&&m.href&&art)record(m.href);
      if(art)row(m,art,off?'':'font-size:0;line-height:0;');
      continue;
    }
    const details=m.type==='details',letter=m.type==='letter';
    const point={small:22,regular:30,large:38}[m.size];
    const size=m.textSize??(letter?19:m.type==='disclosure'?13:m.type==='announcement'?15:m.size==='large'?18:m.size==='small'?16:17);
    record(m.eyebrow,m.title,m.body);
    const head=m.eyebrow?`<span style="display:inline-block;font-size:13px;line-height:18px;${details?'border:1px solid currentColor;border-radius:20px;padding:0 9px;margin-right:8px;vertical-align:middle':'font-weight:bold;margin-bottom:9px'}">${live(m.eyebrow)}</span>`:'';
    const title=m.title?`<h2 class="${m.size}" style="${details?'display:inline;vertical-align:middle;':''}font-family:${family};font-weight:400;font-size:${point}px;line-height:${point+4}px;letter-spacing:-.65px;margin:0">${live(m.title)}</h2>`:'';
    const paragraphs=m.body?m.body.split(/\n\n+/).map((s,i)=>`<div class="prose" style="font-size:${size}px;line-height:${size+(letter?9:6)}px;padding-top:${i?20:title?media?6:12:0}px">${live(s)}</div>`).join(''):'';
    if(m.href&&!m.label&&m.type!=='gallery'){
      destinations.push((m.title||m.body||m.picture?.alt||m.second?.alt||'Image')+' — '+m.href);
      if(proofLinks)record(m.href);
    }
    const hasMedia=media&&!!art;
    let copy=(details&&(head||title)?`<div style="padding-bottom:10px;border-bottom:1px solid ${p.line}">${head+title}</div>`:head+title)+paragraphs+action(m.label,m.href,p,m.button,title||paragraphs?22:0);
    if(m.href&&!m.label&&!art&&m.type!=='gallery')copy=emailAnchor(copy,m.href,proofLinks);
    if(m.type==='social'&&art)art=nest('<td align="'+m.align+'">'+art+'</td>');
    if(media&&art){
      const left=`<td ${stack} width="${ratio}%" valign="middle" style="line-height:${off?'22':'0'}px">${art}</td>`;
      const right=`<td class="${paired?'compact':'stack'}" align="${m.align}" valign="middle" style="padding:20px;color:${m.textColor||(card?p.cardInk:p.ink)}">${copy}</td>`;
      art=nest(m.side==='left'?left+right:right+left);
    }else art+=art&&copy?`<div style="padding-top:20px">${copy}</div>`:copy;
    if(card)art=nest(`<td align="${m.align}" bgcolor="${p.card}" style="color:${m.textColor||p.cardInk};padding:${hasMedia?'0':'24px'};border-radius:${r}">${art}</td>`);
    row(m,art,'',m.type);
  }
  }
  renderBlocks(d.modules);
  const f=d.footer,p=palette(f.surface);
  const statement=f.kind==='statement', split=f.kind==='split', support=f.kind==='support';
  const identity='<strong style="font-size:16px;letter-spacing:-.55px">FINE DIET</strong>';
  const contact=f.contact?(support?'Have a question? Visit our Help Center':'Contact Fine Diet'):'';
  const legal='Privacy · Terms · Internal preview only';
  if(f.artwork)fixed(f.artwork,f.surface);
  else record(statement?f.statement:'Fine Diet');
  const links=f.links.filter(l=>l.label).map(l=>{
    if(l.href)destinations.push(l.label+' — '+l.href);
    record(l.label);
    if(proofLinks&&l.href)record(l.href);
    const label=emailAnchor(live(l.label),l.href,proofLinks);
    return statement?`<div style="border-top:1px solid ${p.line};padding:11px 0;font-size:18px">${label}</div>`:
      `<span style="display:${split?'block':'inline-block'};padding:3px 6px;font-size:14px">${label}</span>`;
  }).join('');
  const rule=`border-top:1px solid ${p.line};`;
  let end=identity+links;
  if(split)end=nest(`<td valign="top">${identity}</td><td align="right" valign="top" style="font-size:13px">© Fine Diet</td>`)+
    `<div style="${rule}margin-top:20px;padding-top:12px">`+nest(`<td valign="top">${links}</td><td valign="top" align="right" style="font-size:14px">${contact}</td>`)+'</div>';
  if(statement)end=`<div class="statement" style="font-size:30px;line-height:34px;letter-spacing:-.65px;padding-bottom:24px">${live(f.statement)}</div>${links}`;
  if(support)end=`<div style="${rule}padding-top:26px">${links||identity}</div>`;
  if(f.artwork)end=links;
  if((!split||f.artwork)&&contact)end+=`<div style="padding-top:16px;font-size:${support?17:14}px">${contact}</div>`;
  record(contact);
  const footerBlocks=f.modules||[];
  if(!footerBlocks.length&&!f.legal){
    record(legal);
    row({surface:f.surface,align:support?'center':'left',top:32,bottom:32,inset:24},
      end+`<div style="${support?'':rule}margin-top:20px;padding-top:15px;font-size:13px;line-height:19px">${legal}</div>`,statement&&!f.artwork?'border-radius:20px 20px 0 0;':'');
  }else{
    if(end)row({surface:f.surface,align:support?'center':'left',top:32,bottom:16,inset:24},end);
    renderBlocks(footerBlocks);
    if(f.legal){const liveLegal=renderLiveLegal(f.legal,proofLinks);text.push(...liveLegal.text);destinations.push(...liveLegal.destinations);row(f.legal,liveLegal.html);}
    else {record(legal);row({surface:f.surface,align:support?'center':'left',top:16,bottom:24,inset:24},`<div style="font-size:13px;line-height:19px">${legal}</div>`);}
  }
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="referrer" content="no-referrer"><style>${styleSheet}</style><!--[if mso]><style>td,div,h1,h2,span{font-family:Arial,sans-serif!important}</style><![endif]--></head><body style="margin:0;padding:0;background:${outer}"><div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${esc(personalize(d.preheader))}</div><table ${table} bgcolor="${outer}"><tr><td align="center" style="padding:0"><!--[if mso]><table width="600"><tr><td><![endif]--><table ${table} bgcolor="${palette('theme').bg}" style="width:100%;max-width:600px;table-layout:fixed;margin:0 auto">${rows}</table><!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`;
  return {html,text:text.join('\n\n').replace(/\*\*([^*\n]+)\*\*/g,'$1'),destinations};
}
