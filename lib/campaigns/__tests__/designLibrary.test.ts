import {fromSource,block,serviceAllowed} from '../hybrid';
import {templateDesign,insertPart,portion,type Entry,type Binding} from '../designLibrary';
import {layouts} from '../hybridLayouts';
const design=fromSource({title:'One',body:'Two',label:'Read',href:'',subject:'Campaign',preheader:'Inbox'});
design.footer.statement='Saved footer';
design.footer.kind='statement';
design.footer.artwork={asset:{path:'qa/sample.jpg',width:1200,height:300},alt:'Description'};
design.footer.links=[{label:'Care',href:'https://myfinediet.com/care'}];
const footer:Entry={kind:'footer',item:'saved',name:'Footer',revision:1,payload:portion(design,'footer')};
const prefs:Binding={kind:'defaults',name:'Personal letter',item:'defaults:Personal letter',revision:1,payload:{header:'',footer:'saved'}};
it('saves a standalone footer without recipient copy or body',()=>{
  expect(footer.payload.footer).toEqual(design.footer);
  expect(footer.payload.subject).toBe('');
  expect(footer.payload.preheader).toBe('');
  expect(footer.payload.modules).toEqual([]);
  expect(footer.payload.header.title).toBe('');
});
it('applies defaults to future template uses without mutating an earlier email',()=>{
  const before=templateDesign(design,'Personal letter',[]);
  const after=templateDesign(design,'Personal letter',[prefs,footer]);
  expect(before.footer.kind).toBe('support');
  expect(after.footer).toEqual(design.footer);
  expect(after.subject).toEqual(design.subject);
  const changed=portion(design,'footer'); changed.footer.statement='Changed';
  expect(templateDesign(design,'Personal letter',[prefs,{...footer,revision:2,payload:changed}]).footer.statement).toBe('Changed');
  expect(after.footer.statement).toBe('Saved footer');
});
it('inserts a reusable block with a fresh ID',()=>{
  const row:Entry={...footer,kind:'module',payload:portion(design,'module',0)};
  const copy=insertPart(design,row,false,'newid');
  expect(copy.modules[copy.modules.length-1]).toEqual({...design.modules[0],id:'newid'});
  expect(design.modules.length).toBe(2);
});
it('respects the module limit',()=>{
  expect(()=>insertPart({...design,modules:Array.from({length:64},(_,i)=>block('letter','m'+i))},
    {...footer,kind:'module',payload:portion(design,'module')},false,'extra')).toThrow();
});
it('keeps inbox fields when applying a custom template and resolves its defaults',()=>{
  const template:Entry={...footer,kind:'template',item:'custom',payload:portion(design,'template')};
  const base={...design,subject:'Keep',preheader:'Me'};
  const h:Entry={...footer,kind:'header',item:'hdr',payload:portion(design,'header')};
  const copy=templateDesign(base,'custom',[template,h,footer,{...prefs,item:'defaults:custom',payload:{header:'hdr',footer:'saved'}}]);
  expect([copy.subject,copy.preheader]).toEqual(['Keep','Me']);
  expect(copy.footer.artwork).toEqual(design.footer.artwork);
});
it('rejects promotional content for results',()=>{
  expect(()=>insertPart(design,footer,true)).toThrow();
  expect(serviceAllowed(templateDesign(design,'Results notice',[],true))).toBe(true);
});
it.each([...layouts])('keeps the built-in %s usable',k=>{
  expect(templateDesign(design,k,[]).modules.length).toBeGreaterThan(0);
});

it('reuses a saved gallery with both independent destination URLs',()=>{
  const gallery={...block('gallery','gallery'),pictureHref:'https://one.example.com/?utm_content=left',
    secondHref:'https://two.example.com/?utm_content=right'};
  const payload=portion({...design,modules:[gallery]},'module',0);
  const row:Entry={...footer,kind:'module',payload};
  const result=insertPart(design,row,false,'gallery-copy');
  expect(result.modules[result.modules.length-1]).toEqual({...gallery,id:'gallery-copy'});
});

it('saves and inserts footer modules in either section, with independent links intact',()=>{
  const icons={...block('social-icons','icons'),rowItems:[{href:'https://one.example.com/'},{href:'https://two.example.com/'}]};
  const base={...design,footer:{...design.footer,modules:[icons]}};
  const saved:Entry={...footer,kind:'module',payload:portion(base,'module',0,'footer')};
  expect(saved.payload.modules).toEqual([icons]);
  expect(insertPart(base,saved,false,'body-icons','body').modules.slice(-1)).toEqual([{...icons,id:'body-icons'}]);
  expect(insertPart(design,saved,false,'footer-icons','footer').footer.modules).toEqual([{...icons,id:'footer-icons'}]);
  expect(base.footer.modules).toEqual([icons]);
  expect(portion(base,'footer').footer.modules).toEqual([icons]);
  expect(()=>insertPart(design,saved,true,'bad','footer')).toThrow();
  expect(()=>insertPart({...base,footer:{...base.footer,modules:Array.from({length:32},(_,i)=>block('text','m'+i))}},saved,false,'extra','footer')).toThrow();
});
