import type { NextApiRequest,NextApiResponse } from 'next';
import { z } from 'zod';
import { requireRoleFromApi } from '@/lib/authServer';
import { hybridSchema,isService,scopePattern,serviceAllowed } from '@/lib/campaigns/hybrid';
import { designerEnabled,readVersion,sourceFor,versions } from '@/lib/campaigns/hybridServer';

const save=z.object({expected:z.number().int().min(0),design:hybridSchema}).strict();
export default async function handler(req:NextApiRequest,res:NextApiResponse){
  res.setHeader('Cache-Control','private, no-store');
  const fail=(status:number,error:string)=>res.status(status).json({error});
  if(!designerEnabled())return fail(404,'Designer unavailable');
  const actor=await requireRoleFromApi(req,res,['editor','admin']);
  if(!actor)return;
  const scope=String(req.query.scope||'');
  try{
    const source=await sourceFor(scope);
    if(!source)return fail(404,'This draft is unavailable or no longer editable.');
    if(req.method==='GET'){
      if(req.query.library==='1'){
        if(isService(scope))return res.json({library:[]});
        const data:{scope:string;revision:number;title:string}[]=[];
        for(let start=0;;start+=500){
          const page=await versions().select('scope,revision,title:design->>subject')
            .order('scope').order('revision',{ascending:false}).range(start,start+499);
          if(page.error||!page.data)return fail(503,'Saved designs unavailable');
          data.push(...page.data as {scope:string;revision:number;title:string}[]);
          if(page.data.length<500)break;
        }
        const seen=new Set([scope]);
        const library=(data||[]).filter(row=>{
          if(seen.has(row.scope)||!scopePattern.test(row.scope)||isService(row.scope))return false;
          seen.add(row.scope);
          return true;
        });
        return res.json({library});
      }
      const rev=req.query.revision===undefined?undefined:Number(req.query.revision);
      if(rev!==undefined&&(!Number.isSafeInteger(rev)||rev<0))return fail(400,'Invalid revision');
      const row=rev===0?null:await readVersion(scope,rev);
      if(rev&&!row)return fail(404,'Unknown revision');
      return res.json({name:source.name,...(row||{revision:0,design:source.design,savedAt:null})});
    }
    if(req.method!=='POST')return fail(405,'Method not allowed');
    if(!req.headers.host||req.headers.origin!=='https://'+req.headers.host||
      req.headers['content-type']?.split(';')[0]!=='application/json')return fail(403,'Use the campaign editor');
    const input=save.safeParse(req.body);
    if(!input.success)return fail(400,'Invalid email design');
    const {expected,design}=input.data;
    if(isService(scope)&&!serviceAllowed(design))return fail(400,'Only service content is permitted here.');
    const latest=await readVersion(scope);
    const conflict=()=>fail(409,'A newer revision exists. Open it in another tab before continuing.');
    if((latest?.revision||0)!==expected)return conflict();
    const {data,error}=await versions().insert({scope,revision:expected+1,design,actor_id:actor.id})
      .select('revision,created_at').single();
    if(error?.code==='23505')return conflict();
    if(error||!data)return fail(503,'Save not confirmed. Check revision history before retrying.');
    return res.json({revision:data.revision,savedAt:data.created_at});
  }catch{return fail(503,'Unable to load this draft. No fallback was applied.')}
}
