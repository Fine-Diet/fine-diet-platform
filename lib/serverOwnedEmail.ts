/** Server-owned transactional email markers. These URLs are never requested. */

export const SERVER_OWNED_CONFIRMATION_WEBHOOK = 'https://outbound.invalid/email-consent-confirmed';
export const SERVER_OWNED_ASSESSMENT_WEBHOOK = 'https://outbound.invalid/assessment-results-ready';
export const ASSESSMENT_RESULTS_TARGET = 'resend_assessment_results';

export interface ServerOwnedMessage {
  subject: string;
  text: string;
  webhookUrl: string;
  payload: Record<string, unknown>;
}

export function buildConsentConfirmedNotification(args: {
  personId: string;
  email: string;
  unsubscribeUrl: string;
}): ServerOwnedMessage {
  const subject = 'Your Fine Diet email preferences are confirmed';
  const text = [
    'Your Fine Diet email preferences are confirmed.',
    'Marketing lessons stay off until they are separately enabled.',
    `Unsubscribe: ${args.unsubscribeUrl}`,
    'If you did not request this, use the unsubscribe link.',
  ].join('\n\n');
  return {
    subject,
    text,
    webhookUrl: SERVER_OWNED_CONFIRMATION_WEBHOOK,
    payload: {
      channel: 'resend',
      kind: 'email_consent_confirmed',
      confirmed: true,
      subject,
      text,
      person: { id: args.personId, email: args.email, unsubscribeUrl: args.unsubscribeUrl },
    },
  };
}

export function buildAssessmentResultsNotification(args: {
  submissionId: string;
  email: string;
}): ServerOwnedMessage & { target: string } {
  const subject = 'Your Gut Check results are ready';
  const text = [
    'Your requested Gut Check results are ready.',
    'Return to the Gut Check page in the browser where you requested this email to view them.',
    'This message does not include your results.',
  ].join('\n\n');
  return {
    target: ASSESSMENT_RESULTS_TARGET,
    subject,
    text,
    webhookUrl: SERVER_OWNED_ASSESSMENT_WEBHOOK,
    payload: {
      channel: 'resend',
      kind: 'assessment_results_ready',
      submissionId: args.submissionId,
      email: args.email,
      subject,
      text,
    },
  };
}
