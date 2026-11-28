import { dispatchFinePrintNurtureIfConsented } from '../finePrintNurtureDispatch';
import { emitN8nWebhook } from '../peopleService';
import { isPersonEligibleForMarketing } from '../marketingEligibility';
import { supabaseAdmin } from '../supabaseServerClient';

jest.mock('../peopleService', () => ({ emitN8nWebhook: jest.fn() }));
jest.mock('../marketingEligibility', () => ({ isPersonEligibleForMarketing: jest.fn() }));
jest.mock('../supabaseServerClient', () => ({ supabaseAdmin: { from: jest.fn() } }));

const basePayload = {
  personId: 'person-1',
  person: { id: 'person-1', email: 'member@example.test' },
  preferences: { productUpdates: false, nutritionInsights: false, programOffers: true, earlyAccess: false },
  event: { event_type: 'fine_print_signup' },
  context: {},
};

describe('admin fine-print marketing dispatch consent gate', () => {
  const emit = emitN8nWebhook as jest.MockedFunction<typeof emitN8nWebhook>;
  const eligible = isPersonEligibleForMarketing as jest.MockedFunction<typeof isPersonEligibleForMarketing>;
  const originalGate = process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED = 'true';
    eligible.mockResolvedValue(true);
    (supabaseAdmin.from as jest.Mock).mockImplementation((table: string) => {
      const query = {
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({
          data: table === 'email_preferences'
            ? { double_opt_in_confirmed_at: '2026-11-10T12:00:00Z', unsubscribe_all_at: null, program_offers: true }
            : { subscription_type: 'email_marketing', program_slug: null, is_active: true },
          error: null,
        }),
      };
      return query;
    });
    emit.mockImplementation(async (_payload, options) => options?.beforeSend ? options.beforeSend() : false);
  });

  afterAll(() => {
    if (originalGate === undefined) delete process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED;
    else process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED = originalGate;
  });

  it('denies the admin bypass while hosted n8n consent verification is unset', async () => {
    delete process.env.N8N_WAITLIST_CONSENT_ENFORCEMENT_VERIFIED;
    await expect(dispatchFinePrintNurtureIfConsented(basePayload)).resolves.toBe(false);
    expect(eligible).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('denies revocation or unconfirmed consent before and at the send boundary', async () => {
    eligible.mockResolvedValueOnce(false);
    await expect(dispatchFinePrintNurtureIfConsented(basePayload)).resolves.toBe(false);
    expect(emit).not.toHaveBeenCalled();

    eligible.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(dispatchFinePrintNurtureIfConsented(basePayload)).resolves.toBe(false);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('permits only verified current consent and forwards the confirmed topic state', async () => {
    eligible.mockResolvedValue(true);
    await expect(dispatchFinePrintNurtureIfConsented(basePayload)).resolves.toBe(true);
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'fine_print_signup',
      preferences: basePayload.preferences,
      subscriptions: [{ subscription_type: 'email_marketing', program_slug: null, is_active: true }],
      marketingConsent: {
        topic: 'programOffers',
        confirmed: true,
        confirmedAt: '2026-11-10T12:00:00Z',
      },
    }), expect.objectContaining({ beforeSend: expect.any(Function) }));
  });
});
