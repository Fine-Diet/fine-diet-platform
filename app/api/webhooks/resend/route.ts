/**
 * POST /api/webhooks/resend
 *
 * Ingests delivery/engagement events from Resend.
 * Verifies webhook authenticity via Svix signature before processing.
 *
 * Supported event types:
 *   email.delivered, email.opened, email.clicked, email.bounced,
 *   email.complained, email.delivery_delayed, email.failed, email.suppressed
 *
 * Attribution:
 *   - campaign_slug recovered from email tag "campaign_slug" embedded at send time
 *   - person_id resolved by looking up email in the people table
 *
 * Dedup: ON CONFLICT DO NOTHING on the unique indexes in email_events ensures
 * retried webhooks are safe to replay.
 *
 * Required env var: RESEND_WEBHOOK_SECRET  (whsec_… from Resend dashboard)
 */

import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'node:crypto';
import { Webhook } from 'svix';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { isSuppressingResendEvent, suppressPersonEmail } from '@/lib/emailSuppression';
import { readBoundedText } from '@/lib/security/publicAcquisition';

// ---------------------------------------------------------------------------
// Types (Resend webhook payload shapes)
// ---------------------------------------------------------------------------

interface ResendEmailData {
  email_id: string;
  from: string;
  to: string[];
  subject?: string;
  created_at: string;
  tags?: Record<string, string>;
  click?: { link: string; user_agent?: string; ipAddress?: string };
  bounce?: { message?: string };
}

interface ResendWebhookEvent {
  type: string;
  created_at: string;
  data: ResendEmailData;
}

// Map Resend event type strings to our DB event_type values
const EVENT_TYPE_MAP: Record<string, string> = {
  'email.sent':             'sent',
  'email.delivered':        'delivered',
  'email.opened':           'opened',
  'email.clicked':          'clicked',
  'email.bounced':          'bounced',
  'email.complained':       'complained',
  'email.delivery_delayed': 'delivery_delayed',
  'email.failed':           'failed',
  'email.suppressed':       'suppressed',
};

const MARKETING_LEDGER_EVENT_TYPES = new Set(['delivered', 'bounced', 'complained', 'failed', 'suppressed']);
const ATTEMPT_TAG_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function applyMarketingLedgerWebhook(
  providerEventId: string,
  providerMessageId: string,
  eventType: string,
  occurredAt: string,
): Promise<void> {
  if (!MARKETING_LEDGER_EVENT_TYPES.has(eventType)) return;
  const { error } = await supabaseAdmin.rpc('apply_marketing_delivery_webhook', {
    p_provider_event_id: providerEventId,
    p_provider_message_id: providerMessageId,
    p_event_type: eventType,
    p_occurred_at: occurredAt,
  });
  if (error) throw error;
}

async function applyMarketingReceiptCandidate(input: {
  providerEventId: string;
  providerMessageId: string;
  attemptTag: string;
  sender: string;
  recipient: string;
  subject: string;
  occurredAt: string;
  signedPayloadSha256: string;
}): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('record_marketing_provider_receipt_candidate', {
    p_provider_event_id: input.providerEventId,
    p_provider_message_id: input.providerMessageId,
    p_attempt_id: input.attemptTag,
    p_sender: input.sender,
    p_recipient: input.recipient,
    p_subject: input.subject,
    p_occurred_at: input.occurredAt,
    p_signed_payload_sha256: input.signedPayloadSha256,
  });
  if (error) throw error;
  if (data !== true) throw new Error('Marketing receipt candidate was not persisted');
}

// ---------------------------------------------------------------------------
// Route handler
// ---------------------------------------------------------------------------

