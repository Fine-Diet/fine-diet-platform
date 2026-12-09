import handler from '@/pages/api/assessments/email-capture';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { checkPublicAcquisitionRateLimit, isTrustedAcquisitionIngress, verifyTurnstileToken } from '@/lib/security/publicAcquisition';

jest.mock('@/lib/supabaseServerClient', () => ({ supabaseAdmin: { from: jest.fn(), rpc: jest.fn() } }));
jest.mock('@/lib/security/publicAcquisition', () => ({
  checkPublicAcquisitionRateLimit: jest.fn(),
  isTrustedAcquisitionIngress: jest.fn(),
  verifyTurnstileToken: jest.fn(),
}));

function response() {
  const value: any = {
    statusCode: 200,
    body: null,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
    setHeader() { return this; },
  };
  return value;
}

const request = {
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
};

describe('assessment email capture queue', () => {
  const rpc = supabaseAdmin.rpc as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    (isTrustedAcquisitionIngress as jest.Mock).mockReturnValue({ ok: true });
    (verifyTurnstileToken as jest.Mock).mockResolvedValue({ ok: true });
    (checkPublicAcquisitionRateLimit as jest.Mock).mockReturnValue({ allowed: true });
  });

  it('queues one server-owned row through the atomic bind', async () => {
    rpc.mockResolvedValue({ data: 'queued', error: null });
    const fetchSpy = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('provider must not be called'));
    const res = response();
    await handler(request as any, res);
    expect(res.statusCode).toBe(200);
    expect(rpc).toHaveBeenCalledWith('enqueue_server_owned_assessment_results', expect.objectContaining({
      p_submission_id: '33333333-3333-4333-8333-333333333333',
      p_email: 'person@example.com',
      p_payload: expect.objectContaining({ kind: 'assessment_results_ready', email: 'person@example.com' }),
    }));
    expect(JSON.stringify(rpc.mock.calls)).not.toMatch(/answers|score_map|primary_avatar/);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('returns conflict without a second queue write', async () => {
    rpc.mockResolvedValue({ data: 'conflict', error: null });
    const res = response();
    await handler(request as any, res);
    expect(res.statusCode).toBe(409);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('treats a duplicate as success and does not describe a new receipt', async () => {
    rpc.mockResolvedValue({ data: 'duplicate', error: null });
    const res = response();
    await handler(request as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ success: true });
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
