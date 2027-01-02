import { assetUrl, type EmailAsset, type EmailSurface } from './emailDesign';
import { hybridSchema, imageDestination, type Block, type Hybrid } from './hybrid';
import { colorPalette, escapeHtml as esc, emailAnchor } from './renderEmailDesign';
import {renderImageRow,renderLiveLegal} from './hybridExtras';

const table='role="presentation" border="0" cellspacing="0" cellpadding="0" width="100%"';
const nest=(cells:string)=>`<table ${table} style="table-layout:fixed;color:inherit"><tr>${cells}</tr></table>`;
const live=(s:string)=>esc(s).replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>').replace(/\n/g,'<br>');
const image=(a:EmailAsset,alt:string,width:number,radius=0)=>{
  const url=assetUrl(a.path);
  return url?`<img src="${esc(url)}" width="${width}" alt="${esc(alt)}" style="display:block;width:100%;max-width:${width}px;height:auto;border:0;border-radius:${radius}px">`:esc(alt);
};
// The preview is inert by default. Explicit inbox tests can render saved links.
export function renderHybridOriginal(input:Hybrid,off=false,name='',proofLinks=false){
  const d=hybridSchema.parse(input);
  const personalize=(s:string)=>s.replaceAll('{{first_name}}',()=>name.trim()||'there');
  const text:string[]=[],destinations:string[]=[];
  const record=(...lines:string[])=>lines.filter(Boolean).forEach(s=>text.push(personalize(s)));
  const palette=(s:EmailSurface)=>colorPalette(s==='theme'?d.canvas:s);
  const outer=colorPalette(d.outer).bg;
  let rows='';
  const row=(m:Pick<Block,'surface'|'align'|'top'|'bottom'|'inset'|'textColor'>,html:string,extra='')=>{
    const p=palette(m.surface);
    rows+=`<tr><td align="${m.align}" bgcolor="${p.bg}" style="background-color:${p.bg};color:${m.textColor||p.ink};font:16px/1.5 Arial,sans-serif;text-align:${m.align};padding:${m.top}px ${m.inset}px ${m.bottom}px;overflow-wrap:anywhere;word-break:break-word;${extra}">${html}</td></tr>`;
  };
  const action=(label:string,href:string,p:ReturnType<typeof palette>,style:Block['button']='solid',gap=16)=>{
    if(!label)return '';
    if(href)destinations.push(label+' — '+href);
    record(label);
    if(proofLinks&&href)record(href);
    const ink=style==='solid'?p.bg:style==='pale'?'#24241e':p.ink;
    const fill=style==='solid'?p.ink:style==='pale'?'#BCD3E2':'transparent';
    return `<div style="padding-top:${gap}px">${emailAnchor(`<strong style="display:inline-block;box-sizing:border-box;max-width:100%;padding:${style==='link'?'0':'13px 24px'};font:16px/1.3 Arial,sans-serif;color:${ink};background-color:${fill};border-radius:32px;${style==='outline'?'border:1px solid currentColor;':style==='link'?'text-decoration:underline;':''}">${live(personalize(label))}</strong>`,href,proofLinks)}</div>`;
  };
  const h=d.header;
  if(h.kind!=='none'){
    const photo=h.photo&&!off&&['hero','banner'].includes(h.kind)?assetUrl(h.photo.path):'';
    const p=palette(h.surface);
    record(h.brand,h.title,h.body);
    const mark=h.logo&&!off?nest(`<td align="${h.align}">${image(h.logo,h.brand,118)}</td>`):
      `<strong style="font-size:18px;letter-spacing:-.6px">${esc(h.brand)}</strong>`;
    const title=h.title?`<h1 style="margin:24px 0 0;font:normal 36px/1.13 Arial,sans-serif;letter-spacing:-1px">${live(personalize(h.title))}</h1>`:'';
    row(h,mark+title+(h.body?`<div style="padding-top:12px">${live(personalize(h.body))}</div>`:'')+
      action(h.label,h.href,p,h.kind==='hero'?'pale':'solid'),(h.kind==='hero'?'height:420px;vertical-align:middle;':h.kind==='banner'?'height:144px;vertical-align:middle;':'')+(photo?`background-image:url('${esc(photo)}');background-position:center;background-size:cover;background-repeat:no-repeat;`:''));
  }
  function renderBlocks(blocks:Block[]){
  for(const m of blocks){
    if(m.hidden)continue;
    if(m.type==='image-row'||m.type==='social-icons'){
      const extra=renderImageRow(m,off,proofLinks);
      text.push(...extra.text);destinations.push(...extra.destinations);
      row(m,extra.html,off?'':'font-size:0;line-height:0;');continue;
    }
    const p=palette(m.surface), width=600-2*m.inset;
    if(m.type==='spacer'){row(m,`<div style="height:${m.height}px;font-size:0">&nbsp;</div>`);continue}
    if(m.type==='divider'){row(m,'<div style="border-top:1px solid #aaa99f;font-size:0;line-height:0">&nbsp;</div>');continue}
    const radius={square:0,soft:10,round:28}[m.radius];
    const pic=(key:'picture'|'second',w:number)=>{
      const a=m[key];
      if(!a)return '';
      if(!a.decorative)record(a.transcript||a.alt);
      const href=imageDestination(m,key);
      if(m.type==='gallery'&&href){
        destinations.push((a.alt|| (key==='picture'?'Image 1':'Image 2'))+' — '+href);
        if(proofLinks)record(href);
      }
      const alt=proofLinks&&href?(a.alt||m.label||'Open link'):(a.decorative?'':a.alt);
      return off?(a.decorative?'':emailAnchor(live(a.transcript||a.alt),href,proofLinks)):emailAnchor(image(a.asset,alt,w,radius),href,proofLinks,true);
    };
    const pair=m.type==='gallery'&&m.second&&m.picture;
    const half=Math.floor((width-12)/2);
    const stack=m.mobile==='stack'?'class="stack"':'';
    let art=pair?nest(`<td ${stack} width="49%">${pic('picture',half)}</td><td ${stack} width="2%" height="10"></td><td ${stack} width="49%">${pic('second',half)}</td>`):
      pic(m.type==='gallery'&&!m.picture?'second':'picture',m.type==='social'?32:m.type==='media'?Math.floor(width*.4):width);
    if(m.type==='image'||(m.type==='cta'&&m.picture)){
      if(m.href)destinations.push((m.label||m.picture?.alt)+' — '+m.href);
      if(proofLinks&&m.href&&art)record(m.href);
      if(art)row(m,art,off?'':'font-size:0;line-height:0;');
      continue;
    }
    const point={small:20,regular:25,large:34}[m.size];
    const size=m.textSize??(m.type==='disclosure'?13:m.type==='announcement'?14:m.size==='large'?18:16);
    record(m.eyebrow,m.title,m.body);
    const head=m.eyebrow?`<div style="font-size:13px;font-weight:bold;padding-bottom:8px">${live(personalize(m.eyebrow))}</div>`:'';
    const title=m.title?`<h2 style="font:normal ${point}px/1.15 Arial,sans-serif;letter-spacing:-.5px;margin:0">${live(personalize(m.title))}</h2>`:'';
    const paragraphs=m.body?m.body.split(/\n\n+/).map((s,i)=>`<div style="font-size:${size}px;padding-top:${i?16:title?10:0}px">${live(personalize(s))}</div>`).join(''):'';
    if(m.href&&!m.label&&m.type!=='gallery'){
      destinations.push((m.title||m.body||m.picture?.alt||m.second?.alt||'Image')+' — '+m.href);
      if(proofLinks)record(m.href);
    }
    let copy=head+title+paragraphs+action(m.label,m.href,p,m.button,title||paragraphs?16:0);
    if(m.href&&!m.label&&!art&&m.type!=='gallery')copy=emailAnchor(copy,m.href,proofLinks);
    if(m.type==='social'&&art)art=nest('<td align="'+m.align+'">'+art+'</td>');
    if(m.type==='media'&&art){
      const left=`<td ${stack} width="40%" valign="middle">${art}</td>`;
      const right=`<td ${stack} align="${m.align}" valign="middle" style="padding:14px">${copy}</td>`;
      art=nest(m.side==='left'?left+right:right+left);
    }else art+=art&&copy?`<div style="padding-top:16px">${copy}</div>`:copy;
    if(m.style==='card')art=nest(`<td align="${m.align}" style="padding:12px;border:1px solid #aaa99f;border-radius:${radius}px">${art}</td>`);
    row(m,art);
  }
  }
  renderBlocks(d.modules);
  const f=d.footer,p=palette(f.surface);
  const links=f.links.map(l=>action(l.label,l.href,p,'link',8)).join('');
  const identity='<strong>FINE DIET</strong>';
  const support=f.contact?'Contact Fine Diet':'';
  const legal='Privacy · Terms · Unsubscribe (preview only) · Mailing address pending';
  let end=identity+links;
  if(f.kind==='split')end=nest('<td>'+identity+'</td><td align="right">'+links+'</td>');
  if(f.kind==='statement'){record(f.statement);end='<div style="font-size:24px;line-height:1.25">'+live(f.statement)+'</div>'+links}
  const footerBlocks=f.modules||[];
  if(!footerBlocks.length&&!f.legal){
    record('Fine Diet',support,legal);
    row({surface:f.surface,align:f.kind==='support'?'center':'left',top:32,bottom:32,inset:24},
      end+'<div style="margin-top:18px;font-size:13px">'+support+(support?'<br>':'')+legal+'</div>');
  }else{
    if(f.artwork){record(f.artwork.alt);row({surface:f.surface,align:'center',top:0,bottom:0,inset:0},off?esc(f.artwork.alt):image(f.artwork.asset,f.artwork.alt,600),'font-size:0;line-height:0;');end=links;}
    else record('Fine Diet');
    record(support);
    if(end||support)row({surface:f.surface,align:f.kind==='support'?'center':'left',top:32,bottom:16,inset:24},end+(support?'<div>'+support+'</div>':''));
    renderBlocks(footerBlocks);
    if(f.legal){const liveLegal=renderLiveLegal(f.legal,proofLinks);text.push(...liveLegal.text);destinations.push(...liveLegal.destinations);row(f.legal,liveLegal.html);}
    else {record(legal);row({surface:f.surface,align:'center',top:16,bottom:24,inset:24},'<div style="font-size:13px">'+legal+'</div>');}
  }
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="referrer" content="no-referrer"><style>html,body{margin:0!important;padding:0!important;width:100%!important}table{border-spacing:0}@media(max-width:420px){.stack{display:block!important;width:100%!important;box-sizing:border-box}h1{font-size:30px!important}}</style></head><body style="margin:0;padding:0;background:${outer}"><div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${esc(personalize(d.preheader))}</div><table ${table} bgcolor="${outer}"><tr><td align="center" style="padding:0"><!--[if mso]><table width="600"><tr><td><![endif]--><table ${table} bgcolor="${palette('theme').bg}" style="width:100%;max-width:600px;table-layout:fixed;margin:0 auto">${rows}</table><!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`;
  return {html,text:text.join('\n\n').replace(/\*\*([^*\n]+)\*\*/g,'$1'),destinations};
}
