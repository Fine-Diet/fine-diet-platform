/**
 * Communication Service
 *
 * People-native outbox and event layer for campaign moments. SMS currently
 * supports mock/log-only delivery by default and Twilio when explicitly enabled.
 */

import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { sendSms, getActiveSmsProvider } from './smsProvider';
import { getEmailConsentRetry, getProviderRetrySafeBefore, isEmailConsentExpired, RESEND_IDEMPOTENCY_SAFE_WINDOW_MS } from './emailConsentRetry';
import { getEmailSender } from '@/lib/emailSenderConfig';
import { deriveDirectConsentDelivery } from '@/lib/emailConsent';
import { SERVER_OWNED_CONFIRMATION_WEBHOOK } from '@/lib/serverOwnedEmail';
export { getEmailConsentRetry } from './emailConsentRetry';

export type CommunicationChannel = 'email' | 'sms';
export type CommunicationStatus =
  | 'pending'
  | 'scheduled'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'skipped'
  | 'cancelled';

export interface QueueCommunicationArgs {
  personId: string;
  campaignKey?: string | null;
  channel: CommunicationChannel;
  provider?: string | null;
  toAddress: string;
  subject?: string | null;
  body: string;
  scheduledFor?: string | null;
  metadata?: Record<string, unknown>;
}

export interface RecordSmsConsentArgs {
  personId: string;
  phone: string;
  consentStatus: 'opted_in' | 'opted_out';
  source?: string | null;
  consentText?: string | null;
  consentVersion?: string | null;
  provider?: string | null;
  metadata?: Record<string, unknown>;
}

export interface QueueWaitlistSmsConfirmationArgs {
  personId: string;
  firstName?: string | null;
  phone?: string | null;
  smsOptIn: boolean;
  campaignKey?: string | null;
  programSlug?: string | null;
  offerKey?: string | null;
  startPageSlug?: string | null;
  captureMode?: string | null;
  preferredChannel?: string | null;
  source?: string | null;
}

interface OutboxMessage {
  id: string;
  person_id: string;
  campaign_key: string | null;
  channel: CommunicationChannel;
  provider: string;
  to_address: string;
  subject: string | null;
  body: string;
  status: CommunicationStatus;
  scheduled_for: string | null;
  attempts: number;
  metadata: Record<string, unknown>;
}

function isScheduledForFuture(scheduledFor?: string | null): boolean {
  if (!scheduledFor) return false;
  return new Date(scheduledFor).getTime() > Date.now();
}

export async function queueCommunicationMessage(
  args: QueueCommunicationArgs,
): Promise<string> {
  const now = new Date().toISOString();
  const status: CommunicationStatus = isScheduledForFuture(args.scheduledFor)
    ? 'scheduled'
    : 'pending';

  const { data, error } = await supabaseAdmin
    .from('communication_outbox')
    .insert({
      person_id: args.personId,
      campaign_key: args.campaignKey || null,
      channel: args.channel,
      provider: args.provider || (args.channel === 'sms' ? getActiveSmsProvider() : 'resend'),
      to_address: args.toAddress,
      subject: args.subject || null,
      body: args.body,
      status,
      scheduled_for: args.scheduledFor || null,
      metadata: args.metadata || {},
      created_at: now,
      updated_at: now,
    })
    .select('id')
    .single();

  if (error) {
    throw new Error(`Failed to queue communication message: ${error.message}`);
  }

  await recordCommunicationEvent({
    outboxId: data.id,
    personId: args.personId,
    campaignKey: args.campaignKey || null,
    channel: args.channel,
    provider: args.provider || (args.channel === 'sms' ? getActiveSmsProvider() : 'resend'),
    eventType: status === 'scheduled' ? 'scheduled' : 'queued',
    metadata: args.metadata || {},
  });

  return data.id as string;
}

