import { dispatchAssessmentOutboxRow, type AssessmentOutboxAdapter } from '../assessmentOutboxDispatcher';

const row = {
  id: 'row-1',
  target: 'n8n_email_capture',
  webhook_url: 'https://n8n.example.test/hook/secret',
  payload: { submission_id: 'submission-1' },
};

function adapter(finish: AssessmentOutboxAdapter['finish'] = async () => true) {
  return { claim: async () => [row], startOutbound: async () => true, finish };
}

describe('dispatchAssessmentOutboxRow', () => {
  it('records 2xx as transport acceptance only', async () => {
    const finish = jest.fn(async () => true);
    const startOutbound = jest.fn(async () => true);
    const request = jest.fn(async (_url: string, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-token');
      return new Response('', { status: 202 });
    });

    const result = await dispatchAssessmentOutboxRow(row, 'owner-1', row.webhook_url, 'test-token', {
      ...adapter(finish), startOutbound,
    }, request as typeof fetch);

    expect(result).toBe('transport_accepted');
    expect(startOutbound).toHaveBeenCalledWith('row-1', 'owner-1');
    expect(finish).toHaveBeenCalledWith('row-1', 'owner-1', 'transport_accepted', undefined);
  });

  it('denies wrong target and non-HTTPS destinations before provider I/O', async () => {
    const request = jest.fn();
    const wrong = { ...row, target: 'n8n_email_consent_confirmed' };

    const finish = jest.fn(async () => true);
    const result = await dispatchAssessmentOutboxRow(wrong, 'owner-1', row.webhook_url, 'test-token', adapter(finish), request as typeof fetch);

    expect(result).toBe('denied');
    expect(request).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith('row-1', 'owner-1', 'preflight_rejected', 'dispatch_denied');
  });

  it('treats non-2xx and timeout as reconciliation, never as an automatic retry', async () => {
    const finish = jest.fn(async () => true);
    const request = jest.fn(async () => new Response('', { status: 500 }));

    const result = await dispatchAssessmentOutboxRow(row, 'owner-1', row.webhook_url, 'test-token', adapter(finish), request as typeof fetch);

    expect(result).toBe('reconcile_required');
    expect(finish).toHaveBeenCalledWith('row-1', 'owner-1', 'reconcile_required', 'transport_unknown');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not claim success if the durable outcome write is unconfirmed', async () => {
    const request = jest.fn(async () => new Response('', { status: 204 }));

    const result = await dispatchAssessmentOutboxRow(row, 'owner-1', row.webhook_url, 'test-token', adapter(async () => false), request as typeof fetch);

    expect(result).toBe('reconcile_required');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not make a request if the durable pre-I/O marker is not confirmed', async () => {
    const startOutbound = jest.fn(async () => false);
    const request = jest.fn();
    const result = await dispatchAssessmentOutboxRow(row, 'owner-1', row.webhook_url, 'test-token', {
      ...adapter(), startOutbound,
    }, request as typeof fetch);
    expect(result).toBe('not_claimed');
    expect(startOutbound).toHaveBeenCalledWith('row-1', 'owner-1');
    expect(request).not.toHaveBeenCalled();
  });

  it('records malformed URLs as preflight failures without network I/O', async () => {
    const finish = jest.fn(async () => true);
    const request = jest.fn();
    const malformed = { ...row, webhook_url: 'not-a-url' };
    const result = await dispatchAssessmentOutboxRow(malformed, 'owner-1', 'not-a-url', 'test-token', adapter(finish), request as typeof fetch);
    expect(result).toBe('denied');
    expect(finish).toHaveBeenCalledWith('row-1', 'owner-1', 'preflight_rejected', 'invalid_webhook_url');
    expect(request).not.toHaveBeenCalled();
  });
});
