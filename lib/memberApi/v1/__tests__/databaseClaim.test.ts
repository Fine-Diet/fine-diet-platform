import { claimFromDatabase } from '../confirmationStore';
import { rateDecisionFromDatabase } from '../rateLimit';

const TOKEN = '8b1c2d3e-4f50-4617-8123-456789abcdef';

describe('database claim responses', () => {
  it('maps the execute jsonb shape onto claimToken', () => {
    expect(claimFromDatabase({ kind: 'execute', claim_token: TOKEN })).toEqual({
      kind: 'execute',
      claimToken: TOKEN,
    });
  });

  it('maps the recover jsonb shape onto claimToken', () => {
    expect(claimFromDatabase({ kind: 'recover', claim_token: TOKEN })).toEqual({
      kind: 'recover',
      claimToken: TOKEN,
    });
  });

  it('does not treat a camelCase token as the database claim', () => {
    expect(() => claimFromDatabase({ kind: 'execute', claimToken: TOKEN })).toThrow(
      'Confirmation store returned a claim without a token.',
    );
  });

  it('passes the completed receipt through and keeps the other kinds', () => {
    expect(claimFromDatabase({
      kind: 'completed',
      receipt: { status: 'committed', already_committed: true },
    })).toEqual({
      kind: 'completed',
      receipt: { status: 'committed', already_committed: true },
    });
    expect(claimFromDatabase({ kind: 'in_progress' })).toEqual({ kind: 'in_progress' });
    expect(claimFromDatabase({ kind: 'unconfirmed' })).toEqual({ kind: 'unconfirmed' });
    expect(claimFromDatabase({ kind: 'expired' })).toEqual({ kind: 'expired' });
    expect(claimFromDatabase({ kind: 'not_found' })).toEqual({ kind: 'not_found' });
    expect(claimFromDatabase({
      kind: 'conflict',
      message: 'Idempotency key was used for a different request.',
    })).toEqual({
      kind: 'conflict',
      message: 'Idempotency key was used for a different request.',
    });
    expect(claimFromDatabase({
      kind: 'conflict',
      message: 'Preview was already committed.',
    })).toEqual({
      kind: 'conflict',
      message: 'Preview was already committed.',
    });
  });
});

describe('adjacent database rpc shapes', () => {
  it('reads retry_after_seconds from member_api_v1_take_rate', () => {
    expect(rateDecisionFromDatabase({ allowed: false, retry_after_seconds: 17 })).toEqual({
      allowed: false,
      retryAfterSeconds: 17,
    });
    expect(rateDecisionFromDatabase({ allowed: true, retry_after_seconds: 0 })).toEqual({
      allowed: true,
      retryAfterSeconds: 0,
    });
    expect(rateDecisionFromDatabase({ allowed: true, retryAfterSeconds: 9 })).toEqual({
      allowed: true,
      retryAfterSeconds: 1,
    });
  });
});
