import {
  internalLedgerRef, invoiceCheckoutSession, planSubscriptionInvoiceCharge,
  provenCheckoutCharge, verifiedChargeFact, verifiedChargeLedgerEnabled,
} from '@/lib/stripe/verifiedChargeLedger';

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

  test('allows only staging test mode or a disposable local test', () => {
    expect(verifiedChargeLedgerEnabled(false, staging)).toBe(true);
    expect(verifiedChargeLedgerEnabled(false, { FD_VERIFIED_CHARGE_LEDGER: 'on', NODE_ENV: 'test' })).toBe(true);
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
  const paidIntent = { status: 'paid', type: 'payment_intent', paymentIntentId: 'pi_test_invoice', chargeId: null };
  const clear = { captured: false, unproven: false };

  test('an immediate subscription payment is the original checkout, and a later cycle is renewal cash', () => {
    expect(planSubscriptionInvoiceCharge({
      billingReason: 'subscription_create', paymentsComplete: true, payments: [paidIntent], historyComplete: true, earlier: clear,
    })).toMatchObject({ outcome: 'store', role: 'subscription_initial', paymentIntentId: 'pi_test_invoice' });
    expect(planSubscriptionInvoiceCharge({
      billingReason: 'subscription_cycle', paymentsComplete: true, payments: [paidIntent], historyComplete: true, earlier: clear,
    })).toMatchObject({ outcome: 'store', role: 'subscription_first_after_trial' });
    expect(planSubscriptionInvoiceCharge({
      billingReason: 'subscription_cycle', paymentsComplete: true, payments: [paidIntent], historyComplete: true, earlier: { captured: true, unproven: false },
    })).toMatchObject({ outcome: 'store', role: 'subscription_renewal' });
    expect(invoiceCheckoutSession('subscription_initial', 'cs_test_session')).toBe('cs_test_session');
    expect(invoiceCheckoutSession('subscription_first_after_trial', 'cs_test_session')).toBe('cs_test_session');
    expect(invoiceCheckoutSession('subscription_renewal', 'cs_test_session')).toBeNull();
    expect(invoiceCheckoutSession('subscription_initial', null)).toBeNull();
  });

  test('missing history, an unproven earlier invoice, or an incomplete payment page stays retryable', () => {
    expect(planSubscriptionInvoiceCharge({
      billingReason: 'subscription_cycle', paymentsComplete: false, payments: [paidIntent], historyComplete: true, earlier: clear,
    }).outcome).toBe('retry');
    expect(planSubscriptionInvoiceCharge({
      billingReason: 'subscription_cycle', paymentsComplete: true, payments: [paidIntent], historyComplete: false, earlier: clear,
    }).outcome).toBe('retry');
    expect(planSubscriptionInvoiceCharge({
      billingReason: 'subscription_create', paymentsComplete: true, payments: [paidIntent], historyComplete: true, earlier: { captured: false, unproven: true },
    }).outcome).toBe('retry');
  });

  test('a trial, a manual invoice, ambiguous payments, and a create after captured cash are not guessed', () => {
    expect(planSubscriptionInvoiceCharge({
      billingReason: 'subscription_create', paymentsComplete: true, payments: [], historyComplete: true, earlier: clear,
    })).toMatchObject({ outcome: 'ready', reason: 'ineligible' });
    expect(planSubscriptionInvoiceCharge({
      billingReason: 'manual', paymentsComplete: true, payments: [paidIntent], historyComplete: true, earlier: clear,
    })).toMatchObject({ outcome: 'ready', reason: 'ineligible' });
    expect(planSubscriptionInvoiceCharge({
      billingReason: 'subscription', paymentsComplete: true, payments: [paidIntent], historyComplete: true, earlier: clear,
    })).toMatchObject({ outcome: 'ready', reason: 'ineligible' });
    expect(planSubscriptionInvoiceCharge({
      billingReason: 'subscription_create', paymentsComplete: true, payments: [paidIntent, { ...paidIntent, paymentIntentId: 'pi_test_other' }], historyComplete: true, earlier: clear,
    })).toMatchObject({ outcome: 'ready', reason: 'ambiguous' });
    expect(planSubscriptionInvoiceCharge({
      billingReason: 'subscription_create', paymentsComplete: true, payments: [paidIntent], historyComplete: true, earlier: { captured: true, unproven: false },
    })).toMatchObject({ outcome: 'ready', reason: 'conflict' });
    expect(planSubscriptionInvoiceCharge({
      billingReason: 'subscription_create', paymentsComplete: true,
      payments: [{ status: 'paid', type: 'charge', paymentIntentId: null, chargeId: 'ch_test_legacy' }],
      historyComplete: true, earlier: clear,
    })).toMatchObject({ outcome: 'store', role: 'subscription_initial', chargeId: 'ch_test_legacy', paymentIntentId: null });
  });

  test('the operator reference does not repeat the provider event id', () => {
    const ref = internalLedgerRef('evt_test_fixture_only');
    expect(ref).toMatch(/^[0-9a-f]{12}$/);
    expect(ref).not.toContain('evt_');
    expect(internalLedgerRef('evt_test_fixture_only')).toBe(ref);
  });
});
