import type { NextApiRequest, NextApiResponse } from 'next';

import searchHandler from '@/pages/api/member/v1/foods/search';
import oauthHandler from '@/pages/api/member/oauth/[...path]';
import mcpHandler from '@/pages/api/mcp';
import { rejectBearerCredential } from '@/lib/memberApi/v1/bearerRefusal';
import { parseClientAllowlist } from '@/lib/memberApi/oauth/clients';
import { consentSubmission, loginRedirectForConsent, partitionConsentScopes } from '@/lib/memberApi/oauth/consent';
import { looksLikeSupabaseCredential } from '@/lib/memberApi/oauth/containment';
import { memberOauthEnabled } from '@/lib/memberApi/oauth/flags';
import { mountOauthRequest } from '@/lib/memberApi/oauth/mount';
import { readMemberOauthSettings } from '@/lib/memberApi/oauth/runtime';
import { mcpExternalExposureAllowed } from '@/lib/memberApi/v1/oauthContainment';

function response() {
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, string | string[]>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(body: unknown) {
      this.body = body;
      return this;
    },
    setHeader(name: string, value: string | string[]) {
      this.headers[name] = value;
      return this;
    },
    getHeader(name: string) {
      return this.headers[name];
    },
  };
  return res;
}

describe('member oauth policy', () => {
  const previous = {
    enabled: process.env.MEMBER_OAUTH_ENABLED,
    issuer: process.env.MEMBER_OAUTH_ISSUER,
    resource: process.env.MEMBER_MCP_RESOURCE,
    keys: process.env.MEMBER_OAUTH_COOKIE_KEYS,
    jwks: process.env.MEMBER_OAUTH_JWKS,
    secret: process.env.SUPABASE_JWT_SECRET,
    reads: process.env.MEMBER_API_V1_READS_ENABLED,
  };

  afterEach(() => {
    for (const [key, value] of Object.entries({
      MEMBER_OAUTH_ENABLED: previous.enabled,
      MEMBER_OAUTH_ISSUER: previous.issuer,
      MEMBER_MCP_RESOURCE: previous.resource,
      MEMBER_OAUTH_COOKIE_KEYS: previous.keys,
      MEMBER_OAUTH_JWKS: previous.jwks,
      SUPABASE_JWT_SECRET: previous.secret,
      MEMBER_API_V1_READS_ENABLED: previous.reads,
    })) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('keeps the authorization server and public MCP off by default', async () => {
    delete process.env.MEMBER_OAUTH_ENABLED;
    expect(memberOauthEnabled()).toBe(false);
    expect(mcpExternalExposureAllowed()).toBe(false);
    const res = response();
    await oauthHandler(
      { method: 'POST', url: '/api/member/oauth/token' } as unknown as NextApiRequest,
      res as unknown as NextApiResponse,
    );
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'not_found' });
  });

  it('does not let a bearer replace the cookie session', async () => {
    process.env.MEMBER_API_V1_READS_ENABLED = 'true';
    const res = response();
    const req = {
      method: 'GET',
      query: { q: 'oats' },
      headers: { authorization: 'Bearer opaque-member-token' },
    } as unknown as NextApiRequest;
    await searchHandler(req, res as unknown as NextApiResponse);
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'not_authorized', message: 'Not authorized.' });
    expect(rejectBearerCredential(
      { headers: {} } as unknown as NextApiRequest,
      response() as unknown as NextApiResponse,
    )).toBe(false);
  });

  it('keeps MCP closed for opaque tokens, user JWTs, cookies, and project keys', () => {
    const credentials = [
      { authorization: 'Bearer Y27E8T2WMnOTLPoZd8cFntUENj_Zm36PZizGeOirrUA' },
      { authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.signature' },
      { authorization: 'Bearer sb_secret_synthetic' },
      { cookie: 'sb-access-token=session' },
    ];
    for (const headers of credentials) {
      const res = response();
      mcpHandler({ method: 'POST', headers } as unknown as NextApiRequest, res as unknown as NextApiResponse);
      expect(res.statusCode).toBe(401);
      expect(res.body).toEqual({ error: 'member_mcp_unavailable' });
      expect(String(res.headers['WWW-Authenticate'])).not.toContain('resource_metadata');
      expect(String(res.headers['WWW-Authenticate'])).toContain('invalid_token');
    }
  });

  it('allowlists exact public clients and refuses secrets, wildcards, and open registration input', () => {
    expect(parseClientAllowlist(undefined)).toEqual([]);
    expect(parseClientAllowlist('[{"client_id":"desk","redirect_uris":["http://127.0.0.1:8765/callback"]}]')).toEqual([
      expect.objectContaining({
        client_id: 'desk',
        token_endpoint_auth_method: 'none',
        redirect_uris: ['http://127.0.0.1:8765/callback'],
      }),
    ]);
    expect(() => parseClientAllowlist('[{"client_id":"desk","client_secret":"nope","redirect_uris":["https://app.example/cb"]}]')).toThrow(/secret/);
    expect(() => parseClientAllowlist('[{"client_id":"desk","redirect_uris":["https://app.example/cb*"]}]')).toThrow(/exact/);
    expect(() => parseClientAllowlist('[{"client_id":"desk","redirect_uris":["http://203.0.113.10/callback"]}]')).toThrow(/loopback/);
  });

  it('approves only requested external scopes and sends consent back through login', () => {
    expect(partitionConsentScopes(['food.read', 'journal.read', 'food.write'], ['food.read'])).toEqual({
      approved: ['food.read'],
      rejected: ['journal.read'],
    });
    expect(() => partitionConsentScopes(['food.read'], ['food.write'])).toThrow(/subset/);
    expect(() => partitionConsentScopes(['food.read'], [])).toThrow(/approved/);
    const submission = consentSubmission('auth-user-synthetic-1', 'grant-1');
    expect(submission).toEqual({ login: { accountId: 'auth-user-synthetic-1' }, consent: { grantId: 'grant-1' } });
    expect(JSON.stringify(submission)).not.toContain('access_token');
    expect(() => consentSubmission('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig', 'grant-1')).toThrow(/auth user id/);
    expect(loginRedirectForConsent('abcdefghijklmnop')).toBe(
      `/login?redirect=${encodeURIComponent('/member/oauth/consent?uid=abcdefghijklmnop')}`,
    );
    expect(loginRedirectForConsent('https://evil.example')).toBe(
      `/login?redirect=${encodeURIComponent('/member/oauth/consent')}`,
    );
    expect(loginRedirectForConsent('abcdefghijklmnop')).not.toContain('http');
  });

  it('treats JWTs and Supabase key prefixes as the wrong credential class', () => {
    expect(looksLikeSupabaseCredential('Y27E8T2WMnOTLPoZd8cFntUENj_Zm36PZizGeOirrUA')).toBe(false);
    expect(looksLikeSupabaseCredential('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.sig')).toBe(true);
    expect(looksLikeSupabaseCredential('sb_publishable_synthetic')).toBe(true);
  });

  it('refuses to reuse a Supabase JWT secret as the authorization server key', () => {
    process.env.MEMBER_OAUTH_ISSUER = 'https://member.example.test/api/member/oauth';
    process.env.MEMBER_MCP_RESOURCE = 'https://member.example.test/api/mcp';
    process.env.MEMBER_OAUTH_COOKIE_KEYS = 'separate-cookie-key';
    process.env.SUPABASE_JWT_SECRET = 'synthetic-supabase-jwt-secret';
    process.env.MEMBER_OAUTH_JWKS = JSON.stringify({ keys: [{ k: 'synthetic-supabase-jwt-secret', kid: 'bad' }] });
    expect(() => readMemberOauthSettings()).toThrow(/separate from Supabase/);
    process.env.MEMBER_OAUTH_JWKS = JSON.stringify({ keys: [{ kid: 'ok', kty: 'oct' }] });
    expect(readMemberOauthSettings().resource).toBe('https://member.example.test/api/mcp');
  });

  it('strips the authorization mount before the provider sees the request', () => {
    const req = { url: '/api/member/oauth/token?grant_type=authorization_code' } as unknown as Parameters<typeof mountOauthRequest>[0];
    mountOauthRequest(req);
    expect(req.url).toBe('/token?grant_type=authorization_code');
    expect((req as { originalUrl?: string }).originalUrl).toBe('/api/member/oauth/token?grant_type=authorization_code');
  });
});
