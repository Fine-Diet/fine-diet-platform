import fs from 'fs';
import path from 'path';
import { dispatchWaitlistN8nIfConsented } from '../emailWaitlistDispatch';
import { emitN8nWebhook } from '../peopleService';
import { isPersonEligibleForMarketing } from '../marketingEligibility';
import { supabaseAdmin } from '../supabaseServerClient';

jest.mock('../peopleService', () => ({ emitN8nWebhook: jest.fn() }));
jest.mock('../marketingEligibility', () => ({ isPersonEligibleForMarketing: jest.fn() }));
jest.mock('../supabaseServerClient', () => ({ supabaseAdmin: { from: jest.fn() } }));

const payload = {
  personId: 'person-1',
  person: { id: 'person-1', email: 'person@example.com' },
  subscription: { subscription_type: 'program_waitlist' },
  event: { event_type: 'waitlist_join' },
  context: {},
};

describe('waitlist n8n marketing boundary', () => {
  const from = supabaseAdmin.from as jest.Mock;
  const eligible = isPersonEligibleForMarketing as jest.Mock;
  const emit = emitN8nWebhook as jest.Mock;
  const originalGate = process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED;
    emit.mockImplementation(async (_payload: unknown, options?: { beforeSend?: () => Promise<boolean> }) => {
      if (options?.beforeSend && !await options.beforeSend()) return false;
      return true;
    });
  });
  afterAll(() => {
    if (originalGate === undefined) delete process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED;
    else process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED = originalGate;
  });

  it('fails closed until the hosted workflow final-send consent gate is verified', async () => {
    eligible.mockResolvedValue(true);
    await expect(dispatchWaitlistN8nIfConsented(payload)).resolves.toEqual({
      dispatched: false, reason: 'hosted_consent_gate_unverified',
    });
    expect(eligible).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('does not send an address to n8n when DOI/topic eligibility is false', async () => {
    process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED = 'true';
    eligible.mockResolvedValue(false);
    await expect(dispatchWaitlistN8nIfConsented(payload)).resolves.toEqual({ dispatched: false, reason: 'not_eligible' });
    expect(from).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('fails closed when consent persistence cannot be re-read', async () => {
    process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED = 'true';
    eligible.mockResolvedValue(true);
    from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'offline' } }) }) }) });
    await expect(dispatchWaitlistN8nIfConsented(payload)).resolves.toEqual({ dispatched: false, reason: 'state_unavailable' });
    expect(emit).not.toHaveBeenCalled();
  });

  it('dispatches only with current confirmed programOffers evidence', async () => {
    process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED = 'true';
    eligible.mockResolvedValue(true);
    from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: async () => ({
      data: { double_opt_in_confirmed_at: '2026-11-08T00:00:00.000Z', program_offers: true, unsubscribe_all_at: null },
      error: null,
    }) }) }) });
    await expect(dispatchWaitlistN8nIfConsented(payload)).resolves.toEqual({ dispatched: true });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'waitlist_join',
      person: payload.person,
      marketingConsent: { topic: 'programOffers', confirmed: true, confirmedAt: '2026-11-08T00:00:00.000Z' },
    }), expect.objectContaining({ beforeSend: expect.any(Function) }));
    expect(eligible).toHaveBeenCalledTimes(2);
  });

  it('does not emit when consent is revoked before the final delivery check', async () => {
    process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED = 'true';
    eligible.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: async () => ({
      data: { double_opt_in_confirmed_at: '2026-11-08T00:00:00.000Z', program_offers: true, unsubscribe_all_at: null },
      error: null,
    }) }) }) });

    await expect(dispatchWaitlistN8nIfConsented(payload)).resolves.toEqual({ dispatched: false, reason: 'state_unavailable' });
    expect(emit).toHaveBeenCalledTimes(1);
    await expect(emit.mock.results[0].value).resolves.toBe(false);
  });

  it('routes both public waitlist endpoints through the shared consent gate', () => {
    const root = process.cwd();
    for (const route of ['app/api/people/waitlist/route.ts', 'app/api/waitlist/route.ts']) {
      const source = fs.readFileSync(path.join(root, route), 'utf8');
      expect(source).toContain('dispatchWaitlistN8nIfConsented');
      expect(source).not.toContain('emitN8nWebhook({');
    }
  });
});
