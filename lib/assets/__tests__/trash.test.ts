import { permanentlyDelete } from '../trash';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
const remove=jest.fn(),maybeSingle=jest.fn();
const eq=jest.fn(),select=jest.fn(),del=jest.fn();
jest.mock('@/lib/supabaseServerClient',()=>({supabaseAdmin:{rpc:jest.fn(),from:jest.fn(),storage:{from:jest.fn()}}}));
beforeEach(()=>{
  jest.resetAllMocks();
  (supabaseAdmin.rpc as jest.Mock).mockResolvedValue({data:{status:'claimed',path:'qa/test.png',token:'claim'}});
  (supabaseAdmin.storage.from as jest.Mock).mockReturnValue({remove});
  (supabaseAdmin.from as jest.Mock).mockReturnValue({delete:del});
  del.mockReturnValue({eq});eq.mockReturnValue({eq,select});select.mockReturnValue({maybeSingle});
  remove.mockResolvedValue({error:null});
  maybeSingle.mockResolvedValue({data:{id:'test'},error:null});
});
it.each(['retained','referenced','busy','unavailable'])('does not delete storage for %s',async status=>{
  (supabaseAdmin.rpc as jest.Mock).mockResolvedValue({data:{status}});
  expect(await permanentlyDelete('test',true)).toBe(status);
  expect(remove).not.toHaveBeenCalled();
  expect(del).not.toHaveBeenCalled();
});
it('requires the claim before removing the object and matching metadata',async()=>{
  expect(await permanentlyDelete('test',false)).toBe('deleted');
  expect(supabaseAdmin.rpc).toHaveBeenCalledWith('claim_media_asset_purge',{p_id:'test',p_early:false});
  expect(remove).toHaveBeenCalledWith(['qa/test.png']);
  expect(eq).toHaveBeenCalledWith('purge_token','claim');
});
it('retains metadata if storage deletion fails',async()=>{
  remove.mockResolvedValue({error:{message:'storage unavailable'}});
  expect(await permanentlyDelete('test',true)).toBe('failed');
  expect(del).not.toHaveBeenCalled();
});
it('never deletes if the reference check fails',async()=>{
  (supabaseAdmin.rpc as jest.Mock).mockResolvedValue({error:{message:'timeout'}});
  expect(await permanentlyDelete('test',true)).toBe('failed');
  expect(remove).not.toHaveBeenCalled();
});
