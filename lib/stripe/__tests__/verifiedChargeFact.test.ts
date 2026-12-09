import {
  confirmedInvoiceTrial, insertVerifiedChargeFact, internalLedgerRef, invoiceCheckoutSession, planSubscriptionInvoiceCharge,
  provenCheckoutCharge, verifiedChargeFact, verifiedChargeLedgerEnabled,
} from '@/lib/stripe/verifiedChargeLedger';

const mockAccount = jest.fn();
const mockPool = jest.fn();
jest.mock('@/lib/stripe/stripeServer', () => ({ stripe: { accounts: { retrieve: mockAccount } } }));
jest.mock('pg', () => ({ Pool: function Pool(...args: unknown[]) { return mockPool(...args); } }));

const captured = {
  id: 'ch_test_captured',
  status: 'succeeded',
  captured: true,
  paid: true,
  amount: 2499,
  amount_captured: 2499,
  currency: 'usd',
  livemode: false,
  created: 1_700_000_000,
};

describe('verified charge facts', () => {
  test('keeps a captured succeeded usd charge', () => {
    expect(verifiedChargeFact(captured, false, 'cs_test_session')).toMatchObject({
      id: 'ch_test_captured',
      checkoutSessionId: 'cs_test_session',
      amountCents: 2499,
    });
  });

  test('drops trials, uncaptured charges, zero amounts, and non-usd charges', () => {
    expect(verifiedChargeFact({ ...captured, captured: false }, false, null)).toBeNull();
    expect(verifiedChargeFact({ ...captured, paid: false }, false, null)).toBeNull();
    expect(verifiedChargeFact({ ...captured, status: 'pending' }, false, null)).toBeNull();
    expect(verifiedChargeFact({ ...captured, amount_captured: 0 }, false, null)).toBeNull();
    expect(verifiedChargeFact({ ...captured, currency: 'eur' }, false, null)).toBeNull();
    expect(verifiedChargeFact({ ...captured, id: 'synthetic_ch_fixture' }, false, null)).toBeNull();
  });

  test('refuses a live charge on a test deployment', () => {
    expect(() => verifiedChargeFact({ ...captured, livemode: true }, false, null)).toThrow(/livemode/);
  });

  test('keeps a partial capture as the captured cents', () => {
    expect(verifiedChargeFact({ ...captured, amount: 2499, amount_captured: 1200 }, false, 'cs_test_session')).toMatchObject({
      amountCents: 1200,
      checkoutSessionId: 'cs_test_session',
    });
  });

  test('records an acquisition only when the checkout session is proven', () => {
    expect(provenCheckoutCharge(captured, false, 'cs_test_session')?.checkoutSessionId).toBe('cs_test_session');
    expect(provenCheckoutCharge(captured, false, null)).toBeNull();
    expect(provenCheckoutCharge({ ...captured, captured: false }, false, 'cs_test_session')).toBeNull();
  });
});

