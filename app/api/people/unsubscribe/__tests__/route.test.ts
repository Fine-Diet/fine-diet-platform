import { NextRequest } from 'next/server';
import { POST } from '../route';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { verifyEmailToken } from '@/lib/emailLinks';

jest.mock('@/lib/supabaseServerClient', () => ({ supabaseAdmin: { from: jest.fn(), rpc: jest.fn() } }));
jest.mock('@/lib/emailLinks', () => ({ verifyEmailToken: jest.fn() }));

describe('POST /api/people/unsubscribe', () => {
  const from = supabaseAdmin.from as jest.Mock;
  const rpc = supabaseAdmin.rpc as jest.Mock;
  const verify = verifyEmailToken as jest.Mock;
  beforeEach(() => {
    jest.clearAllMocks();
    verify.mockReturnValue({ ok: true, payload: { personId: 'person-1', email: 'person@example.com' } });
    from.mockReturnValue({ select: () => ({ eq: () => ({ maybeSingle: async () => ({
      data: { id: 'person-1', email: 'person@example.com' }, error: null,
    }) }) }) });
    rpc.mockResolvedValue({ data: true, error: null });
  });
  function request(body = JSON.stringify({ token: 'signed' })) {
    return new NextRequest('http://localhost/api/people/unsubscribe', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
    });
  }
  it('uses the single atomic unsubscribe transaction', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('unsubscribe_person_email', expect.objectContaining({
      p_person_id: 'person-1', p_email: 'person@example.com',
    }));
    expect(from).toHaveBeenCalledTimes(1);
  });
  it('returns retryable failure when atomic unsubscribe does not persist', async () => {
    rpc.mockResolvedValue({ data: false, error: null });
    expect((await POST(request())).status).toBe(500);
  });

  it('rejects oversized streaming bodies before database access', async () => {
    const body = JSON.stringify({ token: 'x'.repeat(9 * 1024) });
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect(from).not.toHaveBeenCalled();
  });

  it('caps signed token length even inside the body byte limit', async () => {
    const body = JSON.stringify({ token: 'x'.repeat(4097) });
    const response = await POST(request(body));
    expect(response.status).toBe(400);
    expect(from).not.toHaveBeenCalled();
  });
});