export async function POST(request: NextRequest) {
  const webhookSecret = process.env.RESEND_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error('RESEND_WEBHOOK_SECRET is not configured');
    return NextResponse.json({ error: 'Webhook secret not configured' }, { status: 500 });
  }

  // Read raw body — required for signature verification
  const raw = await readBoundedText(request, 256 * 1024);
  if (!raw.ok) return NextResponse.json({ error: raw.reason === 'too_large' ? 'Payload too large' : 'Invalid payload' }, { status: raw.reason === 'too_large' ? 413 : 400 });
  const rawBody = raw.value;

  // Verify Svix signature
  const svixId        = request.headers.get('svix-id') ?? '';
  const svixTimestamp = request.headers.get('svix-timestamp') ?? '';
  const svixSignature = request.headers.get('svix-signature') ?? '';

  if (!svixId || !svixTimestamp || !svixSignature) {
    return NextResponse.json({ error: 'Missing Svix headers' }, { status: 400 });
  }

  let event: ResendWebhookEvent;
  try {
    const wh = new Webhook(webhookSecret);
    event = wh.verify(rawBody, {
      'svix-id':        svixId,
      'svix-timestamp': svixTimestamp,
      'svix-signature': svixSignature,
    }) as ResendWebhookEvent;
  } catch (err) {
    console.warn('Resend webhook signature verification failed:', err);
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  const eventType = EVENT_TYPE_MAP[event.type];
  if (!eventType) {
    // Unknown or unhandled event type — acknowledge without storing
    return NextResponse.json({ ok: true, ignored: true });
  }

  const { data } = event;
  const email = data.to?.[0];
  if (!email) {
    return NextResponse.json({ error: 'No recipient in payload' }, { status: 400 });
  }

  const resendMessageId = data.email_id;
  const campaignSlug    = data.tags?.campaign_slug ?? null;
  const clickUrl        = eventType === 'clicked' ? (data.click?.link ?? null) : null;
  const hasAttemptTag = Object.prototype.hasOwnProperty.call(data.tags ?? {}, 'fd_attempt_id');
  const attemptTag = hasAttemptTag ? data.tags?.fd_attempt_id : undefined;
  const isReceiptCandidate = event.type === 'email.sent' && hasAttemptTag;
  if (isReceiptCandidate && (typeof attemptTag !== 'string' || !ATTEMPT_TAG_PATTERN.test(attemptTag)
    || data.to.length !== 1 || typeof data.from !== 'string' || typeof data.subject !== 'string')) {
    return NextResponse.json({ error: 'Invalid signed attempt receipt candidate' }, { status: 400 });
  }
  const signedPayloadSha256 = isReceiptCandidate
    ? createHash('sha256').update(rawBody, 'utf8').digest('hex')
    : null;
  const receiptCandidate = isReceiptCandidate ? {
    providerEventId: svixId,
    providerMessageId: resendMessageId,
    attemptTag: attemptTag as string,
    sender: data.from,
    recipient: email.trim().toLowerCase(),
    subject: data.subject as string,
    occurredAt: event.created_at,
    signedPayloadSha256: signedPayloadSha256 as string,
  } : null;

  // Resolve person_id from email
  const { data: person, error: lookupError } = await supabaseAdmin
    .from('people')
    .select('id')
    .eq('email', email)
    .maybeSingle();

  if (lookupError) {
    console.error('Failed to resolve Resend webhook recipient:', lookupError.message);
    return NextResponse.json({ error: 'Recipient lookup failed' }, { status: 500 });
  }

  const personId = person?.id ?? null;

  // Apply irreversible hard suppression before event dedupe so a replay can
  // repair partial prior processing without ever reactivating an address.
  if (personId && isSuppressingResendEvent(eventType)) {
    try {
      await suppressPersonEmail(personId, eventType as 'bounced' | 'complained' | 'suppressed', event.created_at);
    } catch (error) {
      console.error('Failed to apply Resend suppression:', error);
      return NextResponse.json({ error: 'Suppression processing failed' }, { status: 500 });
    }
  }

  // Build metadata
  const metadata: Record<string, unknown> = {
    subject:    data.subject ?? null,
    resendType: event.type,
  };
  if (data.click) {
    metadata.userAgent = data.click.user_agent ?? null;
    metadata.ipAddress = data.click.ipAddress ?? null;
  }
  if (data.bounce) {
    metadata.bounceMessage = data.bounce.message ?? null;
  }

  const { error: insertError } = await supabaseAdmin
    .from('email_events')
    .insert({
      person_id:         personId,
      email,
      campaign_slug:     campaignSlug,
      resend_message_id: resendMessageId,
      event_type:        eventType,
      url:               clickUrl,
      metadata,
      created_at:        event.created_at ?? new Date().toISOString(),
    });

  if (insertError) {
    // Postgres unique_violation (23505) means the dedup indexes caught a retry — treat as success
    if ((insertError as { code?: string }).code === '23505') {
      try {
        if (receiptCandidate) await applyMarketingReceiptCandidate(receiptCandidate);
        await applyMarketingLedgerWebhook(svixId, resendMessageId, eventType, event.created_at ?? new Date().toISOString());
      } catch (error) {
        console.error('Failed to apply marketing delivery webhook:', error);
        return NextResponse.json({ error: 'Delivery event processing failed' }, { status: 500 });
      }
      return NextResponse.json({ ok: true, eventType, resendMessageId, deduped: true });
    }
    // Any other error: log and return 500 so Resend retries
    console.error('Failed to insert email_event:', insertError.message, {
      resendMessageId,
      eventType,
      email,
    });
    return NextResponse.json({ error: 'DB insert failed' }, { status: 500 });
  }

  try {
    if (receiptCandidate) await applyMarketingReceiptCandidate(receiptCandidate);
    await applyMarketingLedgerWebhook(svixId, resendMessageId, eventType, event.created_at ?? new Date().toISOString());
  } catch (error) {
    console.error('Failed to apply marketing delivery webhook:', error);
    return NextResponse.json({ error: 'Delivery event processing failed' }, { status: 500 });
  }

  return NextResponse.json({ ok: true, eventType, resendMessageId });
}
