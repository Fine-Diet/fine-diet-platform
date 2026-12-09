import handler from '@/pages/api/assessments/email-capture';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { checkPublicAcquisitionRateLimit, isTrustedAcquisitionIngress, verifyTurnstileToken } from '@/lib/security/publicAcquisition';

jest.mock('@/lib/supabaseServerClient', () => ({ supabaseAdmin: { from: jest.fn() } }));
jest.mock('@/lib/security/publicAcquisition', () => ({
  checkPublicAcquisitionRateLimit: jest.fn(),
  isTrustedAcquisitionIngress: jest.fn(),
  verifyTurnstileToken: jest.fn(),
}));

function makeResponse() {
  const response: any = { statusCode: 200, body: null, headers: {} };
  response.status = jest.fn((status: number) => { response.statusCode = status; return response; });
  response.json = jest.fn((body: unknown) => { response.body = body; return response; });
  response.setHeader = jest.fn((name: string, value: string) => { response.headers[name] = value; return response; });
  return response;
}

const request = {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'cf-connecting-ip': '192.0.2.7', 'x-fd-edge-auth': 'edge-secret' },
  body: { sessionId: 'session-1', assessmentType: 'gut-check', assessmentVersion: 1, email: 'person@example.com', turnstileToken: 'token' },
};

describe('assessment email capture security boundary', () => {
  const ingress = isTrustedAcquisitionIngress as jest.Mock;
  const turnstile = verifyTurnstileToken as jest.Mock;
  const rateLimit = checkPublicAcquisitionRateLimit as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    ingress.mockReturnValue({ ok: true });
    turnstile.mockResolvedValue({ ok: true });
    rateLimit.mockReturnValue({ allowed: true });
  });

  it('rejects direct-origin requests before rate limit or database access', async () => {
    ingress.mockReturnValue({ ok: false, reason: 'not_configured' });
    const response = makeResponse();
    await handler(request as any, response as any);
    expect(response.statusCode).toBe(503);
    expect(rateLimit).not.toHaveBeenCalled();
    expect(turnstile).not.toHaveBeenCalled();
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
  });

  it('applies rate limiting before Siteverify and fails closed on challenge outage', async () => {
    turnstile.mockResolvedValue({ ok: false, reason: 'unavailable' });
    const response = makeResponse();
    await handler(request as any, response as any);
    expect(response.statusCode).toBe(503);
    expect(rateLimit.mock.invocationCallOrder[0]).toBeLessThan(turnstile.mock.invocationCallOrder[0]);
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
  });
});
