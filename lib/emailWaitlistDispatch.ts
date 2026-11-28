import { emitN8nWebhook } from './peopleService';
import { supabaseAdmin } from './supabaseServerClient';
import { isPersonEligibleForMarketing } from './marketingEligibility';

type WaitlistWebhookPayload = {
  personId: string;
  person: Record<string, unknown>;
  subscription: Record<string, unknown>;
  event: Record<string, unknown>;
  context: Record<string, unknown>;
};

/**
 * A waitlist webhook may contain an email address only when that person has
 * confirmed the specific program-offers topic and is still eligible. Pending
 * DOI, waitlist membership, and consent for unrelated topics fail closed.
 */
export async function dispatchWaitlistN8nIfConsented(
  payload: WaitlistWebhookPayload,
): Promise<{ dispatched: boolean; reason?: 'not_eligible' | 'state_unavailable' | 'hosted_consent_gate_unverified' }> {
  // No hosted n8n workflow export has been reviewed. Keep email-bearing
  // waitlist dispatch disabled until an operator verifies its final-send
  // suppression check and explicitly records that launch gate in configuration.
  if (process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED !== 'true') {
    return { dispatched: false, reason: 'hosted_consent_gate_unverified' };
  }

  if (!await isPersonEligibleForMarketing(payload.personId, 'programOffers')) {
    return { dispatched: false, reason: 'not_eligible' };
  }

  const { data: preferences, error } = await supabaseAdmin
    .from('email_preferences')
    .select('double_opt_in_confirmed_at, program_offers, unsubscribe_all_at')
    .eq('person_id', payload.personId)
    .maybeSingle();
  if (error || !preferences || preferences.program_offers !== true || !preferences.double_opt_in_confirmed_at || preferences.unsubscribe_all_at) {
    return { dispatched: false, reason: 'state_unavailable' };
  }

  const dispatched = await emitN8nWebhook({
    kind: 'waitlist_join',
    ...payload,
    marketingConsent: {
      topic: 'programOffers',
      confirmed: true,
      confirmedAt: preferences.double_opt_in_confirmed_at,
    },
  }, {
    // The shared emitter resolves feature flags and endpoint configuration
    // first, then performs this fresh server-side check immediately before I/O.
    // The hosted workflow must still re-check before any actual marketing send.
    beforeSend: () => isPersonEligibleForMarketing(payload.personId, 'programOffers'),
  });
  return dispatched ? { dispatched: true } : { dispatched: false, reason: 'state_unavailable' };
}
