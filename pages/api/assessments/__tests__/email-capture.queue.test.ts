import handler from '../email-capture';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { checkPublicAcquisitionRateLimit, isTrustedAcquisitionIngress, verifyTurnstileToken } from '@/lib/security/publicAcquisition';

jest.mock('@/lib/supabaseServerClient', () => ({ supabaseAdmin: { from: jest.fn() } }));
jest.mock('@/lib/security/publicAcquisition', () => ({
  checkPublicAcquisitionRateLimit: jest.fn(),
  isTrustedAcquisitionIngress: jest.fn(),
  verifyTurnstileToken: jest.fn(),
}));

function query(result: unknown) {
  const q: Record<string, unknown> = {};
  const chain = () => q;
  q.select = jest.fn(chain);
  q.eq = jest.fn(chain);
  q.order = jest.fn(chain);
  q.limit = jest.fn(chain);
  q.update = jest.fn(chain);
  q.insert = jest.fn(chain);
  q.single = jest.fn(async () => result);
  q.maybeSingle = jest.fn(async () => result);
  q.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
  return q;
}

describe('assessment email capture queue', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (isTrustedAcquisitionIngress as jest.Mock).mockReturnValue({ ok: true });
    (verifyTurnstileToken as jest.Mock).mockResolvedValue({ ok: true });
    (checkPublicAcquisitionRateLimit as jest.Mock).mockReturnValue({ allowed: true });
  });

  it('queues one server-owned row and does not call a provider', async () => {
    const inserted: unknown[] = [];
    (supabaseAdmin.from as jest.Mock).mockImplementation((table: string) => {
      if (table === 'assessment_submissions') {
        return query({
          data: {
            metadata: {},
            session_id: 'session-1',
            assessment_type: 'gut-check',
            assessment_version: 1,
            user_id: null,
          },
          error: null,
        });
      }
      const outbox = query({ error: null });
      (outbox.insert as jest.Mock).mockImplementation((value: unknown) => {
        inserted.push(value);
        return outbox;
      });
      return outbox;
    });
    const fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('provider must not be called'));
    const response: any = {
      statusCode: 200,
      body: null,
      status(code: number) { this.statusCode = code; return this; },
      json(body: unknown) { this.body = body; return this; },
      setHeader() { return this; },
    };
    await handler({
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: {
        sessionId: 'session-1',
        assessmentType: 'gut-check',
        assessmentVersion: 1,
        email: 'Person@Example.com',
        submissionId: '33333333-3333-4333-8333-333333333333',
        turnstileToken: 'token',
      },
    } as any, response);
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ success: true });
    expect(inserted).toEqual([expect.objectContaining({
      target: 'resend_assessment_results',
      status: 'pending',
      webhook_url: 'https://outbound.invalid/assessment-results-ready',
    })]);
    expect(JSON.stringify(inserted)).not.toMatch(/answers|score_map|primary_avatar/);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('rejects a conflicting recipient without writing a new outbox row', async () => {
    const submission = query({
      data: { metadata: {}, session_id: 'session-1', assessment_type: 'gut-check', assessment_version: 1, user_id: null, email: 'other@example.com' },
      error: null,
    });
    const inserted: unknown[] = [];
    (supabaseAdmin.from as jest.Mock).mockImplementation((table: string) => {
      if (table === 'assessment_submissions') return submission;
      const outbox = query({ error: null });
      (outbox.insert as jest.Mock).mockImplementation((value: unknown) => { inserted.push(value); return outbox; });
      return outbox;
    });
    const response = makeResponse();
    await handler(captureRequest('person@example.com'), response);
    expect(response.statusCode).toBe(409);
    expect(submission.update).not.toHaveBeenCalled();
    expect(inserted).toHaveLength(0);
  });

  it('keeps an existing receipt when the same recipient requests again', async () => {
    const updates: unknown[] = [];
    (supabaseAdmin.from as jest.Mock).mockImplementation((table: string) => {
      if (table === 'assessment_submissions') {
        return query({
          data: { metadata: {}, session_id: 'session-1', assessment_type: 'gut-check', assessment_version: 1, user_id: null, email: 'person@example.com' },
          error: null,
        });
      }
      const outbox = query({
        data: { status: 'sent', payload: { email: 'person@example.com' }, provider_message_id: 're_msg_1' },
        error: null,
      });
      (outbox.update as jest.Mock).mockImplementation((value: unknown) => { updates.push(value); return outbox; });
      return outbox;
    });
    const response = makeResponse();
    await handler(captureRequest('person@example.com'), response);
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ success: true });
    expect(updates).toHaveLength(0);
  });
});

function makeResponse() {
  const response: any = {
    statusCode: 200,
    body: null,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
    setHeader() { return this; },
  };
  return response;
}

function captureRequest(email: string) {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: {
      sessionId: 'session-1', assessmentType: 'gut-check', assessmentVersion: 1,
      email, submissionId: '33333333-3333-4333-8333-333333333333', turnstileToken: 'token',
    },
  } as any;
}
