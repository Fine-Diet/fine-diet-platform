import { randomUUID } from 'node:crypto';
import {
  dispatchAssessmentResultsRow,
  type AssessmentResultsAdapter,
  type AssessmentResultsRow,
} from '@/lib/assessmentResultsDispatch';
import { assessmentDispatchIsProduction } from '@/lib/assessmentResultsRunner';

const productionProjectId = 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I';
const productionDatabaseOrigin = 'https://tssvlflebugqhtogqdfs.supabase.co';

export interface AssessmentQaIdentity {
  projectId: string;
  databaseOrigin: string;
  submissionId: string;
  recipient: string;
}

export interface AssessmentQaDeps {
  env: NodeJS.ProcessEnv;
  identity: AssessmentQaIdentity;
  verifyTarget: () => Promise<boolean>;
  readControl: () => Promise<{ mode: string; assessment_results_after: string | null; assessment_results_paused?: boolean } | null>;
  claimExact: (owner: string, submissionId: string, recipient: string) => Promise<AssessmentResultsRow[]>;
  suppressionFor: (email: string) => Promise<'send' | 'suppressed'>;
  markSending: (row: AssessmentResultsRow, owner: string) => Promise<boolean>;
  markSent: (row: AssessmentResultsRow, owner: string, providerMessageId: string) => Promise<boolean>;
  markTerminal: (row: AssessmentResultsRow, owner: string, errorCode: string) => Promise<boolean>;
  request: typeof fetch;
}

export interface AssessmentQaResult {
  attempted: number;
  outcome: string;
}

function originOf(value: string | undefined): string {
  return (value ?? '').trim().replace(/\/$/, '');
}

export function assertIsolatedQaIdentity(env: NodeJS.ProcessEnv, identity: AssessmentQaIdentity): void {
  const projectId = env.QA_PROJECT_ID?.trim();
  const expectedProjectId = env.QA_EXPECTED_PROJECT_ID?.trim();
  const databaseOrigin = originOf(env.QA_SUPABASE_URL);
  const expectedOrigin = originOf(env.QA_EXPECTED_SUPABASE_URL);
  const submissionId = identity.submissionId.trim().toLowerCase();
  const recipient = identity.recipient.trim().toLowerCase();
  if (env.VERCEL_ENV === 'production' || assessmentDispatchIsProduction(env)) {
    throw new Error('production_identity_refused');
  }
  if (!projectId || !expectedProjectId || projectId !== expectedProjectId || projectId !== identity.projectId) {
    throw new Error('qa_project_not_identified');
  }
  if (!databaseOrigin || !expectedOrigin || databaseOrigin !== expectedOrigin || databaseOrigin !== originOf(identity.databaseOrigin)) {
    throw new Error('qa_database_not_identified');
  }
  if (projectId === productionProjectId || databaseOrigin === productionDatabaseOrigin) {
    throw new Error('production_target_refused');
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(submissionId)) {
    throw new Error('qa_submission_not_identified');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient) || recipient.length > 320) {
    throw new Error('qa_recipient_not_identified');
  }
}

export function createSingleAttemptFetch(request: typeof fetch): { fetch: typeof fetch; attempts: () => number } {
  let attempted = 0;
  return {
    attempts: () => attempted,
    fetch: (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      attempted += 1;
      if (attempted > 1) throw new Error('qa_provider_attempt_exceeded');
      return request(input, init);
    }) as typeof fetch,
  };
}

export async function runIsolatedAssessmentQa(deps: AssessmentQaDeps): Promise<AssessmentQaResult> {
  assertIsolatedQaIdentity(deps.env, deps.identity);
  const recipient = deps.identity.recipient.trim().toLowerCase();
  if (!await deps.verifyTarget()) return { attempted: 0, outcome: 'not_bound' };
  const control = await deps.readControl();
  if (!control || control.mode !== 'live' || !control.assessment_results_after || control.assessment_results_paused === true) {
    return { attempted: 0, outcome: 'inactive' };
  }
  const owner = randomUUID();
  const rows = await deps.claimExact(owner, deps.identity.submissionId, recipient);
  const row = rows[0];
  const payloadEmail = typeof row?.payload?.email === 'string' ? row.payload.email.trim().toLowerCase() : '';
  if (!row || rows.length !== 1 || row.submission_id !== deps.identity.submissionId || payloadEmail !== recipient) {
    return { attempted: 0, outcome: 'not_bound' };
  }
  const single = createSingleAttemptFetch(deps.request);
  const adapter: AssessmentResultsAdapter = {
    claim: async () => [row],
    suppressionFor: deps.suppressionFor,
    markSending: (claimed) => deps.markSending(claimed, owner),
    markSent: (claimed, providerMessageId) => deps.markSent(claimed, owner, providerMessageId || ''),
    markFailed: (claimed, errorCode) => deps.markTerminal(claimed, owner, errorCode),
    markSuppressed: (claimed) => deps.markTerminal(claimed, owner, 'suppressed_no_send'),
  };
  const outcome = await dispatchAssessmentResultsRow(row, adapter, single.fetch);
  return { attempted: single.attempts(), outcome };
}
