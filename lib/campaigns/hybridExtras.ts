import type {Block,LegalFooter} from './hybrid';
import {assetUrl} from './emailDesign';
import {emailAnchor,escapeHtml as esc} from './renderEmailDesign';

type Extra = {html:string;text:string[];destinations:string[]};
const table='role="presentation" border="0" cellspacing="0" cellpadding="0"';

export function renderImageRow(m:Block,off:boolean,proofLinks:boolean,guides=false):Extra{
  const items=m.rowItems||[];
  if(!items.length)return {html:'',text:[],destinations:[]};
  const icon=m.type==='social-icons', gap=m.rowGap??12, count=items.length;
  const available=600-2*m.inset;
  const size=icon?Math.min(m.iconSize??24,Math.floor((available-gap*(count-1))/count)):Math.floor((available-gap*(count-1))/count);
  const total=size*count+gap*(count-1), unit=100*size/total, space=100*gap/total;
  const text:string[]=[],destinations:string[]=[];
  const cells=items.map((item,index)=>{
    const p=item.picture;
    let content='';
    if(p){
      const name=p.alt||'Image '+(index+1),fallback=p.transcript||name;
      if(!p.decorative||item.href)text.push(fallback);
      if(item.href){destinations.push(name+' — '+item.href);if(proofLinks)text.push(item.href);}
      const src=assetUrl(p.asset.path);
      if(off||!src)content=p.decorative&&!item.href?'':emailAnchor(esc(fallback),item.href,proofLinks);
      else {
        const radius=m.radius==='square'?0:m.radius==='soft'?12:24;
        // Fixed, equal-width cells shrink with the message on small screens.
        content=emailAnchor(`<img src="${esc(src)}" width="${size}" alt="${esc(p.decorative&&!item.href?'':name)}" style="display:block;margin:0 auto;width:100%;max-width:${size}px;height:auto;border:0;border-radius:${icon?0:radius}px">`,item.href,proofLinks,true);
      }
    }else if(guides&&!off)content=`<div style="background:#E3E4DC;color:#53584E;height:${icon?size:108}px;font:12px/18px Arial,sans-serif">Image ${index+1}</div>`;
    const cell=`<td width="${unit.toFixed(4)}%" align="center" valign="middle" style="padding:0;${off?'':'font-size:0;line-height:0;'}">${content}</td>`;
    return (index&&gap?`<td width="${space.toFixed(4)}%" style="font-size:0;line-height:0">&nbsp;</td>`:'')+cell;
  }).join('');
  return {html:`<table ${table} align="${icon?m.align:'center'}" width="${total}" style="width:100%;max-width:${total}px;table-layout:fixed;border-spacing:0"><tr>${cells}</tr></table>`,text,destinations};
}

export function renderLiveLegal(legal:LegalFooter,proofLinks:boolean):Extra{
  const text:string[]=[],destinations:string[]=[];
  const lines=[legal.company.trim(),legal.address.trim()||'Mailing address pending',legal.notice.trim()].filter(Boolean);
  text.push(...lines);
  const nav=[[legal.privacyLabel,legal.privacyHref],[legal.termsLabel,legal.termsHref]].filter(([label])=>label.trim());
  const navHtml=nav.map(([label,href])=>{
    text.push(label);
    if(href){destinations.push(label+' — '+href);if(proofLinks)text.push(href);}
    return emailAnchor(esc(label),href,proofLinks);
  });
  // Inbox tests do not have a live recipient subscription. Keep its label visible
  // and do not generate a generic or fake unsubscribe URL.
  const unsubscribe=(legal.unsubscribeLabel.trim()||'Unsubscribe')+' (test only)';
  navHtml.push(esc(unsubscribe));text.push(unsubscribe,'Internal preview only');
  const html=`<div style="font-size:${legal.size}px;line-height:${legal.size+6}px">${lines.map(s=>`<div style="padding-bottom:10px">${esc(s).replace(/\n/g,'<br>')}</div>`).join('')}<div>${navHtml.join(' · ')}</div><div style="padding-top:8px">Internal preview only</div></div>`;
  return {html,text,destinations};
}
