import handler from '../../../pages/api/admin/email-designs/index';
import { fromSource } from '../hybrid';
import { designerEnabled, sourceFor, readVersion, versions } from '../hybridServer';
import { requireRoleFromApi } from '@/lib/authServer';
jest.mock('@/lib/authServer',()=>({requireRoleFromApi:jest.fn()}));
jest.mock('../hybridServer',()=>({
  designerEnabled:jest.fn(), sourceFor:jest.fn(), readVersion:jest.fn(), versions:jest.fn()
}));
const design=fromSource({subject:'Review',preheader:'',title:'',body:'Hello',label:'Explore',href:'https://booking.example.com/?utm_source=email&utm_campaign=welcome'});
const insert=jest.fn();
const single=jest.fn();
beforeEach(()=>{
  jest.resetAllMocks();
  (designerEnabled as jest.Mock).mockReturnValue(true);
  (requireRoleFromApi as jest.Mock).mockResolvedValue({id:'editor'});
  (sourceFor as jest.Mock).mockResolvedValue({name:'Original',design});
  (readVersion as jest.Mock).mockResolvedValue(null);
  (versions as jest.Mock).mockReturnValue({insert});
  insert.mockReturnValue({select:()=>({single})});
  single.mockResolvedValue({data:{revision:1,created_at:'now'}});
});
async function run(scope:string,method='POST',expected=0){
  const req={method,headers:{host:'stage',origin:'https://stage','content-type':'application/json'},
    query:{scope},body:{expected,design}};
  const res={status:jest.fn().mockReturnThis(),json:jest.fn(),setHeader:jest.fn()};
  await handler(req as any,res as any);
  return res;
}
const seq='sequence:qa-campaign-alpha:E1';
it.each([seq,'single:bc4d620c-239f-4af5-bee4-3915b14a6ab1'])('saves only to the new history for %s',async scope=>{
  const res=await run(scope);
  expect(insert).toHaveBeenCalledWith({scope,revision:1,design,actor_id:'editor'});
  expect(res.json).toHaveBeenCalledWith({revision:1,savedAt:'now'});
});
it('reads the original without writing',async()=>{
  const res=await run(seq,'GET');
  expect(res.json).toHaveBeenCalledWith({name:'Original',revision:0,design,savedAt:null});
  expect(insert).not.toHaveBeenCalled();
});
it('rejects a stale save',async()=>{
  (readVersion as jest.Mock).mockResolvedValue({revision:1});
  expect((await run(seq)).status).toHaveBeenCalledWith(409);
  expect(insert).not.toHaveBeenCalled();
});
it('handles concurrent inserts as conflicts',async()=>{
  single.mockResolvedValue({error:{code:'23505'}});
  expect((await run(seq)).status).toHaveBeenCalledWith(409);
});
it('rejects a nonservice layout for T0',async()=>{
  expect((await run('sequence:qa-campaign-alpha:T0')).status).toHaveBeenCalledWith(400);
  expect(insert).not.toHaveBeenCalled();
});
it('never reads or writes drafts outside allowed environments or before authorization',async()=>{
  (designerEnabled as jest.Mock).mockReturnValue(false);
  expect((await run(seq)).status).toHaveBeenCalledWith(404);
  (designerEnabled as jest.Mock).mockReturnValue(true);
  (requireRoleFromApi as jest.Mock).mockResolvedValue(null);
  await run(seq);
  expect(sourceFor).not.toHaveBeenCalled();
  expect(insert).not.toHaveBeenCalled();
});
