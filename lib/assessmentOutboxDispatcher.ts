export interface AssessmentOutboxRow {
  id: string;
  target: string;
  webhook_url: string;
  payload: Record<string, unknown>;
}

export interface AssessmentOutboxAdapter {
  claim(owner: string, limit: number): Promise<AssessmentOutboxRow[]>;
  startOutbound(id: string, owner: string): Promise<boolean>;
  finish(
    id: string,
    owner: string,
    outcome: 'transport_accepted' | 'reconcile_required' | 'preflight_rejected',
    errorCode?: string,
  ): Promise<boolean>;
}

export type AssessmentDispatchResult = 'transport_accepted' | 'reconcile_required' | 'denied' | 'not_claimed';

export async function dispatchAssessmentOutboxRow(
  row: AssessmentOutboxRow,
  owner: string,
  expectedWebhookUrl: string,
  webhookToken: string,
  adapter: AssessmentOutboxAdapter,
  request: typeof fetch = fetch,
): Promise<AssessmentDispatchResult> {
  if (!webhookToken || row.target !== 'n8n_email_capture' || !row.id || !owner || row.webhook_url !== expectedWebhookUrl) {
    if (row.id && owner) await adapter.finish(row.id, owner, 'preflight_rejected', 'dispatch_denied');
    return 'denied';
  }
  let destination: URL;
  try {
    destination = new URL(row.webhook_url);
  } catch {
    await adapter.finish(row.id, owner, 'preflight_rejected', 'invalid_webhook_url');
    return 'denied';
  }
  if (destination.protocol !== 'https:' || destination.username || destination.password) {
    await adapter.finish(row.id, owner, 'preflight_rejected', 'dispatch_denied');
    return 'denied';
  }

  // Durable marker before network I/O. Any crash after this point is
  // conservatively ambiguous and must be reconciled, never lease-retried.
  if (!await adapter.startOutbound(row.id, owner)) return 'not_claimed';

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  let accepted = false;
  try {
    const response = await request(row.webhook_url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${webhookToken}`,
      },
      body: JSON.stringify(row.payload),
      signal: controller.signal,
    });
    // A 2xx records only transport acceptance by n8n, never email delivery.
    accepted = response.ok;
  } catch {
    accepted = false;
  } finally {
    clearTimeout(timeout);
  }
  const persisted = await adapter.finish(
    row.id,
    owner,
    accepted ? 'transport_accepted' : 'reconcile_required',
    accepted ? undefined : 'transport_unknown',
  );
  if (!persisted) return 'reconcile_required';
  return accepted ? 'transport_accepted' : 'reconcile_required';
}
