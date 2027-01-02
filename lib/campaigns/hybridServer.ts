import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { getCampaignEmailsDraft, getCampaignLandingDraft } from './campaignLandingApi';
import type { DesignerVersion } from './designerEntry';
import { fromSource, hybridSchema, isService, scopePattern, serviceAllowed } from './hybrid';

export function designerEnabled(){
  if(process.env.VERCEL_ENV==='production'){
    return process.env.VERCEL_PROJECT_ID==='prj_vYpQqPixU3IFA2ko9uR0HmVJI84I' &&
      process.env.NEXT_PUBLIC_SUPABASE_URL==='https://tssvlflebugqhtogqdfs.supabase.co';
  }
  return process.env.VERCEL_ENV==='preview' &&
    process.env.VERCEL_PROJECT_ID==='prj_rMGC2Hzptg0LiY6uQkTFFJqrIXBt' &&
    process.env.NEXT_PUBLIC_SUPABASE_URL==='https://kifelefcrypszqmelokc.supabase.co' &&
    process.env.CAMPAIGN_PUBLISH_ENABLED==='false' && process.env.CAMPAIGN_PUBLIC_LANDING_ENABLED==='false';
}
export async function sourceFor(scope:string){
  if(!designerEnabled()||!scopePattern.test(scope))return null;
  const [kind,id,key]=scope.split(':');
  if(kind==='single'){
    const {data,error}=await supabaseAdmin.from('email_campaigns')
      .select('name,subject,preview_text,content_json,hero_image_url').eq('id',id).eq('status','draft').maybeSingle();
    if(error)throw new Error('Campaign unavailable');
    if(!data)return null;
    const c=data.content_json||{};
    return {name:data.name as string,design:fromSource({subject:data.subject,preheader:data.preview_text,
      title:c.headline||'',body:c.body||'',label:c.ctaText||'',href:c.ctaUrl||'',hero:data.hero_image_url})};
  }
  const [landing,sequence]=await Promise.all([getCampaignLandingDraft(id),getCampaignEmailsDraft(id)]);
  if(!landing||!sequence||sequence.data.landingSlug!==id||sequence.data.assessmentSlug!==landing.data.assessmentSlug)return null;
  const e=sequence.data.emails.find(m=>m.key===key);
  if(!e||isService(scope)!==(e.category==='transactional'))return null;
  return {name:landing.data.title+' / '+key,design:fromSource({subject:e.subject,preheader:e.preheader,title:'',
    body:e.body.join('\n\n'),label:e.ctaLabel,href:e.ctaDestination,design:e.design},isService(scope))};
}
export const versions=()=>supabaseAdmin.from('campaign_email_design_versions');
export async function readVersion(scope:string,revision?:number){
  let query=versions().select('revision,created_at,design').eq('scope',scope);
  if(revision!==undefined)query=query.eq('revision',revision);
  const {data,error}=await query.order('revision',{ascending:false}).limit(1).maybeSingle();
  if(error)throw new Error('Cannot read revisions');
  if(!data)return null;
  const design=hybridSchema.parse(data.design);
  if(isService(scope)&&!serviceAllowed(design))throw new Error('Invalid results draft');
  return {revision:Number(data.revision),savedAt:String(data.created_at),design};
}

/** The same authorized, versioned draft is used by all three designer entry points. */
export async function readInitialDesigner(scope:string):Promise<DesignerVersion|null>{
  const source=await sourceFor(scope);
  if(!source)return null;
  const saved=await readVersion(scope);
  return JSON.parse(JSON.stringify({name:source.name,...(saved||{design:source.design,revision:0,savedAt:null})}));
}
