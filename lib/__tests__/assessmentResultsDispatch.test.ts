import { dispatchAssessmentResultsRow, type AssessmentResultsAdapter, type AssessmentResultsRow } from '../assessmentResultsDispatch';
import { ASSESSMENT_RESULTS_TARGET, SERVER_OWNED_ASSESSMENT_WEBHOOK } from '../serverOwnedEmail';

const row: AssessmentResultsRow = {
  id: '11111111-1111-4111-8111-111111111111',
  target: ASSESSMENT_RESULTS_TARGET,
  webhook_url: SERVER_OWNED_ASSESSMENT_WEBHOOK,
  payload: {
    email: 'person@example.com',
    subject: 'Your Gut Check results are ready',
    text: 'Your requested Gut Check results are ready.\n\nThis message does not include your results.',
  },
};

function adapter(overrides: Partial<AssessmentResultsAdapter> = {}): AssessmentResultsAdapter {
  return {
    claim: async () => [row],
    markSending: async () => true,
    markSent: async () => true,
    markFailed: async () => true,
    markSuppressed: async () => true,
    suppressionFor: async () => 'send',
    ...overrides,
  };
}

describe('dispatchAssessmentResultsRow', () => {
  const prior = process.env.RESEND_API_KEY;
  beforeEach(() => { process.env.RESEND_API_KEY = 'test-key'; });
  afterAll(() => { process.env.RESEND_API_KEY = prior; });

  it('sends one idempotent provider request and stores the receipt', async () => {
    const markSent = jest.fn(async () => true);
    const request = jest.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body).toEqual({
        from: 'Fine Diet <hi@myfinediet.com>',
        reply_to: 'hi@myfinediet.com',
        to: 'person@example.com',
        subject: row.payload?.subject,
        text: row.payload?.text,
        tags: [{ name: 'email_kind', value: 'assessment_results_ready' }],
      });
      expect(JSON.stringify(body)).not.toMatch(/answers|score|avatar/i);
      expect(new Headers(init?.headers).get('Idempotency-Key')).toBe(`assessment-results/${row.id}`);
      return new Response(JSON.stringify({ id: 're_msg_1' }), { status: 200 });
    });
    const result = await dispatchAssessmentResultsRow(row, adapter({ markSent }), request as typeof fetch);
    expect(result).toBe('sent');
    expect(request).toHaveBeenCalledTimes(1);
    expect(markSent).toHaveBeenCalledWith(row, 're_msg_1');
  });

  it('does not call the provider when suppression denies the recipient', async () => {
    const request = jest.fn();
    const markSuppressed = jest.fn(async () => true);
    const markSending = jest.fn(async () => true);
    const result = await dispatchAssessmentResultsRow(row, adapter({
      suppressionFor: async () => 'suppressed', markSuppressed, markSending,
    }), request as typeof fetch);
    expect(result).toBe('suppressed');
    expect(request).not.toHaveBeenCalled();
    expect(markSending).not.toHaveBeenCalled();
  });

  it('denies a missing provider key and a missing dispatch control signal before network I/O', async () => {
    delete process.env.RESEND_API_KEY;
    const request = jest.fn();
    const markFailed = jest.fn(async () => true);
    const result = await dispatchAssessmentResultsRow(row, adapter({ markFailed }), request as typeof fetch);
    expect(result).toBe('rejected');
    expect(markFailed).toHaveBeenCalledWith(row, 'provider_not_configured');
    expect(request).not.toHaveBeenCalled();
  });

  it('does not send when the lease marker is not confirmed', async () => {
    const request = jest.fn();
    const result = await dispatchAssessmentResultsRow(row, adapter({ markSending: async () => false }), request as typeof fetch);
    expect(result).toBe('not_claimed');
    expect(request).not.toHaveBeenCalled();
  });

  it('records transport uncertainty once and does not retry', async () => {
    const request = jest.fn(async () => { throw new Error('socket hang up'); });
    const markFailed = jest.fn(async () => true);
    const result = await dispatchAssessmentResultsRow(row, adapter({ markFailed }), request as typeof fetch);
    expect(result).toBe('reconcile_required');
    expect(request).toHaveBeenCalledTimes(1);
    expect(markFailed).toHaveBeenCalledWith(row, 'transport_unknown');
  });

  it('rejects a provider response that has no receipt id', async () => {
    const request = jest.fn(async () => new Response('{}', { status: 200 }));
    const markSent = jest.fn(async () => true);
    const markFailed = jest.fn(async () => true);
    const result = await dispatchAssessmentResultsRow(row, adapter({ markSent, markFailed }), request as typeof fetch);
    expect(result).toBe('reconcile_required');
    expect(markSent).not.toHaveBeenCalled();
    expect(markFailed).toHaveBeenCalledWith(row, 'transport_unknown');
  });

  it('rejects a legacy or wrong-target row before provider I/O', async () => {
    const request = jest.fn();
    const markFailed = jest.fn(async () => true);
    const legacy = { ...row, target: 'n8n_email_capture' };
    const result = await dispatchAssessmentResultsRow(legacy, adapter({ markFailed }), request as typeof fetch);
    expect(result).toBe('rejected');
    expect(request).not.toHaveBeenCalled();
    expect(markFailed).toHaveBeenCalledWith(legacy, 'dispatch_denied');
  });
});
