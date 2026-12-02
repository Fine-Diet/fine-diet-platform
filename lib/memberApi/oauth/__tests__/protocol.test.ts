import { execFileSync } from 'child_process';

describe('member oauth protocol', () => {
  it('runs the synthetic authorization-code suite', () => {
    execFileSync(
      'npx',
      ['tsx', '--test', 'test/oauth/authorization.suite.ts'],
      { cwd: process.cwd(), stdio: 'inherit', env: { ...process.env, MEMBER_OAUTH_ENABLED: '' } },
    );
  }, 120_000);
});
