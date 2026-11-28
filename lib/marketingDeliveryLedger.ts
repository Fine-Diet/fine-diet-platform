import { supabaseAdmin } from './supabaseServerClient';
import { createHash } from 'crypto';

export type MarketingProviderOutcome = 'provider_accepted' | 'provider_rejected' | 'reconcile_required';

export interface MarketingAttempt {
  attemptId: string;
  idempotencyKey: string;
  recipientEmail: string;
  topic: string;
  stage: string;
  contentVersion: string;
  contentSha256: string;
  subject: string;
  textBody: string;
  htmlBody: string;
  consentPromise: string;
  providerAccountBindingRef: string | null;
  expectedSender: string | null;
  requestFingerprint: string;
}

export interface MarketingLedgerAdapter {
  claim(deliveryId: string, owner: string): Promise<boolean>;
  beginAttempt(deliveryId: string, owner: string): Promise<MarketingAttempt | null>;
  finishAttempt(
    attemptId: string,
    outcome: MarketingProviderOutcome,
    providerMessageId?: string,
    boundedErrorCode?: string,
  ): Promise<boolean>;
}

export interface MarketingProvider {
  send(input: {
    recipientEmail: string;
    topic: string;
    stage: string;
    contentVersion: string;
    subject: string;
    textBody: string;
    htmlBody: string;
    consentPromise: string;
    idempotencyKey: string;
    deliveryId: string;
    attemptId: string;
    tags: Readonly<Record<string, string>>;
  }): Promise<{ accepted: true; providerMessageId: string } | { accepted: false; errorCode: string }>;
}

export type MarketingDispatchResult =
  | { status: 'denied' }
  | { status: 'not_claimed' }
  | { status: MarketingProviderOutcome; providerMessageId?: string };

/**
 * Dispatch one already-created immutable stage. The database begin RPC performs
 * the final eligibility/suppression read and persists its stable attempt key
 * before this function invokes the provider. It never retries automatically.
 */
export async function dispatchMarketingDelivery(
  deliveryId: string,
  owner: string,
  ledger: MarketingLedgerAdapter,
  provider: MarketingProvider,
): Promise<MarketingDispatchResult> {
  if (!await ledger.claim(deliveryId, owner)) return { status: 'not_claimed' };
  const attempt = await ledger.beginAttempt(deliveryId, owner);
  if (!attempt) return { status: 'denied' };

  const contentSha256 = createHash('sha256').update(JSON.stringify({
    subject: attempt.subject,
    text: attempt.textBody,
    html: attempt.htmlBody,
    consentPromise: attempt.consentPromise,
  })).digest('hex');
  if (contentSha256 !== attempt.contentSha256) {
    try {
      await ledger.finishAttempt(attempt.attemptId, 'reconcile_required', undefined, 'content_digest_mismatch');
    } catch {
      // A marked attempt remains non-resendable while the ledger is unavailable.
    }
    return { status: 'reconcile_required' };
  }

  let providerResult: Awaited<ReturnType<MarketingProvider['send']>>;
  try {
    providerResult = await provider.send({
      recipientEmail: attempt.recipientEmail,
      topic: attempt.topic,
      stage: attempt.stage,
      contentVersion: attempt.contentVersion,
      subject: attempt.subject,
      textBody: attempt.textBody,
      htmlBody: attempt.htmlBody,
      consentPromise: attempt.consentPromise,
      idempotencyKey: attempt.idempotencyKey,
      deliveryId,
      attemptId: attempt.attemptId,
      tags: { fd_attempt_id: attempt.attemptId },
    });
  } catch {
    try {
      await ledger.finishAttempt(attempt.attemptId, 'reconcile_required', undefined, 'transport_unknown');
    } catch {
      // The durable state remains provider_inflight if the DB is unavailable.
    }
    return { status: 'reconcile_required' };
  }

  // An error-shaped response after I/O is not proof of nonacceptance.
  if (!providerResult.accepted) {
    try {
      await ledger.finishAttempt(attempt.attemptId, 'reconcile_required', undefined, 'provider_response_ambiguous');
    } catch {
      // The committed provider_inflight attempt stays non-resendable.
    }
    return { status: 'reconcile_required' };
  }
  const outcome: MarketingProviderOutcome = 'provider_accepted';
  let recorded = false;
  try {
    recorded = await ledger.finishAttempt(
      attempt.attemptId,
      outcome,
      providerResult.providerMessageId,
      undefined,
    );
  } catch {
    // The attempt was committed before I/O; leave it non-resendable and report
    // reconciliation if the outcome write cannot be confirmed.
  }
  if (!recorded) {
    // A lost DB acknowledgment after the external call is ambiguous. Never
    // make another provider request from this invocation. When SQL refuses to
    // record a caller-asserted acceptance, move the still-inflight attempt into
    // the one allowed terminal hold state if that write remains available.
    try {
      await ledger.finishAttempt(attempt.attemptId, 'reconcile_required', undefined, 'outcome_unverified');
    } catch {
      // The durable provider_inflight state is also non-resendable.
    }
    return { status: 'reconcile_required' };
  }
  return { status: 'provider_accepted', providerMessageId: providerResult.providerMessageId };
}

export const supabaseMarketingLedger: MarketingLedgerAdapter = {
  async claim(deliveryId, owner) {
    const { data, error } = await supabaseAdmin.rpc('claim_marketing_delivery', {
      p_delivery_id: deliveryId,
      p_owner: owner,
      p_lease_seconds: 60,
    });
    if (error) throw error;
    return Array.isArray(data) && data.some((row: { id?: string }) => row.id === deliveryId);
  },
  async beginAttempt(deliveryId, owner) {
    const { data, error } = await supabaseAdmin.rpc('begin_marketing_delivery_attempt', {
      p_delivery_id: deliveryId,
      p_owner: owner,
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : null;
    if (!row?.attempt_id || !row?.idempotency_key || !row?.recipient_email || !row?.topic
      || !row?.stage || !row?.content_version || !row?.content_sha256
      || !row?.subject || !row?.text_body || !row?.html_body || !row?.consent_promise
      || !row?.request_fingerprint || row?.attempt_tag !== row?.attempt_id) return null;
    return {
      attemptId: row.attempt_id,
      idempotencyKey: row.idempotency_key,
      recipientEmail: row.recipient_email,
      topic: row.topic,
      stage: row.stage,
      contentVersion: row.content_version,
      contentSha256: row.content_sha256,
      subject: row.subject,
      textBody: row.text_body,
      htmlBody: row.html_body,
      consentPromise: row.consent_promise,
      providerAccountBindingRef: row.provider_account_binding_ref ?? null,
      expectedSender: row.expected_sender ?? null,
      requestFingerprint: row.request_fingerprint,
    };
  },
  async finishAttempt(attemptId, outcome, providerMessageId, boundedErrorCode) {
    const { data, error } = await supabaseAdmin.rpc('finish_marketing_delivery_attempt', {
      p_attempt_id: attemptId,
      p_outcome: outcome,
      p_provider_message_id: providerMessageId ?? null,
      p_error_code: boundedErrorCode ?? null,
    });
    if (error) throw error;
    return data === true;
  },
};
