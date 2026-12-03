import { canaryAccountAllowed } from '../canaryAccount';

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
});
