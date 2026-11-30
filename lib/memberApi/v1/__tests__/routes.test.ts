process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:9';
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'local-test';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'local-test';

import type { NextApiRequest, NextApiResponse } from 'next';

import searchHandler from '@/pages/api/member/v1/foods/search';
import confirmHandler from '@/pages/api/member/v1/food-log/confirm';
import planDayHandler from '@/pages/api/member/v1/plans/day';
import attachMealHandler from '@/pages/api/member/v1/plans/meals/attach';
import pantryHandler from '@/pages/api/member/v1/pantry';
import acquireHandler from '@/pages/api/member/v1/groceries/acquire';
import mcpHandler from '@/pages/api/mcp';
import { memberMcpTransportMode } from '../gatedMcpTransport';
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
    process.env.MEMBER_OAUTH_ENABLED = 'true';
    process.env.MEMBER_MCP_GATED_TRANSPORT = 'true';
    expect(memberMcpTransportMode()).toBe('gated');
    const res = response();
    mcpHandler(
      { method: 'POST', headers: { authorization: 'Bearer supabase-user-token' } } as unknown as NextApiRequest,
      res as unknown as NextApiResponse,
    );
    delete process.env.MEMBER_OAUTH_ENABLED;
    delete process.env.MEMBER_MCP_GATED_TRANSPORT;
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'member_mcp_unavailable' });
    expect(res.headers['WWW-Authenticate']).toContain('invalid_token');
    expect(res.headers['WWW-Authenticate']).not.toContain('resource_metadata');
  });

  it('refuses a bearer on a first-party plan read', async () => {
    process.env.MEMBER_API_V1_READS_ENABLED = 'true';
    const res = response();
    await planDayHandler(
      { method: 'GET', query: {}, headers: { authorization: 'Bearer opaque-token' } } as unknown as NextApiRequest,
      res as unknown as NextApiResponse,
    );
    delete process.env.MEMBER_API_V1_READS_ENABLED;
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'not_authorized', message: 'Not authorized.' });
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

  it('hides plan, pantry, and grocery routes until their gates are on', async () => {
    delete process.env.MEMBER_API_V1_READS_ENABLED;
    delete process.env.MEMBER_API_V1_WRITES_ENABLED;
    const day = response();
    await planDayHandler({ method: 'GET', query: {} } as unknown as NextApiRequest, day as unknown as NextApiResponse);
    const attach = response();
    await attachMealHandler({ method: 'POST', body: {} } as unknown as NextApiRequest, attach as unknown as NextApiResponse);
    const pantry = response();
    await pantryHandler({ method: 'GET', query: {} } as unknown as NextApiRequest, pantry as unknown as NextApiResponse);
    const acquire = response();
    await acquireHandler({ method: 'POST', body: {} } as unknown as NextApiRequest, acquire as unknown as NextApiResponse);
    expect(day.statusCode).toBe(404);
    expect(attach.statusCode).toBe(404);
    expect(pantry.statusCode).toBe(404);
    expect(acquire.statusCode).toBe(404);
  });
});
