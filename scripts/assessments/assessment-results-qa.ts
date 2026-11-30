import { createClient } from '@supabase/supabase-js';
import { assertIsolatedQaIdentity, runIsolatedAssessmentQa } from '../../lib/assessmentResultsQaHarness';
import type { AssessmentResultsRow } from '../../lib/assessmentResultsDispatch';

/**
 * One isolated QA attempt. Production identity is refused before a client or
 * provider call. The dispatch implementation is runIsolatedAssessmentQa.
 */
export async function main(env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const identity = {
    projectId: env.QA_PROJECT_ID?.trim() ?? '',
    databaseOrigin: env.QA_SUPABASE_URL?.trim() ?? '',
    submissionId: env.QA_SUBMISSION_ID?.trim() ?? '',
    recipient: env.QA_RECIPIENT?.trim() ?? '',
  };
  const serviceKey = env.QA_SUPABASE_SERVICE_ROLE_KEY?.trim() ?? '';
  try {
    assertIsolatedQaIdentity(env, identity);
  } catch {
    return 2;
  }
  if (serviceKey.length < 20 || !env.RESEND_API_KEY) return 2;
  const client = createClient(identity.databaseOrigin, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  try {
    const result = await runIsolatedAssessmentQa({
      env,
      identity,
      async verifyTarget() {
        const { data, error } = await client.from('assessment_submissions')
          .select('id, email').eq('id', identity.submissionId).maybeSingle();
        const email = typeof data?.email === 'string' ? data.email.trim().toLowerCase() : '';
        return !error && email === identity.recipient.trim().toLowerCase();
      },
      async readControl() {
        const { data, error } = await client.from('fd_email_dispatch_control')
          .select('mode, assessment_results_after, assessment_results_paused').eq('singleton', true).single();
        if (error || !data) throw new Error('Assessment dispatch control unavailable');
        return data;
      },
      async claimExact(owner, submissionId, recipient) {
        const { data, error } = await client.rpc('claim_exact_server_owned_assessment_result', {
          p_owner: owner, p_submission_id: submissionId, p_recipient: recipient, p_lease_seconds: 30,
        });
        if (error) throw new Error('Assessment claim unavailable');
        return (data ?? []) as AssessmentResultsRow[];
      },
      async suppressionFor(email) {
        const { data, error } = await client.rpc('server_owned_assessment_recipient_suppressed', { p_email: email });
        if (error || typeof data !== 'boolean') throw new Error('Suppression check unavailable');
        return data ? 'suppressed' : 'send';
      },
      async markSending(row, owner) {
        const { data, error } = await client.rpc('start_server_owned_assessment_dispatch', {
          p_outbox_id: row.id, p_owner: owner,
        });
        return !error && data === true;
      },
      async markSent(row, owner, providerMessageId) {
        const { data, error } = await client.rpc('finish_server_owned_assessment_dispatch', {
          p_outbox_id: row.id, p_owner: owner, p_outcome: 'provider_accepted', p_provider_message_id: providerMessageId,
        });
        return !error && data === true;
      },
      async markTerminal(row, owner, errorCode) {
        const outcome = errorCode === 'suppressed_no_send'
          ? 'suppressed'
          : errorCode === 'transport_unknown' ? 'reconcile_required' : 'preflight_rejected';
        const { data, error } = await client.rpc('finish_server_owned_assessment_dispatch', {
          p_outbox_id: row.id, p_owner: owner, p_outcome: outcome, p_error_code: errorCode,
        });
        return !error && data === true;
      },
      request: fetch,
    });
    process.stdout.write(`assessment_qa_outcome=${result.outcome} attempted=${result.attempted}\n`);
    if (result.attempted > 1) return 2;
    if (result.outcome === 'sent' && result.attempted === 1) return 0;
    if (result.outcome === 'suppressed' && result.attempted === 0) return 0;
    return 2;
  } catch {
    return 2;
  }
}

if (process.argv[1]?.endsWith('assessment-results-qa.ts')) {
  main().then((code) => { process.exitCode = code; }).catch(() => { process.exitCode = 2; });
}