describe('verified charge ledger gate', () => {
  const staging = {
    FD_VERIFIED_CHARGE_LEDGER: 'on',
    NODE_ENV: 'development',
    COMMERCIAL_PERSISTENCE: 'fine_diet',
    NEXT_PUBLIC_SUPABASE_URL: 'https://kifelefcrypszqmelokc.supabase.co',
  };

  test('stays off unless a server explicitly opts in', () => {
    expect(verifiedChargeLedgerEnabled(false, { NODE_ENV: 'test' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { NODE_ENV: 'production', FD_VERIFIED_CHARGE_LEDGER: 'on' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { NODE_ENV: 'test', VERCEL_ENV: 'production', FD_VERIFIED_CHARGE_LEDGER: 'on' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(true, staging)).toBe(false);
  });

  test('allows only the named staging preview or a disposable local test', () => {
    const hosted = {
      ...staging,
      NODE_ENV: 'production',
      VERCEL_ENV: 'preview',
      VERCEL_PROJECT_ID: 'prj_F2jPUL8H0Z42nskzha5Rbvma7pC7',
      VERCEL_URL: 'fine-diet-traffic-conversion-v1-preview1-fine-diet.vercel.app',
      STRIPE_ACCOUNT_ID: 'acct_1T1s86ARcbgSDadA',
      STRIPE_SECRET_KEY: 'sk_test_fixture_not_a_secret',
      Host: 'myfinediet.com',
    };
    expect(verifiedChargeLedgerEnabled(false, staging)).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, hosted)).toBe(true);
    expect(verifiedChargeLedgerEnabled(false, { ...hosted, VERCEL_ENV: 'production' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { ...hosted, VERCEL_PROJECT_ID: 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { ...hosted, VERCEL_PROJECT_ID: 'prj_dhm3g8xGGRQaPbpcgQmQwnSe7qU2' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { ...hosted, VERCEL_PROJECT_ID: '' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { ...hosted, VERCEL_URL: 'myfinediet.com' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { ...hosted, VERCEL_URL: 'fine-diet-platform.vercel.app' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { ...hosted, VERCEL_URL: '' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { ...hosted, STRIPE_ACCOUNT_ID: 'acct_1UXS1WPXTq5u2TLw' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { ...hosted, STRIPE_ACCOUNT_ID: '' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { ...hosted, STRIPE_SECRET_KEY: 'sk_live_fixture_not_a_secret' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { ...hosted, NEXT_PUBLIC_SUPABASE_URL: 'https://tssvlflebugqhtogqdfs.supabase.co' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { FD_VERIFIED_CHARGE_LEDGER: 'on', NODE_ENV: 'test' })).toBe(true);
    expect(verifiedChargeLedgerEnabled(false, { FD_VERIFIED_CHARGE_LEDGER: 'on', NODE_ENV: 'development' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { FD_VERIFIED_CHARGE_LEDGER: 'on', Host: 'myfinediet.com' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, {
      ...staging,
      NEXT_PUBLIC_SUPABASE_URL: 'https://tssvlflebugqhtogqdfs.supabase.co',
    })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, { ...staging, NEXT_PUBLIC_SUPABASE_URL: '' })).toBe(false);
    expect(verifiedChargeLedgerEnabled(false, {
      ...staging,
      NEXT_PUBLIC_SUPABASE_URL: 'https://not-a-fine-diet-project.supabase.co',
    })).toBe(false);
  });
});

describe('subscription invoice lineage', () => {
  const created = 1_700_000_000;
  const paidIntent = { status: 'paid', type: 'payment_intent', paymentIntentId: 'pi_test_invoice', chargeId: null };
  const clear = { unproven: false, capturedCreated: [] as number[], trialInvoiceCreated: [] as number[] };
  const plan = (overrides: Partial<Parameters<typeof planSubscriptionInvoiceCharge>[0]>) => planSubscriptionInvoiceCharge({
    billingReason: 'subscription_create',
    chargeCreated: created,
    paymentsComplete: true,
    payments: [paidIntent],
    history: 'complete',
    earlier: clear,
    excluded: false,
    ...overrides,
  });

  test('the earliest captured charge is the first payment even when a later invoice already exists', () => {
    expect(plan({})).toMatchObject({ outcome: 'store', role: 'subscription_initial', paymentIntentId: 'pi_test_invoice' });
    expect(plan({
      billingReason: 'subscription_cycle',
      earlier: { ...clear, trialInvoiceCreated: [created - 10], capturedCreated: [created + 86_400] },
    })).toMatchObject({ outcome: 'store', role: 'subscription_first_after_trial' });
    expect(plan({
      billingReason: 'subscription_cycle',
      earlier: { ...clear, capturedCreated: [created - 86_400] },
    })).toMatchObject({ outcome: 'store', role: 'subscription_renewal' });
    expect(plan({ billingReason: 'subscription_cycle' })).toMatchObject({ outcome: 'ready', reason: 'ineligible' });
    expect(invoiceCheckoutSession('subscription_initial', 'cs_test_session')).toBe('cs_test_session');
    expect(invoiceCheckoutSession('subscription_first_after_trial', 'cs_test_session')).toBe('cs_test_session');
    expect(invoiceCheckoutSession('subscription_renewal', 'cs_test_session')).toBeNull();
    expect(invoiceCheckoutSession('subscription_initial', null)).toBeNull();
  });

  test('temporary gaps stay retryable, and a bounded or excluded history does not', () => {
    expect(plan({ paymentsComplete: false }).outcome).toBe('retry');
    expect(plan({ earlier: { ...clear, unproven: true } }).outcome).toBe('retry');
    expect(plan({ chargeCreated: 0 }).outcome).toBe('retry');
    expect(plan({ history: 'bounded' })).toMatchObject({ outcome: 'ready', reason: 'history_bounded' });
    expect(plan({ history: 'excluded' })).toMatchObject({ outcome: 'ready', reason: 'history_excluded' });
  });

  test('a trial, a manual invoice, ambiguous payments, and a create after captured cash are not guessed', () => {
    expect(plan({ payments: [] })).toMatchObject({ outcome: 'ready', reason: 'ineligible' });
    expect(plan({ billingReason: 'manual' })).toMatchObject({ outcome: 'ready', reason: 'ineligible' });
    expect(plan({ billingReason: 'subscription' })).toMatchObject({ outcome: 'ready', reason: 'ineligible' });
    expect(plan({ excluded: true })).toMatchObject({ outcome: 'ready', reason: 'ineligible' });
    expect(plan({
      payments: [paidIntent, { ...paidIntent, paymentIntentId: 'pi_test_other' }],
    })).toMatchObject({ outcome: 'ready', reason: 'ambiguous' });
    expect(plan({
      earlier: { ...clear, capturedCreated: [created - 10] },
    })).toMatchObject({ outcome: 'ready', reason: 'conflict' });
    expect(plan({
      earlier: { ...clear, capturedCreated: [created] },
    })).toMatchObject({ outcome: 'ready', reason: 'ambiguous' });
    expect(plan({
      payments: [{ status: 'paid', type: 'charge', paymentIntentId: null, chargeId: 'ch_test_legacy' }],
    })).toMatchObject({ outcome: 'store', role: 'subscription_initial', chargeId: 'ch_test_legacy', paymentIntentId: null });
  });

  test('the operator reference does not repeat the provider event id', () => {
    const ref = internalLedgerRef('evt_test_fixture_only');
    expect(ref).toMatch(/^[0-9a-f]{12}$/);
    expect(ref).not.toContain('evt_');
    expect(internalLedgerRef('evt_test_fixture_only')).toBe(ref);
  });
});

describe('production verified-charge gate', () => {
  const env = {
    FD_VERIFIED_CHARGE_LEDGER: 'on',
    VERCEL_ENV: 'production',
    VERCEL_TARGET_ENV: 'production',
    VERCEL_PROJECT_ID: 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I',
    VERCEL_URL: 'fine-diet-platform-build42-fine-diet.vercel.app',
    STRIPE_ATOMIC_FULFILLMENT: '1',
    STRIPE_ACCOUNT_ID: 'acct_1T1s7CAYq7P6MYjH',
    STRIPE_SECRET_KEY: 'rk_live_fixture_only',
    NEXT_PUBLIC_SUPABASE_URL: 'https://tssvlflebugqhtogqdfs.supabase.co',
    SUPABASE_DB_URL: 'postgresql://commercial_runtime.tssvlflebugqhtogqdfs:fixture@aws-1-us-east-2.pooler.supabase.com:6543/postgres?sslmode=verify-full',
  };

  test('requires the exact live identity, restricted pooler and both flags', () => {
    expect(verifiedChargeLedgerEnabled(true, env)).toBe(true);
    expect(verifiedChargeLedgerEnabled(false, env)).toBe(false);
    for (const key of Object.keys(env).filter(key => key !== 'VERCEL_TARGET_ENV')) {
      expect(verifiedChargeLedgerEnabled(true, { ...env, [key]: undefined })).toBe(false);
    }
    for (const overrides of [
      { VERCEL_ENV: 'preview' }, { VERCEL_TARGET_ENV: 'preview' },
      { VERCEL_PROJECT_ID: 'prj_F2jPUL8H0Z42nskzha5Rbvma7pC7' },
      { VERCEL_URL: 'fine-diet-platform.vercel.app' },
      { STRIPE_ACCOUNT_ID: 'acct_1T1s86ARcbgSDadA' },
      { STRIPE_SECRET_KEY: 'sk_test_fixture_only' },
      { STRIPE_ATOMIC_FULFILLMENT: '0' },
      { NEXT_PUBLIC_SUPABASE_URL: 'https://kifelefcrypszqmelokc.supabase.co' },
      { SUPABASE_DB_URL: env.SUPABASE_DB_URL.replace('tssvlflebugqhtogqdfs', 'kifelefcrypszqmelokc') },
      { SUPABASE_DB_URL: env.SUPABASE_DB_URL.replace('commercial_runtime.', 'postgres.') },
      { SUPABASE_DB_URL: env.SUPABASE_DB_URL.replace('verify-full', 'require') },
      { SUPABASE_DB_URL: 'postgresql://commercial_runtime:fixture@db.tssvlflebugqhtogqdfs.supabase.co:5432/postgres?sslmode=verify-full' },
    ]) expect(verifiedChargeLedgerEnabled(true, { ...env, ...overrides })).toBe(false);
  });

  test('checks the credential account before opening a verified TLS pool', async () => {
    const replacement = jest.replaceProperty(process, 'env', { ...process.env, ...env });
    const fact = { id: 'ch_fixture', checkoutSessionId: 'cs_fixture', amountCents: 125, occurredAt: '2025-03-22T14:59:59Z' };
    const query = jest.fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({});
    const release = jest.fn();
    mockPool.mockImplementation(() => ({ connect: async () => ({ query, release }) }));
    try {
      mockAccount.mockResolvedValueOnce({ id: 'acct_other' });
      await expect(insertVerifiedChargeFact(fact, true, 'subscription_initial')).rejects.toThrow('Stripe credential account mismatch');
      expect(mockPool).not.toHaveBeenCalled();

      mockAccount.mockResolvedValueOnce({ id: env.STRIPE_ACCOUNT_ID });
      await expect(insertVerifiedChargeFact(fact, true, 'subscription_initial')).resolves.toBe('inserted');
      expect(mockPool).toHaveBeenCalledWith(expect.objectContaining({
        user: 'commercial_runtime.tssvlflebugqhtogqdfs',
        ssl: expect.objectContaining({ rejectUnauthorized: true, servername: 'aws-1-us-east-2.pooler.supabase.com', ca: expect.any(String) }),
      }));
      expect(query).toHaveBeenLastCalledWith('COMMIT');
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      replacement.restore();
    }
  });

  test('requires provider-confirmed trial dates and the paid period boundary', () => {
    expect(confirmedInvoiceTrial(100, 200, [100], 200, 201)).toBe(true);
    expect(confirmedInvoiceTrial(null, null, [100], 200, 201)).toBe(false);
    expect(confirmedInvoiceTrial(100, 200, [99], 200, 201)).toBe(false);
    expect(confirmedInvoiceTrial(100, 200, [100], 199, 201)).toBe(false);
    expect(confirmedInvoiceTrial(100, 200, [100], 200, 199)).toBe(false);
  });
});
