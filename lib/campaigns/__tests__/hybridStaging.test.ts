import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CAMPAIGN_EMAIL_KEYS } from '../campaignLandingTypes';
import { hybridSchema, isService, serviceAllowed } from '../hybrid';

// Read only, using the two isolated QA sequences and the standalone review fixture.
// Never put draft copy, rendered markup, or database credentials into CI logs.
const check = process.env.VERCEL_ENV==='preview' &&
  process.env.VERCEL_PROJECT_ID==='prj_rMGC2Hzptg0LiY6uQkTFFJqrIXBt' &&
  process.env.NEXT_PUBLIC_SUPABASE_URL==='https://kifelefcrypszqmelokc.supabase.co' ? it : it.skip;
const scopes = ['qa-campaign-alpha','qa-campaign-beta'].flatMap(slug=>
  CAMPAIGN_EMAIL_KEYS.map(k=>'sequence:'+slug+':'+k));
scopes.push('single:bc4d620c-239f-4af5-bee4-3915b14a6ab1');
check.each(scopes)('renders the shared editor for staging draft %s',async scope=>{
  const { designerEnabled, sourceFor, readVersion }=await import('../hybridServer');
  expect(designerEnabled()).toBe(true);
  const source=await sourceFor(scope);
  if(!source)throw new Error('Staging review source missing');
  const saved=await readVersion(scope);
  const initial={name:source.name,...(saved||{design:source.design,revision:0,savedAt:null})};
  expect(hybridSchema.safeParse(initial.design).success).toBe(true);
  if(isService(scope))expect(serviceAllowed(initial.design)).toBe(true);
  const { HybridDesigner }=await import('@/components/admin/HybridDesigner');
  const html=renderToStaticMarkup(createElement(HybridDesigner,{scope,initial}));
  expect(html.includes('Email designer V2')).toBe(true);
  expect(html.includes('V2 email preview')).toBe(true);
  expect(html.includes('Save V2 draft')).toBe(true);
},15000);
