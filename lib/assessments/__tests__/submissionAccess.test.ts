import {
  assessmentSessionMatches,
  assessmentSubmissionViewer,
  projectAssessmentSubmission,
} from '../submissionAccess';

const row = {
  id: '11111111-1111-4111-8111-111111111111',
  session_id: 'fd-same-browser',
  user_id: 'owner-1',
  email: 'guest@example.com',
  metadata: {
    resultsPackRef: { id: 'pack-1' },
    claimToken: 'secret-token',
    claimedBy: 'owner-1',
  },
};

describe('assessment submission access', () => {
  it('allows the owning account without the session', () => {
    expect(assessmentSubmissionViewer(row, 'owner-1', undefined)).toBe('owner');
  });

  it('allows the same browser session', () => {
    expect(assessmentSubmissionViewer({ ...row, user_id: null }, null, 'fd-same-browser')).toBe('guest');
  });

  it('denies a different account and a different session', () => {
    expect(assessmentSubmissionViewer(row, 'other-account', 'fd-other-browser')).toBeNull();
    expect(assessmentSubmissionViewer(row, null, 'fd-other-browser')).toBeNull();
    expect(assessmentSubmissionViewer(row, 'owner-1', 'fd-other-browser')).toBe('owner');
  });

  it('rejects a session proof of a different length', () => {
    expect(assessmentSessionMatches('fd-same-browser-extra', 'fd-same-browser')).toBe(false);
  });

  it('hides the session id and claim token from a guest', () => {
    const projected = projectAssessmentSubmission(row, 'guest');
    expect(projected.session_id).toBeUndefined();
    expect(projected.user_id).toBeNull();
    expect(projected.metadata).toEqual({ resultsPackRef: { id: 'pack-1' } });
    expect(JSON.stringify(projected)).not.toContain('secret-token');
    expect(JSON.stringify(projected)).not.toContain('fd-same-browser');
  });

  it('returns the session id to the owner and still strips the claim token', () => {
    const projected = projectAssessmentSubmission(row, 'owner');
    expect(projected.session_id).toBe('fd-same-browser');
    expect(projected.user_id).toBe('owner-1');
    expect(projected.metadata.claimToken).toBeUndefined();
  });
});
