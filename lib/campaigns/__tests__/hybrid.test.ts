import { block, blockTypes, footers, fromSource, headers, hybridSchema, scopePattern, serviceAllowed } from '../hybrid';
import { newDesign, type EmailDesign } from '../emailDesign';
import { renderHybrid } from '../renderHybrid';
import { CAMPAIGN_EMAIL_KEYS } from '../campaignLandingTypes';

const href='https://myfinediet.com/start';
const source={subject:'Your guide',preheader:'Take a look',title:'Hi {{first_name}}',body:'One **meal**\n\nTwo',label:'Explore',href};
const asset={path:'qa/photo.jpg',width:1200,height:640};
const original=process.env.NEXT_PUBLIC_SUPABASE_URL;
beforeAll(()=>{process.env.NEXT_PUBLIC_SUPABASE_URL='https://synthetic.supabase.co'});
afterAll(()=>{
  if(original===undefined)delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  else process.env.NEXT_PUBLIC_SUPABASE_URL=original;
});

it('covers all sequence slots and isolates individual drafts',()=>{
  expect(CAMPAIGN_EMAIL_KEYS.every(k=>scopePattern.test('sequence:qa-campaign-alpha:'+k))).toBe(true);
  expect(scopePattern.test('single:bc4d620c-239f-4af5-bee4-3915b14a6ab1')).toBe(true);
  expect(scopePattern.test('sequence:qa:E9')).toBe(false);
});
it('converts a saved sequence design without mutating the source or adding image gutters',()=>{
  const design:EmailDesign={...newDesign(),modules:[{type:'image',asset,id:'full',surface:'theme',top:0,bottom:0,inset:0,
    decorative:false,alt:'Alt',transcript:'Image description',href}]};
  const before=JSON.stringify(design);
  const d=fromSource({...source,design});
  const {html}=renderHybrid(d);
  expect(html).toContain('padding:0px 0px 0px');
  expect(html).toContain('width="600" alt="Alt"');
  expect(html).toContain('border-radius:0px');
  expect(renderHybrid(d,true).html).toContain('Image description');
  expect(renderHybrid(d,true).html).not.toContain('<img');
  expect(JSON.stringify(design)).toBe(before);
});
it('personalizes and escapes the preview and holds links',()=>{
  const d=fromSource(source);
  const out=renderHybrid(d,false,'<script>');
  expect(out.html).toContain('&lt;script&gt;');
  expect(out.html).toContain('<strong>meal</strong>');
  expect(out.html).not.toContain('href=');
  expect(out.destinations).toEqual(['Explore — '+href]);
  expect(renderHybrid(d).text).toContain('Hi there');
  d.modules[0].hidden=true;
  expect(renderHybrid(d).text).not.toContain('Hi');
});
it('round trips every module and header/footer combination',()=>{
  const d=fromSource(source);
  d.modules=blockTypes.map(k=>block(k,k));
  d.header.photo=asset;
  for(const kind of headers)for(const f of footers){
    d.header.kind=kind;
    d.footer.kind=f;
    expect(hybridSchema.parse(JSON.parse(JSON.stringify(d)))).toEqual(d);
    expect(renderHybrid(d,true).html).not.toContain('photo.jpg');
  }
});
it('keeps results separate from promotions and image layouts',()=>{
  const d=fromSource(source,true);
  expect(serviceAllowed(d)).toBe(true);
  d.modules.push(block('image','photo'));
  expect(serviceAllowed(d)).toBe(false);
});
it('rejects arbitrary CSS, duplicate IDs and unsafe destinations',()=>{
  const d=fromSource(source);
  expect(hybridSchema.safeParse({...d,canvas:'url(test)'}).success).toBe(false);
  expect(hybridSchema.safeParse({...d,modules:[d.modules[0],d.modules[0]]}).success).toBe(false);
  d.modules[1].href='javascript:alert(1)';
  expect(hybridSchema.safeParse(d).success).toBe(false);
});
