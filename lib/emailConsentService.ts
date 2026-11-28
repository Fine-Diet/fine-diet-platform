import { supabaseAdmin } from './supabaseServerClient';
import { queueCommunicationMessage } from './communications/communicationService';
import { createEmailConsentToken, hashEmailConsentToken, renderEmailConsentMessage, type EmailTopicPreferences } from './emailConsent';
import { resolveEmailPublicOrigin } from './emailPublicOrigin';

export async function beginEmailConsent(args: {
  personId: string;
  email: string;
  source: string;
  eventType: 'newsletter_signup' | 'fine_print_signup';
  preferences: EmailTopicPreferences;
}): Promise<{ queued: boolean }> {
  const siteUrl = resolveEmailPublicOrigin();
  const token = createEmailConsentToken({
    personId: args.personId,
    email: args.email,
    source: args.source,
    eventType: args.eventType,
    preferences: args.preferences,
  });
  const tokenHash = hashEmailConsentToken(token);
  const pending = {
    tokenHash,
    source: args.source,
    eventType: args.eventType,
    preferences: args.preferences,
    consentVersion: 'email-marketing-v1',
    createdAt: new Date().toISOString(),
  };
  const { data: pendingSaved, error: updateError } = await supabaseAdmin.rpc('begin_email_consent', {
    p_person_id: args.personId,
    p_email: args.email,
    p_token_hash: tokenHash,
    p_pending: pending,
  });
  if (updateError) throw new Error(`Unable to save pending consent: ${updateError.message}`);
  if (pendingSaved !== true) return { queued: false };

  const message = renderEmailConsentMessage(siteUrl, token);
  await queueCommunicationMessage({
    personId: args.personId,
    campaignKey: 'newsletter_double_opt_in',
    channel: 'email',
    provider: 'resend',
    toAddress: args.email,
    subject: 'Confirm your Fine Diet email preferences',
    body: message.text,
    metadata: { consentTokenHash: tokenHash, source: args.source, consentVersion: 'email-marketing-v1' },
  });

  const { error: eventError } = await supabaseAdmin.from('people_events').insert({
    person_id: args.personId,
    event_type: 'email_consent_pending',
    source: args.source,
    channel: 'web',
    metadata: {
      requestedTopics: args.preferences,
      consentVersion: 'email-marketing-v1',
      confirmationQueued: true,
    },
    created_at: new Date().toISOString(),
  });
  if (eventError) throw new Error(`Unable to record pending consent: ${eventError.message}`);
  return { queued: true };
}
