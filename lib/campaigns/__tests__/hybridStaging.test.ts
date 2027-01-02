import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CAMPAIGN_EMAIL_KEYS } from '../campaignLandingTypes';
import { campaignSequenceHref, singleCampaignHref } from '../designerEntry';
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
  const { designerEnabled, readInitialDesigner }=await import('../hybridServer');
  expect(designerEnabled()).toBe(true);
  const initial=await readInitialDesigner(scope);
  if(!initial)throw new Error('Staging review source missing');
  expect(hybridSchema.safeParse(initial.design).success).toBe(true);
  if(isService(scope))expect(serviceAllowed(initial.design)).toBe(true);
  const { HybridDesigner }=await import('@/components/admin/HybridDesigner');
  const html=renderToStaticMarkup(createElement(HybridDesigner,{scope,initial}));
  expect(html.includes('Email designer V2')).toBe(true);
  expect(html.includes('V2 email preview')).toBe(true);
  expect(html.includes('Save V2 draft')).toBe(true);
  const { CampaignDesignWorkspace }=await import('@/components/admin/CampaignDesignWorkspace');
  const [kind,id,key]=scope.split(':');
  const legacyHref=kind==='single'?singleCampaignHref(id,true):campaignSequenceHref(id,key,true);
  const campaign=renderToStaticMarkup(createElement(CampaignDesignWorkspace,{
    scope,initial,backHref:'/admin/campaigns',backLabel:'Campaigns',legacyHref
  }));
  expect(campaign.includes('Campaign settings &amp; original draft')).toBe(true);
  expect(campaign.includes('V2 email preview')).toBe(true);
  expect(campaign.includes('Save V2 draft')).toBe(true);
  expect(campaign.includes('value="image-row"')).toBe(!isService(scope));
  expect(campaign.includes('Custom live legal text')).toBe(!isService(scope));
},15000);
