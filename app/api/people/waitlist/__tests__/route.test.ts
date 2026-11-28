import { NextRequest } from 'next/server';
import { POST } from '../route';
import { upsertPerson, ensureSubscription, logEvent } from '@/lib/peopleService';
import { beginEmailConsent } from '@/lib/emailConsentService';
import { queueWaitlistSmsConfirmation, recordSmsConsentChange } from '@/lib/communications/communicationService';
import { dispatchWaitlistN8nIfConsented } from '@/lib/emailWaitlistDispatch';
import { checkPublicAcquisitionRateLimit, isTrustedAcquisitionIngress, verifyTurnstileToken } from '@/lib/security/publicAcquisition';

jest.mock('@/lib/peopleService', () => ({ upsertPerson: jest.fn(), ensureSubscription: jest.fn(), logEvent: jest.fn() }));
jest.mock('@/lib/emailConsentService', () => ({ beginEmailConsent: jest.fn() }));
jest.mock('@/lib/communications/communicationService', () => ({ queueWaitlistSmsConfirmation: jest.fn(), recordSmsConsentChange: jest.fn() }));
jest.mock('@/lib/emailWaitlistDispatch', () => ({ dispatchWaitlistN8nIfConsented: jest.fn() }));
jest.mock('@/lib/security/publicAcquisition', () => ({
  checkPublicAcquisitionRateLimit: jest.fn(), isTrustedAcquisitionIngress: jest.fn(),
  readBoundedJson: async (request: Request) => ({ ok: true, value: await request.json() }),
  verifyTurnstileToken: jest.fn(),
}));

function request(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/people/waitlist', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

describe('POST /api/people/waitlist', () => {
  const upsert = upsertPerson as jest.Mock;
  const begin = beginEmailConsent as jest.Mock;
  const dispatch = dispatchWaitlistN8nIfConsented as jest.Mock;
  const ingress = isTrustedAcquisitionIngress as jest.Mock;
  const turnstile = verifyTurnstileToken as jest.Mock;
  const limit = checkPublicAcquisitionRateLimit as jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    ingress.mockReturnValue({ ok: true });
    turnstile.mockResolvedValue({ ok: true });
    limit.mockReturnValue({ allowed: true });
    upsert.mockResolvedValue({ id: 'person-1', email: 'person@example.com', phone: null, first_name: null, last_name: null, status: 'waitlist', preferred_contact_channel: null, sms_marketing_opt_in: false });
    begin.mockResolvedValue({ queued: true });
    dispatch.mockResolvedValue({ dispatched: false, reason: 'not_eligible' });
    (ensureSubscription as jest.Mock).mockResolvedValue(undefined);
    (logEvent as jest.Mock).mockResolvedValue(undefined);
    (queueWaitlistSmsConfirmation as jest.Mock).mockResolvedValue(null);
    (recordSmsConsentChange as jest.Mock).mockResolvedValue(undefined);
  });

  it('sends the waitlist address through only the consent-gated dispatcher', async () => {
    const response = await POST(request({ email: 'person@example.com', turnstileToken: 'token' }));
    expect(response.status).toBe(200);
    expect(begin).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      personId: 'person-1', person: expect.objectContaining({ email: 'person@example.com' }),
    }));
  });

  it('records optional marketing choices as pending and reports whether DOI queued', async () => {
    begin.mockResolvedValue({ queued: false });
    const response = await POST(request({
      email: 'person@example.com', turnstileToken: 'token',
      marketingSignup: { consentAccepted: true, preferences: { programOffers: true } },
    }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ confirmationRequired: false });
    expect(begin).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('denies direct-origin calls when the edge secret is not configured', async () => {
    ingress.mockReturnValue({ ok: false, reason: 'not_configured' });
    const response = await POST(request({ email: 'person@example.com' }));
    expect(response.status).toBe(503);
    expect(upsert).not.toHaveBeenCalled();
  });
});
