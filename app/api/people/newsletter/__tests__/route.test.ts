import { NextRequest } from 'next/server';
import { POST } from '../route';
import { upsertPerson } from '@/lib/peopleService';
import { beginEmailConsent } from '@/lib/emailConsentService';
import { checkPublicAcquisitionRateLimit, isTrustedAcquisitionIngress, verifyTurnstileToken } from '@/lib/security/publicAcquisition';

jest.mock('@/lib/peopleService', () => ({ upsertPerson: jest.fn() }));
jest.mock('@/lib/emailConsentService', () => ({ beginEmailConsent: jest.fn() }));
jest.mock('@/lib/security/publicAcquisition', () => ({
  checkPublicAcquisitionRateLimit: jest.fn(),
  isTrustedAcquisitionIngress: jest.fn(),
  readBoundedJson: async (request: Request) => ({ ok: true, value: await request.json() }),
  verifyTurnstileToken: jest.fn(),
}));

function request(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/people/newsletter', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

describe('POST /api/people/newsletter', () => {
  const savePerson = upsertPerson as jest.Mock;
  const begin = beginEmailConsent as jest.Mock;
  const ingress = isTrustedAcquisitionIngress as jest.Mock;
  const turnstile = verifyTurnstileToken as jest.Mock;
  const limit = checkPublicAcquisitionRateLimit as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    ingress.mockReturnValue({ ok: true });
    turnstile.mockResolvedValue({ ok: true });
    limit.mockReturnValue({ allowed: true });
    savePerson.mockResolvedValue({ id: 'person-1', email: 'person@example.com' });
    begin.mockResolvedValue({ queued: true });
  });

  it('rejects missing explicit consent and topics before persistence', async () => {
    const response = await POST(request({ email: 'person@example.com', consentAccepted: false, turnstileToken: 'token' }));
    expect(response.status).toBe(400);
    expect(savePerson).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
  });

  it('limits before Siteverify and stores only pending consent after valid proof', async () => {
    const response = await POST(request({
      email: 'person@example.com', consentAccepted: true, turnstileToken: 'token',
      preferences: { productUpdates: false, nutritionInsights: true, programOffers: false, earlyAccess: false },
    }));
    expect(response.status).toBe(200);
    expect(limit.mock.invocationCallOrder[0]).toBeLessThan(turnstile.mock.invocationCallOrder[0]);
    expect(begin).toHaveBeenCalledWith(expect.objectContaining({
      personId: 'person-1', preferences: expect.objectContaining({ nutritionInsights: true }),
    }));
  });

  it('fails closed when the trusted edge secret is missing in production', async () => {
    ingress.mockReturnValue({ ok: false, reason: 'not_configured' });
    const response = await POST(request({ email: 'person@example.com' }));
    expect(response.status).toBe(503);
    expect(savePerson).not.toHaveBeenCalled();
  });
});