export async function recordCommunicationEvent(args: {
  outboxId?: string | null;
  personId?: string | null;
  campaignKey?: string | null;
  channel?: CommunicationChannel | null;
  provider?: string | null;
  eventType: string;
  providerEventId?: string | null;
  providerMessageId?: string | null;
  metadata?: Record<string, unknown>;
  occurredAt?: string | null;
}): Promise<void> {
  const { error } = await supabaseAdmin.from('communication_events').insert({
    outbox_id: args.outboxId || null,
    person_id: args.personId || null,
    campaign_key: args.campaignKey || null,
    channel: args.channel || null,
    provider: args.provider || null,
    event_type: args.eventType,
    provider_event_id: args.providerEventId || null,
    provider_message_id: args.providerMessageId || null,
    metadata: args.metadata || {},
    occurred_at: args.occurredAt || new Date().toISOString(),
  });

  if (error) {
    // Unique provider event replays should not break webhook processing.
    if (error.code === '23505') return;
    throw new Error(`Failed to record communication event: ${error.message}`);
  }
}

export async function recordSmsConsentChange(
  args: RecordSmsConsentArgs,
): Promise<void> {
  const now = new Date().toISOString();
  const optedIn = args.consentStatus === 'opted_in';

  const { error: personError } = await supabaseAdmin
    .from('people')
    .update({
      phone: args.phone,
      sms_marketing_opt_in: optedIn,
      sms_opt_in_at: optedIn ? now : undefined,
      sms_opt_out_at: optedIn ? null : now,
      sms_consent_source: args.source || null,
      sms_consent_text: args.consentText || null,
      sms_consent_version: args.consentVersion || null,
      updated_at: now,
    })
    .eq('id', args.personId);

  if (personError) {
    throw new Error(`Failed to update SMS consent on person: ${personError.message}`);
  }

  const { error: consentError } = await supabaseAdmin
    .from('sms_consent_events')
    .insert({
      person_id: args.personId,
      phone: args.phone,
      consent_status: args.consentStatus,
      source: args.source || null,
      consent_text: args.consentText || null,
      consent_version: args.consentVersion || null,
      provider: args.provider || null,
      metadata: args.metadata || {},
      created_at: now,
    });

  if (consentError) {
    throw new Error(`Failed to record SMS consent event: ${consentError.message}`);
  }
}

export async function queueWaitlistSmsConfirmation(
  args: QueueWaitlistSmsConfirmationArgs,
): Promise<string | null> {
  if (!args.smsOptIn || !args.phone) {
    return null;
  }

  const firstName = args.firstName?.trim() || 'there';
  const programLabel = args.programSlug ? ` for ${args.programSlug}` : '';
  const body = `Hi ${firstName}, you are on the Fine Diet waitlist${programLabel}. We will text you when priority access opens. Reply STOP to opt out.`;

  return queueCommunicationMessage({
    personId: args.personId,
    campaignKey: args.campaignKey || 'waitlist_confirmation_sms',
    channel: 'sms',
    toAddress: args.phone,
    body,
    metadata: {
      programSlug: args.programSlug || null,
      offerKey: args.offerKey || null,
      startPageSlug: args.startPageSlug || null,
      captureMode: args.captureMode || null,
      preferredChannel: args.preferredChannel || null,
      source: args.source || null,
      kind: 'waitlist_confirmation',
    },
  });
}

async function getPersonSmsEligibility(personId: string): Promise<{
  eligible: boolean;
  reason?: string;
}> {
  const { data, error } = await supabaseAdmin
    .from('people')
    .select('sms_marketing_opt_in, sms_opt_out_at, phone')
    .eq('id', personId)
    .maybeSingle();

  if (error) {
    return { eligible: false, reason: error.message };
  }
  if (!data) {
    return { eligible: false, reason: 'person_not_found' };
  }
  if (!data.sms_marketing_opt_in) {
    return { eligible: false, reason: 'sms_not_opted_in' };
  }
  if (data.sms_opt_out_at) {
    return { eligible: false, reason: 'sms_opted_out' };
  }
  if (!data.phone) {
    return { eligible: false, reason: 'missing_phone' };
  }
  return { eligible: true };
}

