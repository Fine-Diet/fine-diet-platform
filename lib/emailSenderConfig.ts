export type EmailPurpose = 'marketing' | 'transactional';

const DEFAULT_FROM = 'Fine Diet <hi@myfinediet.com>';
const DEFAULT_REPLY_TO = 'hi@myfinediet.com';

/** Source-level separation point; unset values preserve the current sender. */
export function getEmailSender(purpose: EmailPurpose): { from: string; replyTo: string } {
  const prefix = purpose === 'marketing' ? 'RESEND_MARKETING' : 'RESEND_TRANSACTIONAL';
  return {
    from: process.env[`${prefix}_FROM`] || DEFAULT_FROM,
    replyTo: process.env[`${prefix}_REPLY_TO`] || DEFAULT_REPLY_TO,
  };
}
