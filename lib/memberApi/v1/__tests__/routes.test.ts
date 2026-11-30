import type { NextApiRequest, NextApiResponse } from 'next';

import searchHandler from '@/pages/api/member/v1/foods/search';
import confirmHandler from '@/pages/api/member/v1/food-log/confirm';
import mcpHandler from '@/pages/api/mcp';
import { mcpExternalExposureAllowed } from '../oauthContainment';

function response() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
      return this;
    },
  };
  return res;
}

describe('member API routes stay gated', () => {
  const previousRead = process.env.MEMBER_API_V1_READS_ENABLED;

  afterEach(() => {
    if (previousRead == null) delete process.env.MEMBER_API_V1_READS_ENABLED;
    else process.env.MEMBER_API_V1_READS_ENABLED = previousRead;
  });

  it('hides food search when the read gate is off', async () => {
    delete process.env.MEMBER_API_V1_READS_ENABLED;
    const res = response();
    await searchHandler({ method: 'GET', query: { q: 'chicken' } } as unknown as NextApiRequest, res as unknown as NextApiResponse);
    expect(res.statusCode).toBe(404);
  });

  it('does not expose MCP even with a bearer token', () => {
    expect(mcpExternalExposureAllowed()).toBe(false);
    const res = response();
    mcpHandler(
      { method: 'POST', headers: { authorization: 'Bearer supabase-user-token' } } as unknown as NextApiRequest,
      res as unknown as NextApiResponse,
    );
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'member_mcp_unavailable' });
    expect(res.headers['WWW-Authenticate']).toContain('invalid_token');
  });

  it('rejects a confirmation that has the session shape but no review token', async () => {
    process.env.MEMBER_API_V1_WRITES_ENABLED = 'true';
    const res = response();
    await confirmHandler(
      { method: 'POST', body: { preview_id: '11111111-1111-4111-8111-111111111111' }, cookies: {} } as unknown as NextApiRequest,
      res as unknown as NextApiResponse,
    );
    delete process.env.MEMBER_API_V1_WRITES_ENABLED;
    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({
      error: 'not_authorized',
      message: 'Confirmation must come from the review page.',
    });
  });
});
