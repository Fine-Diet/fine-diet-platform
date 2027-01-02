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

import { layouts, layoutFor } from '../hybridLayouts';
import { renderHybridOriginal } from '../renderHybridOriginal';
import { designAssets } from '../hybrid';

it.each([...layouts])('renders %s with live and fallback type without modifying the source',key=>{
  const initial=fromSource(source);
  const before=JSON.stringify(initial);
  const d=layoutFor(key,initial);
  expect(JSON.stringify(initial)).toEqual(before);
  expect(d.subject).toEqual(source.subject);
  expect(d.preheader).toEqual(source.preheader);
  expect(hybridSchema.safeParse(d).success).toBe(true);
  const html=renderHybrid(d).html;
  expect(html).toContain('Avenir Next');
  expect(html).toContain('max-width:350px');
  expect(html).not.toContain('href=');
  expect(html).not.toContain('undefined');
  expect(html.match(/<table /g)?.length).toBe(html.match(/<\/table>/g)?.length);
  expect(renderHybrid(d,false,'',{arial:true}).html).not.toContain('Avenir Next');
  expect(renderHybrid(d,true).html).not.toContain('<img');
  if(key==='Results notice')expect(serviceAllowed(d)).toBe(true);
});
it('preserves saved unstyled revisions exactly',()=>{
  const d=fromSource(source);
  delete d.finish;
  expect(renderHybrid(d)).toEqual(renderHybridOriginal(d));
});
it('limits image placeholders to layout preview',()=>{
  const d=layoutFor('Journal introduction',fromSource(source));
  expect(renderHybrid(d,false,'',{guides:true}).html).toContain('Card image');
  expect(renderHybrid(d).html).not.toContain('Card image');
  expect(renderHybrid(d).text).not.toContain('Card image');
});
it('keeps headline images accessible, rejects personalized art and checks stored assets',()=>{
  const d=layoutFor('Journal introduction',fromSource(source));
  d.header.headlineArt=asset;
  expect(designAssets(d)).toContain(asset.path);
  expect(renderHybrid(d).html).toContain('alt="Your body is talking"');
  expect(renderHybrid(d,true).html).toContain('Your body is talking');
  expect(renderHybrid(d).text).toContain('Your body is talking');
  d.header.title='Hi {{first_name}}';
  expect(hybridSchema.safeParse(d).success).toBe(false);
});
it('renders the responsive paired gallery and details with live labels',()=>{
  const d=layoutFor('Product spotlight',fromSource(source));
  const m=d.modules.find(b=>b.type==='gallery')!;
  m.picture=m.second={asset,alt:'Lunch',transcript:'Lunch',decorative:false};
  expect(renderHybrid(d).html.match(/alt="Lunch"/g)).toHaveLength(2);
  expect(renderHybrid(d).html).toContain('<strong>What I ate</strong>');
  m.mobile='stack';
  expect(renderHybrid(d).html).toContain('class="stack" width="49%"');
});

import { proofReady } from '../hybrid';
it('keeps a live first name above a fixed headline without repeating the greeting',()=>{
  const d=layoutFor('Member welcome',fromSource(source));
  d.header.body=d.header.title;
  d.header.headlineArt=asset;
  d.header.headlineAlt='';
  expect(hybridSchema.safeParse(d).success).toBe(true);
  expect(renderHybrid(d,false,'Jordan').html.match(/Hi Jordan/g)).toHaveLength(1);
  expect(proofReady(d)).toBe(false);
  d.header.headlineAlt='Fine Diet guide';
  expect(proofReady(d)).toBe(true);
  expect(renderHybrid(d,false,'Jordan').html).toContain('alt="Fine Diet guide"');
  expect(renderHybrid(d,true,'Jordan').html).toContain('Fine Diet guide');
});
it('renders fixed header and footer at full width while keeping contact and navigation live',()=>{
  const d=layoutFor('Product spotlight',fromSource(source));
  d.header.kind='none';
  d.header.artwork={asset,alt:'Top banner'};
  d.footer.artwork={asset:{...asset,path:'qa/bottom.png'},alt:'Bottom banner'};
  const out=renderHybrid(d);
  expect(out.html).toContain('width="600" alt="Top banner"');
  expect(out.html).toContain('width="600" alt="Bottom banner"');
  expect(out.html).toContain('Contact Fine Diet');
  expect(out.html).toContain('Programs');
  expect(out.html).not.toContain(d.footer.statement);
  expect(renderHybrid(d,true).html).not.toContain('<img');
  expect(out.text).toContain('Bottom banner');
  expect(designAssets(d)).toEqual([asset.path,'qa/bottom.png']);
  expect(serviceAllowed(d)).toBe(false);
});

it('keeps tracked external destinations across all V2 destination fields',()=>{
  const url='https://book.example.com/visit?utm_source=email&utm_campaign=welcome%20series#booking';
  const d=fromSource({...source,href:url});
  d.header.label='Book'; d.header.href=url;
  d.footer.links=[{label:'Learn more',href:url}];
  d.modules.push({...block('social','social'),label:'Follow',href:'https://www.instagram.com/finediet/?utm_source=email'});
  const saved=hybridSchema.parse(d);
  expect(saved.header.href).toBe(url);
  expect(saved.footer.links[0].href).toBe(url);
  expect(saved.modules[1].href).toBe(url);
  expect(renderHybrid(saved).destinations).toEqual(expect.arrayContaining(['Book — '+url,'Explore — '+url,'Learn more — '+url]));
  expect(renderHybrid(saved).html).not.toContain('href=');
  expect(serviceAllowed(saved)).toBe(false);
});

it.each(['editorial','original'] as const)('links assigned images and buttons in %s inbox tests only',finish=>{
  const tracked='https://booking.example.com/start?utm_source=email&utm_campaign=launch';
  const d=fromSource({...source,href:tracked});
  d.finish=finish;
  const pic={asset,alt:'Book a visit',transcript:'Learn more',decorative:false};
  d.modules=[
    {...block('image','linked'),picture:pic,href:tracked},
    {...block('image','unlinked'),picture:{...pic,alt:'Unlinked'}},
    {...block('gallery','gallery'),picture:pic,second:pic,href:tracked},
    {...block('cta','button'),label:'Start',href:tracked}
  ];
  d.footer.links=[{label:'Book',href:tracked}];
  const proof=renderHybrid(d,false,'',{proofLinks:true});
  const escaped='https://booking.example.com/start?utm_source=email&amp;utm_campaign=launch';
  expect(proof.html).toContain('<a href="'+escaped+'"');
  expect(proof.html.match(/<a href="[^"]+"[^>]*><img[^>]*><\/a>/g)).toHaveLength(3);
  expect(proof.html.match(/<a href="/g)).toHaveLength(5);
  expect(proof.html).toContain('padding:0px 0px 0px');
  expect(proof.text).toContain(tracked);
  expect(renderHybrid(d).html).not.toContain('href=');
});
