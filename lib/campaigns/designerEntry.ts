import type { Hybrid } from './hybrid';
import type { CampaignEmailDraft } from './campaignLandingTypes';

export type DesignerVersion={name:string;design:Hybrid;revision:number;savedAt:string|null};

/** Select a marketing draft first so V2 does not appear restricted by the T0 service slot. */
export function selectSequenceKey(emails:Pick<CampaignEmailDraft,'key'|'category'>[], requested:unknown, legacy=false):string|null {
  if(requested!==undefined)return typeof requested==='string'&&emails.some(email=>email.key===requested)?requested:null;
  return (!legacy&&emails.find(email=>email.category!=='transactional')?.key)||emails[0]?.key||null;
}
export function campaignSequenceHref(slug:string,key:string,legacy=false):string{
  return '/admin/campaign-landings/'+encodeURIComponent(slug)+'/emails?email='+encodeURIComponent(key)+(legacy?'&editor=legacy':'');
}
export function singleCampaignHref(id:string,legacy=false):string{
  return '/admin/campaigns/'+encodeURIComponent(id)+(legacy?'?editor=legacy':'');
}
