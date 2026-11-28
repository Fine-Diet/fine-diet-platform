import { supabaseAdmin } from './supabaseServerClient';

export type EmailSuppressionReason = 'bounced' | 'complained' | 'suppressed';

/** Persist a hard email suppression after an authenticated provider event. */
export async function suppressPersonEmail(
  personId: string,
  reason: EmailSuppressionReason,
  occurredAt = new Date().toISOString(),
): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('apply_email_suppression', {
    p_person_id: personId,
    p_reason: reason,
    p_occurred_at: occurredAt,
  });
  if (error) throw new Error(`Could not persist email suppression: ${error.message}`);
  if (data !== true) throw new Error('Could not persist email suppression: person was not found');
}

export function isSuppressingResendEvent(eventType: string): boolean {
  return eventType === 'bounced' || eventType === 'complained' || eventType === 'suppressed';
}
