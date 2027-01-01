import type {NextApiRequest,NextApiResponse} from 'next';
import {z} from 'zod';
import {requireRoleFromApi} from '@/lib/authServer';
import {supabaseAdmin} from '@/lib/supabaseServerClient';
import {designerEnabled,readVersion,sourceFor,versions} from '@/lib/campaigns/hybridServer';
import {type Hybrid,hybridSchema,isService,scopePattern,serviceAllowed} from '@/lib/campaigns/hybrid';
import {bindings,idSchema,insertPart,kinds,portion,targetSchema,type Entry,type LibraryRow} from '@/lib/campaigns/designLibrary';
import {randomUUID} from 'node:crypto';

const expected=z.number().int().min(0);
const command=z.discriminatedUnion('action',[
  z.object({action:z.literal('save'),kind:z.enum(kinds),item:idSchema.optional(),expected,name:z.string().trim().min(1).max(100),payload:hybridSchema}).strict(),
  z.object({action:z.literal('defaults'),target:targetSchema,expected,payload:bindings}).strict(),
  z.object({action:z.literal('apply'),item:idSchema,revision:expected,targets:z.array(z.object({scope:z.string().regex(scopePattern),expected}).strict()).min(1).max(25)}).strict()
]);
const table=()=>supabaseAdmin.from('campaign_email_library_versions');
async function catalog(){
  const rows:LibraryRow[]=[];
  for(let i=0;;i+=100){
    const {data,error}=await supabaseAdmin.from('campaign_email_library_latest').select('*').order('item').range(i,i+99);
    if(error||!data)throw Error('Library unavailable');
    rows.push(...data as LibraryRow[]);
    if(data.length<100)return rows;
  }
}
export default async function handler(req:NextApiRequest,res:NextApiResponse){
  res.setHeader('Cache-Control','private, no-store');
  const fail=(status:number,error:string)=>res.status(status).json({error});
  if(!designerEnabled())return fail(404,'Designer unavailable');
  const actor=await requireRoleFromApi(req,res,['editor','admin']);
  if(!actor)return;
  try{
    if(req.method==='GET'){
      if(req.query.item){
        const item=idSchema.safeParse(req.query.item);
        const revision=Number(req.query.revision);
        if(!item.success||!Number.isSafeInteger(revision)||revision<1)return fail(400,'Invalid revision');
        const {data,error}=await table().select('*').eq('item',item.data).eq('revision',revision).maybeSingle();
        if(error||!data)return fail(404,'Revision unavailable');
        return res.json({entry:data});
      }
      return res.json({rows:await catalog()});
    }
    if(req.method!=='POST')return fail(405,'Method not allowed');
    if(!req.headers.host||req.headers.origin!=='https://'+req.headers.host||
      req.headers['content-type']?.split(';')[0]!=='application/json')return fail(403,'Use the campaign editor');
    const parsed=command.safeParse(req.body);
    if(!parsed.success)return fail(400,'Check the name, content and selection.');
    const input=parsed.data;
    const rows=await catalog();
    const conflict=()=>fail(409,'A newer version exists. Refresh the library and review it before saving.');
    if(input.action==='apply'){
      const entry=rows.find((r):r is Entry=>r.item===input.item&&(r.kind==='footer'||r.kind==='header'));
      if(!entry||entry.revision!==input.revision)return conflict();
      const writes:{scope:string;revision:number;design:Hybrid;actor_id:string}[]=[];
      for(const t of input.targets){
        if(isService(t.scope)||!t.expected||!await sourceFor(t.scope))return fail(409,'Choose editable V2 campaign drafts.');
        const current=await readVersion(t.scope);
        if(!current||current.revision!==t.expected)return conflict();
        writes.push({scope:t.scope,revision:t.expected+1,design:insertPart(current.design,entry),actor_id:actor.id});
      }
      const {error}=await versions().insert(writes);
      if(error?.code==='23505')return conflict();
      if(error)throw error;
      return res.json({updated:writes.length});
    }
    const item=input.action==='defaults'?'defaults:'+input.target:input.item||randomUUID();
    const previous=rows.find(r=>r.item===item);
    if((previous?.revision||0)!==input.expected)return conflict();
    let record;
    if(input.action==='defaults'){
      if(idSchema.safeParse(input.target).success&&!rows.some(r=>r.item===input.target&&r.kind==='template'))return fail(400,'Unknown template');
      for(const kind of ['header','footer'] as const){
        const id=input.payload[kind];
        if(!id)continue;
        const part=rows.find(r=>r.item===id&&r.kind===kind);
        if(!part||!('version' in part.payload)||(input.target==='Results notice'&&!serviceAllowed(part.payload)))return fail(400,'Choose compatible defaults.');
      }
      record={kind:'defaults',name:input.target,payload:input.payload};
    }else{
      if((input.item&&!previous)||(previous&&previous.kind!==input.kind))return fail(400,'Choose an existing item of the same type.');
      if(input.kind==='module'&&input.payload.modules.length!==1)return fail(400,'Select one module.');
      const payload=portion(input.payload,input.kind);
      if(!serviceAllowed(payload)&&rows.some(r=>r.kind==='defaults'&&r.name==='Results notice'&&[r.payload.header,r.payload.footer].includes(item)))
        return fail(400,'Remove the Results notice default before adding promotional content.');
      record={kind:input.kind,name:input.name,payload};
    }
    const {error}=await table().insert({...record,item,actor_id:actor.id,revision:input.expected+1});
    if(error?.code==='23505')return conflict();
    if(error)throw error;
    return res.json({item,revision:input.expected+1});
  }catch{return fail(503,'Could not confirm the operation. Refresh the library to check the saved revision.')}
}
