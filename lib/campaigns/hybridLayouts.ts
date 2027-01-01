import { block, fromSource, type Hybrid, type Block } from './hybrid';

export const layouts = ['Journal introduction','Product spotlight','Member welcome','Personal letter','Results notice'] as const;
export type Layout = typeof layouts[number];

// Fresh designs, never library references. Keep the recipient and subject settings with the draft.
export function layoutFor(key:Layout, source:Hybrid):Hybrid {
  const notice=key==='Results notice';
  const d=fromSource({subject:source.subject,preheader:source.preheader,title:'',label:'',body:'',href:''},notice);
  d.modules=[];
  const add=(kind:Block['type'],patch:Partial<Block>)=>{
    d.modules.push({...block(kind,'sample-'+d.modules.length),...patch});
  };
  const h=d.header, f=d.footer;
  h.align='center';
  h.logo=source.header.logo;
  d.canvas='#FFFFFF';
  if(key==='Journal introduction'||key==='Product spotlight'){
    const intro=key==='Journal introduction';
    d.canvas=intro?'#F3F1EF':'#FCFCF3';
    Object.assign(h,{kind:'hero',surface:'#28241D',position:intro?'top':'middle',
      title:intro?'Your body is talking':'Make your next meal a better meal.',
      body:intro?'See what your meals and your mood have in common.':'Connect the dots between what you eat and how you feel.',
      label:'Start my journal'});
    if(intro){
      add('text',{title:'A clearer picture of your day',body:'A few notes can help you spot what tends to happen together.',top:32});
      for(const [title,body] of [
        ['Meals','Start with what was on your plate.'],
        ['Energy','Note how you felt a couple of hours later.'],
        ['Digestion','Record any discomfort and when it started.'],
        ['Sleep','Add a note about the night before.']
      ])add('media',{title,body,top:8,bottom:8,mobile:'paired',size:'small',inset:16});
      add('cta',{label:'Start my journal',bottom:32});
      add('divider',{top:0});
      add('feature',{title:'Built for real life',body:'One meal is enough to get started. You can add the rest when you have time.',label:'Explore Fine Diet',inset:16});
      f.kind='split';
      f.links=[{label:'1:1 Care',href:''},{label:'Programs',href:''},{label:'Journal',href:''}];
    }else{
      add('callout',{body:'Try a simple experiment this week. Pick one meal to write about each day.',label:'Start my journal',inset:0,top:0,radius:'round'});
      add('text',{title:'One meal. Two moments.',body:'Here’s what a journal entry can look like.',top:32});
      add('gallery',{bottom:8});
      add('details',{eyebrow:'01',title:'At lunch',body:'**What I ate**\nRice, beans, avocado and lime.\n\n**How I felt**\nHungry after a long morning of calls.',top:8});
      add('gallery',{bottom:8});
      add('details',{eyebrow:'02',title:'Later that day',body:'**What I noticed**\nMy energy felt steady through the afternoon.\n\n**What I want to try**\nPack the same lunch on Thursday.',top:8});
      add('cta',{label:'Write my first entry',bottom:48});
      Object.assign(f,{kind:'statement',surface:'#262219',statement:'Building the future of personalized nutrition, where real change fits into real life.',
        links:['1:1 Care','Programs','Blog'].map(label=>({label,href:''}))});
    }
  }else if(key==='Member welcome'){
    Object.assign(h,{kind:'welcome',surface:'#D2CFC8',title:'Hi {{first_name}},\nwelcome to Fine Diet.',bottom:48});
    add('text',{body:'Your journal is a place to get curious about your habits. Start with a meal you remember and add one detail about how you felt.',label:'Open my journal',top:32,bottom:32});
    add('divider',{top:0});
    for(const [title,body] of [['Start small','Choose one meal you already make most days.'],['Come back later','Add a quick note about your mood or energy.']]){
      add('text',{title,bottom:0});
      add('media',{style:'open',body,size:'small',mobile:'paired',bottom:24});
    }
    add('cta',{label:'Make my first entry'});
    add('cta',{label:'Learn about Fine Diet',button:'link',top:0});
  }else if(key==='Personal letter'){
    Object.assign(h,{kind:'banner',surface:'#39241F',top:32,bottom:32});
    add('letter',{align:'left',top:32,inset:32,body:'Hi {{first_name}},\n\nI’m Jordan. I’m glad you’re here.\n\nWhen I look back at a day of meals, I like to begin with a simple question. **When did I feel most like myself?**\n\nTry writing down one moment from today. What had you eaten? What else was going on?\n\nThat’s plenty for a first entry.\n\nJordan'});
    add('cta',{label:'Open my journal',bottom:48});
  }else{
    d.canvas='#FDF9EE';
    Object.assign(h,{align:'left',title:'See what your results reveal',top:32});
    add('text',{align:'left',top:8,body:'Your nutrition type is ready to explore. Read your summary and choose one idea to try this week.'});
    add('cta',{align:'left',label:'View my results',top:8,bottom:48});
    add('divider',{top:0,bottom:0});
    add('text',{align:'left',size:'small',title:'Have a question?',body:'You can reach the Fine Diet team from your account.',top:32,bottom:32});
    f.surface='#F0EDE3';
  }
  return d;
}
