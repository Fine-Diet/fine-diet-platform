import { provenCheckoutCharge, verifiedChargeFact, verifiedChargeLedgerEnabled } from '@/lib/stripe/verifiedChargeLedger';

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
  });
});
