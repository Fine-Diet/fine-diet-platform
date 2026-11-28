import { NextRequest } from 'next/server';
import { POST } from '../route';
import { Webhook } from 'svix';
import { createHash } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { suppressPersonEmail } from '@/lib/emailSuppression';

jest.mock('@/lib/supabaseServerClient', () => ({ supabaseAdmin: { from: jest.fn(), rpc: jest.fn() } }));
jest.mock('@/lib/emailSuppression', () => ({
  suppressPersonEmail: jest.fn(),
  isSuppressingResendEvent: (type: string) => ['bounced', 'complained', 'suppressed'].includes(type),
}));

const event = {
  type: 'email.bounced', created_at: '2026-11-08T00:00:00.000Z',
  data: { email_id: 'resend-1', from: 'sender@example.com', to: ['person@example.com'], created_at: '2026-11-08T00:00:00.000Z' },
};
const testWebhookSecret = `whsec_${Buffer.from('webhook-test-secret').toString('base64')}`;

function signedHeaders(body: unknown, id: string) {
  const timestamp = new Date();
  const timestampHeader = Math.floor(timestamp.getTime() / 1000).toString();
  const signature = new Webhook(testWebhookSecret).sign(id, timestamp, JSON.stringify(body));
  return { 'svix-id': id, 'svix-timestamp': timestampHeader, 'svix-signature': signature };
}

function request(headers: Record<string, string> = {}, body = event) {
  return new NextRequest('http://localhost/api/webhooks/resend', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
}

describe('POST /api/webhooks/resend', () => {
  const originalSecret = process.env.RESEND_WEBHOOK_SECRET;
  const from = supabaseAdmin.from as jest.Mock;
  const rpc = supabaseAdmin.rpc as jest.Mock;
  const suppress = suppressPersonEmail as jest.Mock;
  let insertError: unknown;
  let insertEvent: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    insertError = null;
    rpc.mockImplementation(async (name: string) => ({ data: name === 'record_marketing_provider_receipt_candidate', error: null }));
    insertEvent = jest.fn(async () => ({ error: insertError }));
    process.env.RESEND_WEBHOOK_SECRET = testWebhookSecret;
    suppress.mockResolvedValue(undefined);
    from.mockImplementation((table: string) => table === 'people'
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 'person-1' }, error: null }) }) }) }
      : { insert: insertEvent });
  });

  afterAll(() => {
    if (originalSecret === undefined) delete process.env.RESEND_WEBHOOK_SECRET;
    else process.env.RESEND_WEBHOOK_SECRET = originalSecret;
  });

  it('rejects missing signature headers before parsing or writing', async () => {
    const response = await POST(request());
    expect(response.status).toBe(400);
    expect(from).not.toHaveBeenCalled();
  });

  it('rejects an invalid Svix signature', async () => {
    const response = await POST(request({ 'svix-id': 'id', 'svix-timestamp': `${Math.floor(Date.now() / 1000)}`, 'svix-signature': 'v1,bad' }));
    expect(response.status).toBe(401);
    expect(from).not.toHaveBeenCalled();
  });

  it('records a signed attempt-bound email.sent candidate without resolving acceptance', async () => {
    const sentEvent = {
      type: 'email.sent', created_at: event.created_at,
      data: { ...event.data, to: ['Person@Example.com'], subject: 'subject', tags: { fd_attempt_id: '123e4567-e89b-42d3-a456-426614174000' } },
    };
    const headers = signedHeaders(sentEvent, 'sent-event');
    const response = await POST(request(headers, sentEvent));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ eventType: 'sent', resendMessageId: 'resend-1' });
    expect(insertEvent).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('record_marketing_provider_receipt_candidate', expect.objectContaining({
      p_provider_event_id: 'sent-event', p_provider_message_id: 'resend-1',
      p_attempt_id: '123e4567-e89b-42d3-a456-426614174000',
      p_sender: 'sender@example.com', p_recipient: 'person@example.com', p_subject: 'subject',
      p_signed_payload_sha256: createHash('sha256').update(JSON.stringify(sentEvent)).digest('hex'),
    }));
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('does not acknowledge an eligible candidate when candidate persistence fails after generic event dedupe', async () => {
    const sentEvent = {
      type: 'email.sent', created_at: event.created_at,
      data: { ...event.data, subject: 'subject', tags: { fd_attempt_id: '123e4567-e89b-42d3-a456-426614174000' } },
    };
    const headers = signedHeaders(sentEvent, 'sent-event');
    insertError = { code: '23505' };
    rpc.mockResolvedValue({ data: false, error: null });
    const response = await POST(request(headers, sentEvent));
    expect(response.status).toBe(500);
    expect(rpc).toHaveBeenCalledWith('record_marketing_provider_receipt_candidate', expect.any(Object));
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed attempt tags on signed email.sent events', async () => {
    const sentEvent = {
      type: 'email.sent', created_at: event.created_at,
      data: { ...event.data, subject: 'subject', tags: { fd_attempt_id: ' attempt-fixture ' } },
    };
    const response = await POST(request(signedHeaders(sentEvent, 'sent-event'), sentEvent));
    expect(response.status).toBe(400);
    expect(insertEvent).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('suppresses a bounce before event insertion and repairs suppression on duplicate delivery', async () => {
    insertError = { code: '23505' };
    const response = await POST(request(signedHeaders(event, 'id')));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ deduped: true, eventType: 'bounced' });
    expect(suppress).toHaveBeenCalledWith('person-1', 'bounced', event.created_at);
    expect(suppress.mock.invocationCallOrder[0]).toBeLessThan(insertEvent.mock.invocationCallOrder[0]);
    expect(rpc).toHaveBeenCalledWith('apply_marketing_delivery_webhook', expect.objectContaining({
      p_provider_event_id: 'id', p_provider_message_id: 'resend-1', p_event_type: 'bounced',
    }));
  });

  it('returns retryable failure if atomic suppression persistence fails', async () => {
    suppress.mockRejectedValue(new Error('database unavailable'));
    const response = await POST(request(signedHeaders(event, 'id')));
    expect(response.status).toBe(500);
    expect(from).toHaveBeenCalledTimes(1); // person lookup only; no event insert
  });

  it('returns retryable failure on recipient lookup errors without acknowledging the event', async () => {
    from.mockImplementationOnce(() => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'db offline' } }) }) }) }));
    const response = await POST(request(signedHeaders(event, 'id')));
    expect(response.status).toBe(500);
    expect(suppress).not.toHaveBeenCalled();
    expect(insertEvent).not.toHaveBeenCalled();
  });
});
