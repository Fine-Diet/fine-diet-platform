import { verifiedChargeFact } from '@/lib/stripe/verifiedChargeLedger';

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
});
