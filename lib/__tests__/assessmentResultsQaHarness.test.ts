import { assertIsolatedQaIdentity, runIsolatedAssessmentQa } from '../assessmentResultsQaHarness';
import { main } from '../../scripts/assessments/assessment-results-qa';
import { ASSESSMENT_RESULTS_TARGET, SERVER_OWNED_ASSESSMENT_WEBHOOK } from '../serverOwnedEmail';

const identity = {
  projectId: 'prj_qa_isolated_example',
  databaseOrigin: 'https://qa-isolated.example.supabase.co',
  submissionId: '33333333-3333-4333-8333-333333333333',
  recipient: 'founder@example.com',
};

const qaEnv: NodeJS.ProcessEnv = {
  VERCEL_ENV: 'preview',
  QA_PROJECT_ID: identity.projectId,
  QA_EXPECTED_PROJECT_ID: identity.projectId,
  QA_SUPABASE_URL: identity.databaseOrigin,
  QA_EXPECTED_SUPABASE_URL: identity.databaseOrigin,
  RESEND_API_KEY: 'test-key',
};

const row = {
  id: '22222222-2222-4222-8222-222222222222',
  submission_id: identity.submissionId,
  target: ASSESSMENT_RESULTS_TARGET,
  webhook_url: SERVER_OWNED_ASSESSMENT_WEBHOOK,
  payload: { email: identity.recipient, subject: 'Your Gut Check results are ready', text: 'Ready. This message does not include your results.' },
};

describe('isolated assessment QA harness', () => {
  it('refuses production identity before claim or provider I/O', async () => {
    const claim = jest.fn();
    const request = jest.fn();
    const verifyTarget = jest.fn(async () => true);
    await expect(runIsolatedAssessmentQa({
      env: { ...qaEnv, VERCEL_ENV: 'production', VERCEL_PROJECT_ID: 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I', NEXT_PUBLIC_SUPABASE_URL: 'https://tssvlflebugqhtogqdfs.supabase.co' },
      identity,
      verifyTarget,
      readControl: async () => ({ mode: 'live', assessment_results_after: '2026-11-28T00:00:00Z' }),
      claimExact: claim, suppressionFor: async () => 'send', markSending: async () => true, markSent: async () => true, markTerminal: async () => true,
      request: request as typeof fetch,
    })).rejects.toThrow('production_identity_refused');
    expect(verifyTarget).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(() => assertIsolatedQaIdentity({
      QA_PROJECT_ID: 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I',
      QA_EXPECTED_PROJECT_ID: 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I',
      QA_SUPABASE_URL: 'https://tssvlflebugqhtogqdfs.supabase.co',
      QA_EXPECTED_SUPABASE_URL: 'https://tssvlflebugqhtogqdfs.supabase.co',
    }, { ...identity, projectId: 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I', databaseOrigin: 'https://tssvlflebugqhtogqdfs.supabase.co' })).toThrow('production_target_refused');
  });

  it('sends at most one provider attempt for the bound submission and recipient', async () => {
    const prior = process.env.RESEND_API_KEY;
    process.env.RESEND_API_KEY = 'test-key';
    const request = jest.fn(async () => new Response(JSON.stringify({ id: 're_qa_1' }), { status: 200 }));
    const result = await runIsolatedAssessmentQa({
      env: qaEnv,
      identity,
      verifyTarget: async () => true,
      readControl: async () => ({ mode: 'live', assessment_results_after: '2026-11-28T00:00:00Z', assessment_results_paused: false }),
      claimExact: async () => [row],
      suppressionFor: async () => 'send',
      markSending: async () => true,
      markSent: async () => true,
      markTerminal: async () => true,
      request: request as typeof fetch,
    });
    expect(result).toEqual({ attempted: 1, outcome: 'sent' });
    expect(request).toHaveBeenCalledTimes(1);
    if (prior === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prior;
  });

  it('does not send a row bound to a different submission', async () => {
    const request = jest.fn();
    const markSending = jest.fn(async () => true);
    const claimExact = jest.fn(async () => [{ ...row, submission_id: '44444444-4444-4444-8444-444444444444' }]);
    const result = await runIsolatedAssessmentQa({
      env: qaEnv,
      identity,
      verifyTarget: async () => false,
      readControl: async () => ({ mode: 'live', assessment_results_after: '2026-11-28T00:00:00Z' }),
      claimExact,
      suppressionFor: async () => 'send',
      markSending,
      markSent: async () => true,
      markTerminal: async () => true,
      request: request as typeof fetch,
    });
    expect(result).toEqual({ attempted: 0, outcome: 'not_bound' });
    expect(claimExact).not.toHaveBeenCalled();
    expect(markSending).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('exits before a hosted client when the QA identity is absent', async () => {
    expect(await main({})).toBe(2);
  });
});
