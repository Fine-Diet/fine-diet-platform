import {
  ASSESSMENT_RESULTS_TARGET,
  SERVER_OWNED_ASSESSMENT_WEBHOOK,
} from '@/lib/serverOwnedEmail';
import { getEmailSender } from '@/lib/emailSenderConfig';

export interface AssessmentResultsRow {
  id: string;
  submission_id?: string;
  target: string;
  webhook_url: string;
  payload: Record<string, unknown> | null;
  attempts?: number;
}

export type AssessmentSendDecision = 'send' | 'suppressed';

export interface AssessmentResultsAdapter {
  claim(limit: number): Promise<AssessmentResultsRow[]>;
  markSending(row: AssessmentResultsRow): Promise<boolean>;
  markSent(row: AssessmentResultsRow, providerMessageId: string | null): Promise<boolean>;
  markFailed(row: AssessmentResultsRow, errorCode: string): Promise<boolean>;
  markSuppressed(row: AssessmentResultsRow): Promise<boolean>;
  suppressionFor(email: string): Promise<AssessmentSendDecision>;
}

export type AssessmentResultsOutcome = 'sent' | 'suppressed' | 'rejected' | 'reconcile_required' | 'not_claimed';

function messageFields(row: AssessmentResultsRow): { email: string; subject: string; text: string } | null {
  const email = row.payload?.email;
  const subject = row.payload?.subject;
  const text = row.payload?.text;
  const owned = row.target === ASSESSMENT_RESULTS_TARGET && row.webhook_url === SERVER_OWNED_ASSESSMENT_WEBHOOK;
  if (!owned || typeof email !== 'string' || typeof subject !== 'string' || typeof text !== 'string') return null;
  return { email, subject, text };
}

export async function dispatchAssessmentResultsRow(
  row: AssessmentResultsRow,
  adapter: AssessmentResultsAdapter,
  request: typeof fetch = fetch,
): Promise<AssessmentResultsOutcome> {
  const message = messageFields(row);
  if (!message) {
    await adapter.markFailed(row, 'dispatch_denied');
    return 'rejected';
  }
  if (!process.env.RESEND_API_KEY) {
    await adapter.markFailed(row, 'provider_not_configured');
    return 'rejected';
  }

  let decision: AssessmentSendDecision;
  try {
    decision = await adapter.suppressionFor(message.email);
  } catch {
    await adapter.markFailed(row, 'suppression_check_failed');
    return 'rejected';
  }
  if (decision === 'suppressed') {
    const persisted = await adapter.markSuppressed(row);
    return persisted ? 'suppressed' : 'reconcile_required';
  }
  // Durable outbound start rechecks live mode, the activation boundary,
  // submission binding, and suppression. A false result means no provider call.
  if (!await adapter.markSending(row)) return 'not_claimed';

  const sender = getEmailSender('transactional');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await request('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `assessment-results/${row.id}`,
      },
      body: JSON.stringify({
        from: sender.from,
        reply_to: sender.replyTo,
        to: message.email,
        subject: message.subject,
        text: message.text,
        tags: [{ name: 'email_kind', value: 'assessment_results_ready' }],
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Resend returned ${response.status}`);
    const body = await response.json() as { id?: unknown };
    if (typeof body.id !== 'string' || body.id.length < 1 || body.id.length > 255) {
      await adapter.markFailed(row, 'transport_unknown');
      return 'reconcile_required';
    }
    const persisted = await adapter.markSent(row, body.id);
    return persisted ? 'sent' : 'reconcile_required';
  } catch {
    await adapter.markFailed(row, 'transport_unknown');
    return 'reconcile_required';
  } finally {
    clearTimeout(timeout);
  }
}
