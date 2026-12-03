import { canaryAccountAllowed, canaryConfirmAccess } from '../canaryAccount';

describe('production canary account', () => {
  const designated = '11111111-1111-4111-8111-111111111111';

  it('allows only the designated account and fails closed otherwise', () => {
    expect(canaryAccountAllowed(designated, { MEMBER_CANARY_AUTH_USER_ID: designated })).toBe(true);
    expect(canaryAccountAllowed('22222222-2222-4222-8222-222222222222', { MEMBER_CANARY_AUTH_USER_ID: designated })).toBe(false);
    expect(canaryAccountAllowed(designated, {})).toBe(false);
    expect(canaryAccountAllowed(designated, { MEMBER_CANARY_AUTH_USER_ID: '  ' })).toBe(false);
    expect(canaryAccountAllowed(undefined, { MEMBER_CANARY_AUTH_USER_ID: designated })).toBe(false);
    expect(canaryAccountAllowed(designated, { MEMBER_CANARY_AUTH_USER_ID: `${designated} extra` })).toBe(false);
  });

  it('opens journal confirmation for the canary without enabling writes for anyone else', () => {
    const env = { MEMBER_CANARY_AUTH_USER_ID: designated, MEMBER_OAUTH_ENABLED: 'true' };
    expect(canaryConfirmAccess(null, env)).toBe('login');
    expect(canaryConfirmAccess(designated, env)).toBe('open');
    expect(canaryConfirmAccess('22222222-2222-4222-8222-222222222222', env)).toBe('closed');
    expect(canaryConfirmAccess(null, {})).toBe('closed');
    expect(canaryConfirmAccess('anyone', { MEMBER_API_V1_WRITES_ENABLED: 'true' })).toBe('open');
  });
});
