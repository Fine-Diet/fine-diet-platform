import type { MarketingProvider } from './marketingDeliveryLedger';

/** Minimal private boundary for a provider SDK supplied by the caller. */
export interface MarketingProviderClient {
  send(input: {
    to: string;
    topic: string;
    subject: string;
    text: string;
    html: string;
    consentPromise: string;
    idempotencyKey: string;
    deliveryId: string;
    attemptId: string;
    tags: Readonly<Record<string, string>>;
  }): Promise<{ id: string } | { errorCode: string }>;
}

/**
 * Adapt an injected provider client to the ledger contract. This module never
 * constructs a client, reads credentials, or performs network I/O itself.
 */
export function createMarketingProviderAdapter(client: MarketingProviderClient): MarketingProvider {
  return {
    async send({ recipientEmail, topic, subject, textBody, htmlBody, consentPromise, idempotencyKey, deliveryId, attemptId, tags }) {
      const result = await client.send({
        to: recipientEmail,
        topic,
        subject,
        text: textBody,
        html: htmlBody,
        consentPromise,
        idempotencyKey,
        deliveryId,
        attemptId,
        tags,
      });
      if ('id' in result && result.id) return { accepted: true, providerMessageId: result.id };
      // Error codes and error-shaped responses do not establish whether the
      // provider accepted the request. Keep the persisted attempt fenced.
      throw new Error('provider_response_unknown');
    },
  };
}
