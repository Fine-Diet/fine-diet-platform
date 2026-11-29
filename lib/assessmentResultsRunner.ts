import { randomUUID } from 'node:crypto';
import {
  dispatchAssessmentResultsRow,
  type AssessmentResultsAdapter,
  type AssessmentResultsRow,
} from '@/lib/assessmentResultsDispatch';

const projectId = 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I';
const databaseOrigin = 'https://tssvlflebugqhtogqdfs.supabase.co';

export interface AssessmentDispatchControl {
  mode: string;
  assessment_results_after: string | null;
  assessment_results_paused?: boolean;
}

export interface AssessmentDispatchSummary {
  inactive: boolean;
  wrongEnv: boolean;
  processed: number;
  sent: number;
  failed: number;
  errors: string[];
}

export interface AssessmentDispatchDeps {
  production: boolean;
  readControl: () => Promise<AssessmentDispatchControl | null>;
  claim: (owner: string, limit: number) => Promise<AssessmentResultsRow[]>;
  suppressionFor: (email: string) => Promise<'send' | 'suppressed'>;
  markSending: (row: AssessmentResultsRow, owner: string) => Promise<boolean>;
  markSent: (row: AssessmentResultsRow, owner: string, providerMessageId: string) => Promise<boolean>;
  markTerminal: (row: AssessmentResultsRow, owner: string, errorCode: string) => Promise<boolean>;
  request: typeof fetch;
}

function empty(partial: Partial<AssessmentDispatchSummary> = {}): AssessmentDispatchSummary {
  return { inactive: false, wrongEnv: false, processed: 0, sent: 0, failed: 0, errors: [], ...partial };
}

export function assessmentDispatchIsProduction(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VERCEL_ENV === 'production'
    && env.VERCEL_PROJECT_ID === projectId
    && env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, '') === databaseOrigin;
}

function terminalOutcome(errorCode: string): 'preflight_rejected' | 'reconcile_required' {
  return errorCode === 'transport_unknown' ? 'reconcile_required' : 'preflight_rejected';
}

export async function dispatchReadyAssessmentResults(
  deps: AssessmentDispatchDeps = defaultDeps(),
): Promise<AssessmentDispatchSummary> {
  if (!deps.production) return empty({ wrongEnv: true });
  const control = await deps.readControl();
  if (!control || control.mode !== 'live' || !control.assessment_results_after || control.assessment_results_paused === true) {
    return empty({ inactive: true });
  }

  const owner = randomUUID();
  const rows = await deps.claim(owner, 1);
  const summary = empty();
  for (const row of rows) {
    summary.processed += 1;
    const adapter: AssessmentResultsAdapter = {
      claim: async () => rows,
      suppressionFor: deps.suppressionFor,
      markSending: (claimed) => deps.markSending(claimed, owner),
      markSent: (claimed, providerMessageId) => deps.markSent(claimed, owner, providerMessageId || ''),
      markFailed: (claimed, errorCode) => deps.markTerminal(claimed, owner, errorCode),
      markSuppressed: (claimed) => deps.markTerminal(claimed, owner, 'suppressed_no_send'),
    };
    const outcome = await dispatchAssessmentResultsRow(row, adapter, deps.request);
    if (outcome === 'sent') summary.sent += 1;
    else if (outcome !== 'suppressed') {
      summary.failed += 1;
      summary.errors.push(outcome);
    }
  }
  return summary;
}

function defaultDeps(): AssessmentDispatchDeps {
  const { supabaseAdmin } = require('@/lib/supabaseServerClient') as typeof import('@/lib/supabaseServerClient');
  return {
    production: assessmentDispatchIsProduction(),
    async readControl() {
      const { data, error } = await supabaseAdmin.from('fd_email_dispatch_control')
        .select('mode, assessment_results_after, assessment_results_paused').eq('singleton', true).single();
      if (error || !data) throw new Error('Assessment dispatch control unavailable');
      return data;
    },
    async claim(owner, limit) {
      const { data, error } = await supabaseAdmin.rpc('claim_server_owned_assessment_results', {
        p_owner: owner, p_limit: limit, p_lease_seconds: 30,
      });
      if (error) throw new Error('Assessment claim unavailable');
      return (data ?? []) as AssessmentResultsRow[];
    },
    async suppressionFor(email) {
      const { data, error } = await supabaseAdmin.rpc('server_owned_assessment_recipient_suppressed', { p_email: email });
      if (error || typeof data !== 'boolean') throw new Error('Suppression check unavailable');
      return data ? 'suppressed' : 'send';
    },
    async markSending(row, owner) {
      const { data, error } = await supabaseAdmin.rpc('start_server_owned_assessment_dispatch', {
        p_outbox_id: row.id, p_owner: owner,
      });
      return !error && data === true;
    },
    async markSent(row, owner, providerMessageId) {
      const { data, error } = await supabaseAdmin.rpc('finish_server_owned_assessment_dispatch', {
        p_outbox_id: row.id, p_owner: owner, p_outcome: 'provider_accepted', p_provider_message_id: providerMessageId,
      });
      return !error && data === true;
    },
    async markTerminal(row, owner, errorCode) {
      const outcome = errorCode === 'suppressed_no_send' ? 'suppressed' : terminalOutcome(errorCode);
      const { data, error } = await supabaseAdmin.rpc('finish_server_owned_assessment_dispatch', {
        p_outbox_id: row.id, p_owner: owner, p_outcome: outcome, p_error_code: errorCode,
      });
      return !error && data === true;
    },
    request: fetch,
  };
}
