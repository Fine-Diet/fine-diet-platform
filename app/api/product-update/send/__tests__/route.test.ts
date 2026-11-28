import { NextRequest } from 'next/server';
import { POST } from '../route';

describe('legacy product-update sender', () => {
  const originalKey = process.env.EDITORIAL_API_KEY;
  beforeEach(() => { process.env.EDITORIAL_API_KEY = 'test-key'; });
  afterAll(() => {
    if (originalKey === undefined) delete process.env.EDITORIAL_API_KEY;
    else process.env.EDITORIAL_API_KEY = originalKey;
  });

  it('keeps the legacy audience sender disabled after authentication', async () => {
    const response = await POST(new NextRequest('http://localhost/api/product-update/send', {
      method: 'POST', headers: { authorization: 'Bearer test-key' }, body: '{}',
    }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('ledger-backed') });
  });
});