export async function processPendingSmsMessages(limit = 10): Promise<{
  processed: number;
  sent: number;
  skipped: number;
  failed: number;
  errors: string[];
}> {
  const now = new Date().toISOString();
  const { data: messages, error } = await supabaseAdmin
    .from('communication_outbox')
    .select('*')
    .eq('channel', 'sms')
    .in('status', ['pending', 'scheduled'])
    .or(`scheduled_for.is.null,scheduled_for.lte.${now}`)
    .order('created_at', { ascending: true })
    .limit(limit);

  if (error) {
    throw new Error(`Failed to fetch pending SMS messages: ${error.message}`);
  }

  let sent = 0;
  let skipped = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const message of (messages || []) as OutboxMessage[]) {
    const provider = getActiveSmsProvider();
    const startedAt = new Date().toISOString();

    await supabaseAdmin
      .from('communication_outbox')
      .update({
        status: 'sending',
        provider,
        attempts: (message.attempts || 0) + 1,
        updated_at: startedAt,
      })
      .eq('id', message.id);

    const eligibility = await getPersonSmsEligibility(message.person_id);
    if (!eligibility.eligible) {
      skipped++;
      await supabaseAdmin
        .from('communication_outbox')
        .update({
          status: 'skipped',
          provider_error: eligibility.reason || 'not_eligible',
          updated_at: new Date().toISOString(),
        })
        .eq('id', message.id);
      await recordCommunicationEvent({
        outboxId: message.id,
        personId: message.person_id,
        campaignKey: message.campaign_key,
        channel: 'sms',
        provider,
        eventType: 'skipped',
        metadata: { reason: eligibility.reason || 'not_eligible' },
      });
      continue;
    }

    try {
      const result = await sendSms({
        to: message.to_address,
        body: message.body,
        metadata: message.metadata || {},
      });

      sent++;
      await supabaseAdmin
        .from('communication_outbox')
        .update({
          status: 'sent',
          provider: result.provider,
          provider_message_id: result.providerMessageId,
          sent_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', message.id);

      await recordCommunicationEvent({
        outboxId: message.id,
        personId: message.person_id,
        campaignKey: message.campaign_key,
        channel: 'sms',
        provider: result.provider,
        eventType: 'sent',
        providerMessageId: result.providerMessageId,
        metadata: { raw: result.raw ?? null },
      });

      await supabaseAdmin.from('people_events').insert({
        person_id: message.person_id,
        event_type: 'sms_sent',
        source: 'communication_outbox',
        channel: 'sms',
        metadata: {
          outboxId: message.id,
          campaignKey: message.campaign_key,
          provider: result.provider,
          providerMessageId: result.providerMessageId,
        },
        created_at: new Date().toISOString(),
      });
    } catch (err) {
      failed++;
      const messageText = err instanceof Error ? err.message : 'Unknown SMS send error';
      errors.push(`${message.id}: ${messageText}`);
      await supabaseAdmin
        .from('communication_outbox')
        .update({
          status: 'failed',
          provider,
          provider_error: messageText,
          failed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', message.id);
      await recordCommunicationEvent({
        outboxId: message.id,
        personId: message.person_id,
        campaignKey: message.campaign_key,
        channel: 'sms',
        provider,
        eventType: 'failed',
        metadata: { error: messageText },
      });
    }
  }

  return {
    processed: (messages || []).length,
    sent,
    skipped,
    failed,
    errors,
  };
}

/** Server-owned fence for one fresh outbox row during a Production canary. */
type EmailDispatchCanary = {
  id: string;
  recipient: string;
  createdAtOrAfter: string;
  suppressionOnly: boolean;
};

/**
 * Processes only newsletter double-opt-in messages. It deliberately does not
 * drain unrelated email rows from the shared outbox. Confirmation messages
 * remain transactional and are retried independently of marketing consent.
 */
export async function processPendingEmailConsentMessages(limit = 10, canary?: EmailDispatchCanary): Promise<{
  processed: number;
  sent: number;
  skipped: number;
  failed: number;
  retried: number;
  errors: string[];
}> {
  const batchLimit = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.floor(limit))) : 10;
  const now = new Date().toISOString();
  if (!canary) {
    const staleBefore = new Date(Date.now() - 15 * 60_000).toISOString();
    const idempotencySafeBefore = getProviderRetrySafeBefore();
    // Rows claimed by a prior worker before this timestamp was introduced have
    // no evidence that a provider idempotency key is still safe. Close them for
    // operator review rather than blindly resending an uncertain email.
    const { error: unknownAttemptError } = await supabaseAdmin
      .from('communication_outbox')
      .update({ status: 'failed', provider_error: 'provider_outcome_unknown_missing_first_attempt_at', failed_at: now, updated_at: now })
      .eq('channel', 'email')
      .eq('campaign_key', 'newsletter_double_opt_in')
      .eq('status', 'sending')
      .is('provider_first_attempt_at', null)
      .lt('updated_at', staleBefore);
    if (unknownAttemptError) throw new Error(`Failed to close unknown legacy consent sends: ${unknownAttemptError.message}`);

    const { error: expiredUnknownError } = await supabaseAdmin
      .from('communication_outbox')
      .update({ status: 'failed', provider_error: 'provider_outcome_unknown_idempotency_window_expired', failed_at: now, updated_at: now })
      .eq('channel', 'email').eq('campaign_key', 'newsletter_double_opt_in').in('status', ['pending', 'scheduled', 'sending'])
      .lt('provider_first_attempt_at', idempotencySafeBefore);
    if (expiredUnknownError) throw new Error(`Failed to close uncertain consent sends: ${expiredUnknownError.message}`);
    const { error: exhaustedRecoveryError } = await supabaseAdmin
      .from('communication_outbox')
      .update({ status: 'failed', provider_error: 'stale_claim_attempts_exhausted', failed_at: now, updated_at: now })
      .eq('channel', 'email')
      .eq('campaign_key', 'newsletter_double_opt_in')
      .eq('status', 'sending')
      .gte('attempts', 3)
      .lt('updated_at', staleBefore);
    if (exhaustedRecoveryError) throw new Error(`Failed to close exhausted consent email claims: ${exhaustedRecoveryError.message}`);

    const { error: staleRecoveryError } = await supabaseAdmin
      .from('communication_outbox')
      .update({ status: 'pending', scheduled_for: null, provider_error: 'recovered_stale_claim', updated_at: now })
      .eq('channel', 'email')
      .eq('campaign_key', 'newsletter_double_opt_in')
      .eq('status', 'sending')
      .lt('attempts', 3).gte('provider_first_attempt_at', idempotencySafeBefore)
      .lt('updated_at', staleBefore);
    if (staleRecoveryError) throw new Error(`Failed to recover stale consent email claims: ${staleRecoveryError.message}`);
  }

  let pendingMessages = supabaseAdmin
    .from('communication_outbox')
    .select('*')
    .eq('channel', 'email')
    .eq('campaign_key', 'newsletter_double_opt_in')
    .in('status', ['pending', 'scheduled'])
    .lt('attempts', 3)
    .or(`scheduled_for.is.null,scheduled_for.lte.${now}`);
  if (canary) {
    pendingMessages = pendingMessages.eq('id', canary.id).eq('to_address', canary.recipient)
      .gte('created_at', canary.createdAtOrAfter).eq('attempts', 0)
      .is('provider_first_attempt_at', null);
  }
  const { data: messages, error } = await pendingMessages.order('created_at', { ascending: true }).limit(batchLimit);

  if (error) throw new Error(`Failed to fetch pending consent emails: ${error.message}`);

  let sent = 0;
  let skipped = 0;
  let failed = 0;
  let retried = 0;
  const errors: string[] = [];

  for (const message of (messages || []) as OutboxMessage[]) {
    const startedAt = new Date().toISOString();
    const firstAttemptAt = (message as OutboxMessage & { provider_first_attempt_at?: string | null }).provider_first_attempt_at || startedAt;
    const { data: claimed, error: claimError } = await supabaseAdmin
      .from('communication_outbox')
      .update({ status: 'sending', attempts: (message.attempts || 0) + 1, provider_first_attempt_at: firstAttemptAt, updated_at: startedAt })
      .eq('id', message.id)
      .eq('attempts', message.attempts)
      .in('status', ['pending', 'scheduled'])
      .select('id')
      .maybeSingle();
    if (claimError) {
      errors.push(`${message.id}: could not claim message`);
      continue;
    }
    if (!claimed) continue;

    const { data: person, error: personError } = await supabaseAdmin
      .from('people')
      .select('metadata')
      .eq('id', message.person_id)
      .maybeSingle();
    const messageTokenHash = message.metadata?.consentTokenHash;
    const pending = (person?.metadata as Record<string, any> | null)?.emailConsentPending;
    const suppressed = Boolean((person?.metadata as Record<string, any> | null)?.emailSuppression);
    if (personError || !person || suppressed || !messageTokenHash || pending?.tokenHash !== messageTokenHash) {
      skipped++;
      await supabaseAdmin.from('communication_outbox').update({
        status: 'skipped', provider_error: personError?.message || 'consent_request_no_longer_pending',
        updated_at: new Date().toISOString(),
      }).eq('id', message.id);
      await recordCommunicationEvent({
        outboxId: message.id, personId: message.person_id, campaignKey: message.campaign_key,
        channel: 'email', provider: 'resend', eventType: 'skipped',
        metadata: { reason: 'consent_request_no_longer_pending' },
      });
      continue;
    }

    if (isEmailConsentExpired(pending?.createdAt)) {
      skipped++;
      await supabaseAdmin.from('communication_outbox').update({
        status: 'skipped', provider_error: 'consent_request_expired', updated_at: new Date().toISOString(),
      }).eq('id', message.id);
      await recordCommunicationEvent({
        outboxId: message.id, personId: message.person_id, campaignKey: message.campaign_key,
        channel: 'email', provider: 'resend', eventType: 'skipped',
        metadata: { reason: 'consent_request_expired' },
      });
      continue;
    }

    const direct = deriveDirectConsentDelivery(message.body ?? '', String(messageTokenHash));
    if (!direct.ok) {
      skipped++;
      await supabaseAdmin.from('communication_outbox').update({
        status: 'skipped', provider_error: 'direct_confirmation_link_rejected',
        updated_at: new Date().toISOString(),
      }).eq('id', message.id);
      await recordCommunicationEvent({
        outboxId: message.id, personId: message.person_id, campaignKey: message.campaign_key,
        channel: 'email', provider: 'resend', eventType: 'skipped',
        metadata: { reason: 'direct_confirmation_link_rejected' },
      });
      continue;
    }

    try {
      const apiKey = process.env.RESEND_API_KEY;
      if (!apiKey) throw new Error('RESEND_API_KEY is not configured');
      const controller = new AbortController();
      const sender = getEmailSender('transactional');
      const timeoutId = setTimeout(() => controller.abort(), 5000);
      let response: Response;
      try {
        response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `double-opt-in/${message.id}`,
          },
          body: JSON.stringify({
            from: sender.from,
            reply_to: sender.replyTo,
            to: message.to_address,
            subject: message.subject || 'Confirm your Fine Diet email preferences',
            text: direct.text,
            html: direct.html,
            tags: [{ name: 'email_kind', value: 'double_opt_in' }],
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeoutId);
      }
      if (!response.ok) throw new Error(`Resend returned ${response.status}`);
      const responseBody = await response.json() as { id?: string };
      const { error: sentUpdateError } = await supabaseAdmin.from('communication_outbox').update({
        status: 'sent', provider: 'resend', provider_message_id: responseBody.id || null,
        sent_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq('id', message.id);
      if (sentUpdateError) throw new Error(`Resend accepted message but sent state was not persisted: ${sentUpdateError.message}`);
      sent++;
      try {
        await recordCommunicationEvent({
          outboxId: message.id, personId: message.person_id, campaignKey: message.campaign_key,
          channel: 'email', provider: 'resend', eventType: 'sent', providerMessageId: responseBody.id,
        });
      } catch (eventError) {
        errors.push(`${message.id}: sent; event audit persistence failed`);
        console.error('Sent DOI message but failed to record communication event', eventError);
      }
    } catch (err) {
      const messageText = err instanceof Error ? err.message : 'Unknown email send error';
      const attempts = (message.attempts || 0) + 1;
      const retry = getEmailConsentRetry(attempts);
      const canRetry = !retry.exhausted;
      const retryAt = retry.retryAt;
      if (canRetry) retried++;
      else failed++;
      errors.push(`${message.id}: ${messageText}`);
      const { error: retryUpdateError } = await supabaseAdmin.from('communication_outbox').update({
        status: canRetry ? 'pending' : 'failed',
        scheduled_for: retryAt,
        provider: 'resend', provider_error: messageText,
        failed_at: canRetry ? null : new Date().toISOString(), updated_at: new Date().toISOString(),
      }).eq('id', message.id);
      if (retryUpdateError) throw new Error(`Failed to persist consent retry state: ${retryUpdateError.message}`);
      await recordCommunicationEvent({
        outboxId: message.id, personId: message.person_id, campaignKey: message.campaign_key,
        channel: 'email', provider: 'resend', eventType: canRetry ? 'retry_scheduled' : 'failed',
        metadata: { attempt: attempts, error: messageText, retryAt },
      });
    }
  }

  return { processed: (messages || []).length, sent, skipped, failed, retried, errors };
}

const PROVIDER_ATTEMPT_CLOCK_SKEW_MS = 60_000;
const UTC_PROVIDER_ATTEMPT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

export type ProviderAttemptGate = 'retry' | 'expired' | 'untrusted';

/** One UTC epoch check for confirmation retry. Untrusted or out-of-window attempts do not send. */
export function providerFirstAttemptGate(value: unknown, now = Date.now()): ProviderAttemptGate {
  if (typeof value !== 'string' || !UTC_PROVIDER_ATTEMPT.test(value)) return 'untrusted';
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return 'untrusted';
  const canonical = value.includes('.') ? value : value.replace('Z', '.000Z');
  if (canonical !== new Date(parsed).toISOString()) return 'untrusted';
  if (parsed > now + PROVIDER_ATTEMPT_CLOCK_SKEW_MS) return 'untrusted';
  if (now - parsed >= RESEND_IDEMPOTENCY_SAFE_WINDOW_MS) return 'expired';
  return 'retry';
}

function providerAttemptHold(gate: Exclude<ProviderAttemptGate, 'retry'>): string {
  return gate === 'expired' ? 'provider_idempotency_window_expired' : 'provider_first_attempt_untrusted';
}

/** Delivers confirmation notifications from webhook_outbox with guarded claims. */
export async function processPendingEmailConfirmationNotifications(limit = 10, canary?: EmailDispatchCanary): Promise<{
  processed: number; sent: number; failed: number; errors: string[];
}> {
  const batchLimit = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.floor(limit))) : 10;
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  if (!canary) {
    const staleBefore = new Date(nowMs - 15 * 60_000).toISOString();
    const { data: staleRows, error: staleError } = await supabaseAdmin.from('webhook_outbox').select('*')
      .eq('target', 'n8n_email_consent_confirmed').eq('status', 'sending').lt('claimed_at', staleBefore);
    if (staleError) throw new Error(`Failed to load stale email notification claims: ${staleError.message}`);
    for (const stale of staleRows || []) {
      if (typeof stale.claimed_at !== 'string' || stale.claimed_at >= staleBefore) continue;
      const gate = providerFirstAttemptGate(stale.payload?.providerFirstAttemptAt, nowMs);
      const { error: recoveryError } = await supabaseAdmin.from('webhook_outbox').update(gate === 'retry' ? {
        status: 'pending', claimed_at: null, error_message: 'recovered_stale_claim',
      } : {
        status: 'reconcile_required', claimed_at: null, next_attempt_at: null, error_message: providerAttemptHold(gate),
      }).eq('id', stale.id).eq('status', 'sending');
      if (recoveryError) throw new Error(`Failed to settle a stale email notification claim: ${recoveryError.message}`);
    }
  }
  let pendingRows = supabaseAdmin.from('webhook_outbox').select('*')
    .eq('target', 'n8n_email_consent_confirmed').eq('status', 'pending')
    .or(`next_attempt_at.is.null,next_attempt_at.lte.${now}`);
  if (canary) {
    pendingRows = pendingRows.eq('id', canary.id).eq('payload->person->>email', canary.recipient)
      .eq('webhook_url', SERVER_OWNED_CONFIRMATION_WEBHOOK)
      .gte('created_at', canary.createdAtOrAfter).eq('attempts', 0);
  }
  const { data: rows, error } = await pendingRows.order('created_at').limit(batchLimit);
  if (error) throw new Error(`Failed to load email notifications: ${error.message}`);
  let sent = 0; let failed = 0; const errors: string[] = [];
  for (const row of rows || []) {
    const claimedAt = new Date().toISOString();
    const storedFirstAttempt = row.payload?.providerFirstAttemptAt;
    const priorAttempt = storedFirstAttempt != null || (row.attempts || 0) > 0;
    if (canary && priorAttempt) continue;
    if (priorAttempt) {
      const gate = providerFirstAttemptGate(storedFirstAttempt, Date.now());
      if (gate !== 'retry') {
        const { error: holdError } = await supabaseAdmin.from('webhook_outbox').update({
          status: 'reconcile_required', claimed_at: null, next_attempt_at: null, error_message: providerAttemptHold(gate),
        }).eq('id', row.id).eq('status', 'pending');
        if (holdError) throw new Error(`Failed to hold an untrusted confirmation attempt: ${holdError.message}`);
        failed++;
        errors.push(`${row.id}: ${providerAttemptHold(gate)}`);
        continue;
      }
    }
    const firstAttemptAt = priorAttempt ? storedFirstAttempt : claimedAt;
    const claimedPayload = { ...(row.payload || {}), providerFirstAttemptAt: firstAttemptAt };
    const { data: claim, error: claimError } = await supabaseAdmin.from('webhook_outbox').update({
      status: 'sending', claimed_at: claimedAt, attempts: (row.attempts || 0) + 1, last_attempt_at: claimedAt,
      payload: claimedPayload,
    }).eq('id', row.id).eq('status', 'pending').eq('attempts', row.attempts).select('id').maybeSingle();
    if (claimError) { errors.push(`${row.id}: claim failed`); continue; }
    if (!claim) continue;
    const deliveryId = row.dedupe_key || row.id;
    const person = claimedPayload.person as { id?: unknown; email?: unknown } | undefined;
    const subject = claimedPayload.subject;
    const text = claimedPayload.text;
    if (
      row.webhook_url !== SERVER_OWNED_CONFIRMATION_WEBHOOK ||
      typeof person?.id !== 'string' || typeof person.email !== 'string' ||
      typeof subject !== 'string' || typeof text !== 'string'
    ) {
      const { error: deniedError } = await supabaseAdmin.from('webhook_outbox').update({
        status: 'failed', claimed_at: null, error_message: 'legacy_webhook_not_sendable',
      }).eq('id', row.id).eq('status', 'sending');
      if (deniedError) throw new Error(`Failed to close a non-sendable notification: ${deniedError.message}`);
      failed++;
      errors.push(`${row.id}: legacy_webhook_not_sendable`);
      continue;
    }
    const { data: preferences, error: preferenceError } = await supabaseAdmin.from('email_preferences')
      .select('unsubscribe_all_at').eq('person_id', person.id).maybeSingle();
    if (preferenceError) throw new Error(`Failed to read unsubscribe state: ${preferenceError.message}`);
    if (preferences?.unsubscribe_all_at) {
      const { error: suppressedError } = await supabaseAdmin.from('webhook_outbox').update({
        status: 'failed', claimed_at: null, error_message: 'suppressed_no_send',
      }).eq('id', row.id).eq('status', 'sending');
      if (suppressedError) throw new Error(`Failed to record suppression: ${suppressedError.message}`);
      failed++;
      continue;
    }
    if (canary?.suppressionOnly) {
      const { error: holdError } = await supabaseAdmin.from('webhook_outbox').update({
        status: 'reconcile_required', claimed_at: null, error_message: 'canary_suppression_not_observed',
      }).eq('id', row.id).eq('status', 'sending');
      if (holdError) throw new Error('Failed to hold suppression canary');
      errors.push('Canary suppression was not observed');
      failed++;
      continue;
    }
    try {
      const apiKey = process.env.RESEND_API_KEY;
      if (!apiKey) throw new Error('RESEND_API_KEY is not configured');
      const sender = getEmailSender('transactional');
      const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), 5000);
      let response: Response;
      try {
        response = await fetch('https://api.resend.com/emails', { method: 'POST', headers: {
          Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': deliveryId,
        }, body: JSON.stringify({
          from: sender.from, reply_to: sender.replyTo, to: person.email, subject, text,
          tags: [{ name: 'email_kind', value: 'email_consent_confirmed' }],
        }), signal: controller.signal });
      } finally { clearTimeout(timeout); }
      if (!response.ok) throw new Error(`Resend returned ${response.status}`);
      const responseBody = await response.json() as { id?: string };
      const { error: updateError } = await supabaseAdmin.from('webhook_outbox').update({
        status: 'sent', sent_at: new Date().toISOString(), claimed_at: null, error_message: null,
        payload: { ...claimedPayload, providerMessageId: responseBody.id || null },
      }).eq('id', row.id).eq('status', 'sending');
      if (updateError) throw new Error(`Delivery accepted but state persistence failed: ${updateError.message}`);
      sent++;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown webhook delivery error';
      const attempts = (row.attempts || 0) + 1;
      const gate = providerFirstAttemptGate(firstAttemptAt, Date.now());
      const retry = gate === 'retry' && attempts < 5;
      const delay = Math.min(60 * 60_000, 30_000 * 2 ** (attempts - 1));
      const { error: updateError } = await supabaseAdmin.from('webhook_outbox').update({
        status: retry ? 'pending' : (gate === 'retry' ? 'failed' : 'reconcile_required'),
        claimed_at: null,
        next_attempt_at: retry ? new Date(Date.now() + delay).toISOString() : null,
        error_message: gate === 'retry' ? message : providerAttemptHold(gate),
      }).eq('id', row.id).eq('status', 'sending');
      if (updateError) throw new Error(`Failed to persist notification retry: ${updateError.message}`);
      errors.push(`${row.id}: ${message}`); if (!retry) failed++;
    }
  }
  return { processed: (rows || []).length, sent, failed, errors };
}
