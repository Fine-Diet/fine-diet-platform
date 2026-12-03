import { execFileSync } from 'child_process';

describe('member oauth protocol', () => {
  it('runs the synthetic authorization-code suite', () => {
    execFileSync(
      'npx',
      ['tsx', '--test', 'test/oauth/authorization.suite.ts'],
      { cwd: process.cwd(), stdio: 'inherit', env: { ...process.env, MEMBER_OAUTH_ENABLED: '' } },
    );
  }, 120_000);

  it('runs the consent page and route', () => {
    execFileSync(
      'npx',
      ['tsx', '--test', 'test/oauth/consentRoute.suite.ts'],
      {
        cwd: process.cwd(),
        stdio: 'inherit',
        env: {
          ...process.env,
          NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:3999',
          NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon-key',
          SUPABASE_SERVICE_ROLE_KEY: 'test-service-role',
          MEMBER_OAUTH_ENABLED: 'true',
          MEMBER_CANARY_AUTH_USER_ID: 'auth-user-synthetic-1',
        },
      },
    );
  }, 120_000);
});
