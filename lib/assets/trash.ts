import { supabaseAdmin } from '@/lib/supabaseServerClient';

const RETENTION_MS=30*24*60*60*1000;
export type PurgeResult='deleted'|'referenced'|'unavailable'|'retained'|'busy'|'failed';
export async function permanentlyDelete(id:string,early:boolean):Promise<PurgeResult>{
  const {data,error}=await supabaseAdmin.rpc('claim_media_asset_purge',{p_id:id,p_early:early});
  if(error||!data)return 'failed';
  if(['referenced','unavailable','retained','busy'].includes(data.status))return data.status as PurgeResult;
  if(data.status!=='claimed'||typeof data.path!=='string'||typeof data.token!=='string')return 'failed';
  const {error:storageError}=await supabaseAdmin.storage.from('assets').remove([data.path]);
  // Never remove metadata when object removal failed. Retry stale claims later.
  if(storageError)return 'failed';
  const {data:deleted,error:dbError}=await supabaseAdmin.from('media_assets').delete()
    .eq('id',id).eq('purge_token',data.token).select('id').maybeSingle();
  return dbError||!deleted?'failed':'deleted';
}
export async function purgeExpired(){
  const cutoff=new Date(Date.now()-RETENTION_MS).toISOString();
  const stale=new Date(Date.now()-15*60*1000).toISOString();
  const {data,error}=await supabaseAdmin.from('media_assets').select('id')
    .lte('trashed_at',cutoff).or('purge_started_at.is.null,purge_started_at.lt.'+stale)
    .order('purge_checked_at',{ascending:true,nullsFirst:true}).limit(20);
  if(error)throw new Error('Could not list expired assets');
  const totals:Record<PurgeResult,number>={deleted:0,referenced:0,unavailable:0,retained:0,busy:0,failed:0};
  for(const a of data||[]){
    try{totals[await permanentlyDelete(a.id,false)]++}catch{totals.failed++}
  }
  return totals;
}
