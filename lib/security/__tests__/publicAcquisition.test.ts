import { checkPublicAcquisitionRateLimit, getTrustedClientIp, isTrustedAcquisitionIngress, resetPublicAcquisitionRateLimitForTests, verifyTurnstileToken } from '../publicAcquisition';

describe('public email acquisition protections', () => {
  const originalFetch = global.fetch;
  const originalSecret = process.env.TURNSTILE_SECRET_KEY;
  const originalHostnames = process.env.TURNSTILE_ALLOWED_HOSTNAMES;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalEdgeSecret = process.env.ACQUISITION_EDGE_SECRET;
  const mutableEnv = process.env as unknown as Record<string, string | undefined>;

  beforeEach(() => {
    resetPublicAcquisitionRateLimitForTests();
    process.env.TURNSTILE_SECRET_KEY = 'offline-secret';
    process.env.TURNSTILE_ALLOWED_HOSTNAMES = 'myfinediet.com';
  });
  afterEach(() => {
    global.fetch = originalFetch;
    if (originalSecret === undefined) delete process.env.TURNSTILE_SECRET_KEY;
    else process.env.TURNSTILE_SECRET_KEY = originalSecret;
    if (originalHostnames === undefined) delete process.env.TURNSTILE_ALLOWED_HOSTNAMES;
    else process.env.TURNSTILE_ALLOWED_HOSTNAMES = originalHostnames;
    if (originalNodeEnv === undefined) delete mutableEnv.NODE_ENV;
    else mutableEnv.NODE_ENV = originalNodeEnv;
    if (originalEdgeSecret === undefined) delete process.env.ACQUISITION_EDGE_SECRET;
    else process.env.ACQUISITION_EDGE_SECRET = originalEdgeSecret;
  });

  it('requires valid Siteverify action and configured hostname', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, action: 'email_newsletter', hostname: 'myfinediet.com' }) }) as jest.Mock;
    await expect(verifyTurnstileToken('opaque-token', 'email_newsletter')).resolves.toEqual({ ok: true });
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, action: 'other', hostname: 'myfinediet.com' }) }) as jest.Mock;
    await expect(verifyTurnstileToken('opaque-token', 'email_newsletter')).resolves.toEqual({ ok: false, reason: 'invalid' });
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, action: 'email_newsletter', hostname: 'unexpected.example' }) }) as jest.Mock;
    await expect(verifyTurnstileToken('opaque-token', 'email_newsletter')).resolves.toEqual({ ok: false, reason: 'invalid' });
  });

  it('fails closed when the production secret is missing', async () => {
    mutableEnv.NODE_ENV = 'production';
    delete process.env.TURNSTILE_SECRET_KEY;
    await expect(verifyTurnstileToken('opaque-token', 'email_newsletter')).resolves.toEqual({ ok: false, reason: 'not_configured' });
  });

  it('limits repeated normalized email attempts without storing raw identifiers', () => {
    const request = { headers: new Headers({ 'x-forwarded-for': 'spoofed, 192.0.2.10' }) };
    for (let i = 0; i < 4; i++) expect(checkPublicAcquisitionRateLimit(request, ' PERSON@example.com ', 10_000).allowed).toBe(true);
    expect(checkPublicAcquisitionRateLimit(request, 'person@example.com', 10_000)).toMatchObject({ allowed: false });
  });

  it('fails closed in production unless the private trusted-edge header matches', () => {
    mutableEnv.NODE_ENV = 'production';
    process.env.ACQUISITION_EDGE_SECRET = 'edge-test-secret-0123456789abcdef';
    expect(isTrustedAcquisitionIngress(new Headers())).toEqual({ ok: false, reason: 'untrusted' });
    expect(isTrustedAcquisitionIngress(new Headers({ 'x-fd-edge-auth': 'wrong' }))).toEqual({ ok: false, reason: 'untrusted' });
    expect(isTrustedAcquisitionIngress(new Headers({ 'x-fd-edge-auth': 'edge-test-secret-0123456789abcdef' }))).toEqual({ ok: true });
    delete process.env.ACQUISITION_EDGE_SECRET;
    expect(isTrustedAcquisitionIngress(new Headers())).toEqual({ ok: false, reason: 'not_configured' });
  });

  it('fails closed in production when the configured edge secret is shorter than 32 characters', () => {
    mutableEnv.NODE_ENV = 'production';
    const shortSecret = 'x'.repeat(31);
    process.env.ACQUISITION_EDGE_SECRET = shortSecret;
    expect(isTrustedAcquisitionIngress(new Headers({ 'x-fd-edge-auth': shortSecret }))).toEqual({
      ok: false,
      reason: 'not_configured',
    });
  });

  it('ignores forwarded IP headers unless ingress was authenticated', () => {
    const request = { headers: new Headers({ 'cf-connecting-ip': '192.0.2.8', 'x-real-ip': '192.0.2.9', 'x-forwarded-for': '192.0.2.10' }) };
    expect(getTrustedClientIp(request)).toBeNull();
    expect(getTrustedClientIp(request, true)).toBe('192.0.2.8');
    expect(getTrustedClientIp({ headers: new Headers(), ip: '198.51.100.4' })).toBe('198.51.100.4');
    expect(getTrustedClientIp({ headers: new Headers(), ip: 'not-an-ip' })).toBeNull();
  });
});
