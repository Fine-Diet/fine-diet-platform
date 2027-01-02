// Only the isolated campaign QA project runs designer tests during next build.
if (process.env.VERCEL_PROJECT_ID === 'prj_rMGC2Hzptg0LiY6uQkTFFJqrIXBt') {
  if (process.env.VERCEL_ENV !== 'preview' ||
      process.env.NEXT_PUBLIC_SUPABASE_URL !== 'https://kifelefcrypszqmelokc.supabase.co' ||
      process.env.CAMPAIGN_PUBLISH_ENABLED !== 'false' ||
      process.env.CAMPAIGN_PUBLIC_LANDING_ENABLED !== 'false') {
    throw new Error('Expected the isolated campaign preview with publishing disabled');
  }
  require('child_process').execFileSync(process.execPath, [
    'node_modules/jest/bin/jest.js','--runInBand','--runTestsByPath',
    'lib/assets/__tests__/trash.test.ts',
    'lib/campaigns/__tests__/designLibrary.test.ts',
    'lib/campaigns/__tests__/hybrid.test.ts',
    'lib/campaigns/__tests__/hybridStaging.test.ts',
    'lib/campaigns/__tests__/hybridApi.test.ts',
    'lib/campaigns/__tests__/emailDesign.test.ts',
    'components/admin/__tests__/campaignDesignerParity.test.tsx',
    'components/admin/__tests__/campaignDesignerInteraction.test.tsx'
  ],{stdio:'inherit'});
}
