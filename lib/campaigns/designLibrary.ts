import { z } from 'zod';
import { fromSource, hybridSchema, serviceAllowed, type Hybrid } from './hybrid';
import { layouts, layoutFor, type Layout } from './hybridLayouts';

export const kinds=['footer','header','module','template'] as const;
export type Kind=typeof kinds[number];
export type Entry={item:string;name:string;revision:number;kind:Kind;payload:Hybrid};
export type Defaults={header:string;footer:string};
export type Binding={item:string;kind:'defaults';name:string;revision:number;payload:Defaults};
export type LibraryRow=Entry|Binding;
export const idSchema=z.string().uuid();
export const targetSchema=z.union([idSchema,z.enum(layouts)]);
export const bindings=z.object({header:z.union([idSchema,z.literal('')]),footer:z.union([idSchema,z.literal('')])}).strict();
export function portion(input:Hybrid,kind:Kind,index=0,section:'body'|'footer'='body'):Hybrid{
  const blank=fromSource({subject:'',preheader:'',title:'',label:'',href:'',body:''},true);
  blank.modules=[];
  if(kind==='template')return hybridSchema.parse({...input,subject:'',preheader:''});
  if(kind==='module'){
    const modules=section==='footer'?input.footer.modules||[]:input.modules;
    if(!modules[index])throw Error('Select a module first.');
    blank.modules=[modules[index]];
  }else if(kind==='header')blank.header=input.header;
  else blank.footer=input.footer;
  return hybridSchema.parse(blank);
}
export function insertPart(base:Hybrid,row:Entry,service=false,id?:string,section:'body'|'footer'='body'):Hybrid{
  const next={...base,finish:'editorial' as const};
  if(row.kind==='header')next.header=row.payload.header;
  if(row.kind==='footer')next.footer=row.payload.footer;
  if(row.kind==='module'){
    if(!row.payload.modules[0])throw Error('Saved module is empty.');
    const added={...row.payload.modules[0],id:id||crypto.randomUUID()};
    if(section==='footer')next.footer={...base.footer,modules:[...(base.footer.modules||[]),added]};
    else next.modules=[...base.modules,added];
  }
  const design=hybridSchema.parse(row.kind==='template'?
    {...row.payload,subject:base.subject,preheader:base.preheader}:next);
  if(service&&!serviceAllowed(design))throw Error('This layout is unavailable for results notices.');
  return design;
}
export function templateDesign(base:Hybrid,key:string,rows:LibraryRow[],service=false){
  const custom=rows.find((r):r is Entry=>r.item===key&&r.kind==='template');
  if(!custom&&!layouts.includes(key as Layout))throw Error('Template unavailable.');
  let next=custom?insertPart(base,custom,service):layoutFor(key as Layout,base);
  const prefs=rows.find((r):r is Binding=>r.kind==='defaults'&&r.item==='defaults:'+key);
  for(const part of ['header','footer'] as const){
    const id=prefs?.payload[part];
    if(!id)continue;
    const saved=rows.find((r):r is Entry=>r.item===id&&r.kind===part);
    if(!saved)throw Error('A default is unavailable. Review the template defaults.');
    next=insertPart(next,saved,service);
  }
  if(service&&!serviceAllowed(next))throw Error('Choose a service-compatible template.');
  return next;
}
