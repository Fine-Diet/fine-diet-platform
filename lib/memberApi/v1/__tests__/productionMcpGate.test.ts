import type { NextApiRequest, NextApiResponse } from 'next';

import mcpHandler from '@/pages/api/mcp';
import protectedResource from '@/pages/api/member/mcp/protected-resource';
import { EXTERNAL_SCOPES } from '@/lib/memberApi/oauth/constants';
import { mcpExternalExposureAllowed } from '../oauthContainment';
import { externalToolNames } from '../externalTools';
import {
  PAYMENTS_QA_PROJECT_ID,
  PAYMENTS_QA_SUPABASE_HOST,
  PRODUCTION_PROJECT_ID,
  productionMemberMcpDecision,
} from '../productionMcpGate';
import { qaMemberMcpDecision } from '../qaMcpGate';

const PRODUCTION_ENV = {
  MEMBER_MCP_PRODUCTION_TRANSPORT: 'true',
  MEMBER_OAUTH_ENABLED: 'true',
  VERCEL_ENV: 'production',
  VERCEL_PROJECT_ID: PRODUCTION_PROJECT_ID,
  NEXT_PUBLIC_SUPABASE_URL: 'https://tssvlflebugqhtogqdfs.supabase.co',
  NEXT_PUBLIC_SITE_URL: 'https://myfinediet.com',
  MEMBER_OAUTH_ISSUER: 'https://myfinediet.com/api/member/oauth',
  MEMBER_MCP_RESOURCE: 'https://myfinediet.com/api/mcp',
};

const KEYS = Object.keys(PRODUCTION_ENV).concat(['MEMBER_MCP_QA_TRANSPORT', 'MEMBER_MCP_GATED_TRANSPORT']);

function response() {
  return {
    statusCode: 200,
    body: undefined as unknown,
    headers: {} as Record<string, string>,
    headersSent: false,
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
}

describe('production MCP gate', () => {
  const previous: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of KEYS) {
      previous[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('stays closed by default, on QA identity, and on the payments project', () => {
    expect(PAYMENTS_QA_PROJECT_ID).not.toBe(PRODUCTION_PROJECT_ID);
    expect(productionMemberMcpDecision(process.env).open).toBe(false);
    expect(mcpExternalExposureAllowed()).toBe(false);
    Object.assign(process.env, PRODUCTION_ENV, {
      VERCEL_ENV: 'preview',
      VERCEL_PROJECT_ID: 'prj_member_qa_private',
      NEXT_PUBLIC_SUPABASE_URL: 'https://ymdhsvuaixiwhlioiree.supabase.co',
      NEXT_PUBLIC_SITE_URL: 'https://member-qa.example.test',
      MEMBER_OAUTH_ISSUER: 'https://member-qa.example.test/api/member/oauth',
      MEMBER_MCP_RESOURCE: 'https://member-qa.example.test/api/mcp',
      MEMBER_MCP_QA_TRANSPORT: 'true',
    });
    expect(productionMemberMcpDecision(process.env).open).toBe(false);
    expect(qaMemberMcpDecision(process.env).open).toBe(true);
    expect(mcpExternalExposureAllowed()).toBe(false);

    Object.assign(process.env, PRODUCTION_ENV);
    process.env.VERCEL_PROJECT_ID = PAYMENTS_QA_PROJECT_ID;
    process.env.NEXT_PUBLIC_SUPABASE_URL = `https://${PAYMENTS_QA_SUPABASE_HOST}`;
    expect(productionMemberMcpDecision(process.env).open).toBe(false);
    expect(qaMemberMcpDecision(process.env).open).toBe(false);
  });

  it('opens only for the production project, database, domain, and resource', () => {
    Object.assign(process.env, PRODUCTION_ENV);
    expect(qaMemberMcpDecision(process.env).open).toBe(false);
    const decision = productionMemberMcpDecision(process.env);
    expect(decision.open).toBe(true);
    expect(mcpExternalExposureAllowed()).toBe(true);
    if (!decision.open) return;
    expect(decision.resource).toBe('https://myfinediet.com/api/mcp');
    expect(decision.issuer).toBe('https://myfinediet.com/api/member/oauth');
    expect(decision.metadata.scopes_supported).toEqual(['food.read', 'journal.read', 'journal.write']);
    expect(decision.metadata.scopes_supported).toEqual(EXTERNAL_SCOPES);
    expect(JSON.stringify(decision.metadata)).not.toContain('food.write');
    expect(externalToolNames(decision.metadata.scopes_supported)).toEqual([
      'search_foods',
      'get_food_log',
      'preview_food_log',
      'commit_food_log',
      'correct_food_log_entry',
      'undo_food_log_entry',
    ]);

    process.env.NEXT_PUBLIC_SITE_URL = 'https://www.myfinediet.com';
    expect(productionMemberMcpDecision(process.env).open).toBe(false);
    process.env.NEXT_PUBLIC_SITE_URL = PRODUCTION_ENV.NEXT_PUBLIC_SITE_URL;
    process.env.MEMBER_MCP_RESOURCE = 'https://myfinediet.com/api/member/mcp';
    expect(productionMemberMcpDecision(process.env).open).toBe(false);
    process.env.MEMBER_MCP_RESOURCE = PRODUCTION_ENV.MEMBER_MCP_RESOURCE;
    delete process.env.MEMBER_MCP_PRODUCTION_TRANSPORT;
    expect(productionMemberMcpDecision(process.env).open).toBe(false);
    expect(mcpExternalExposureAllowed()).toBe(false);
  });

  it('advertises production metadata only while the production gate is open', () => {
    const closed = response();
    mcpHandler(
      { method: 'POST', headers: { authorization: 'Bearer opaque-token' } } as unknown as NextApiRequest,
      closed as unknown as NextApiResponse,
    );
    expect(closed.statusCode).toBe(401);
    expect(closed.body).toEqual({ error: 'member_mcp_unavailable' });
    expect(closed.headers['WWW-Authenticate']).not.toContain('resource_metadata');

    Object.assign(process.env, PRODUCTION_ENV);
    const challenge = response();
    mcpHandler(
      { method: 'POST', headers: {} } as unknown as NextApiRequest,
      challenge as unknown as NextApiResponse,
    );
    expect(challenge.statusCode).toBe(401);
    expect(challenge.body).toEqual({ error: 'invalid_token' });
    expect(challenge.headers['WWW-Authenticate']).toContain(
      'resource_metadata="https://myfinediet.com/.well-known/oauth-protected-resource/api/mcp"',
    );

    const jwt = response();
    mcpHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.sig' },
      } as unknown as NextApiRequest,
      jwt as unknown as NextApiResponse,
    );
    expect(jwt.statusCode).toBe(401);
    expect(jwt.body).toEqual({ error: 'invalid_token' });

    const metadata = response();
    protectedResource({ method: 'GET' } as unknown as NextApiRequest, metadata as unknown as NextApiResponse);
    expect(metadata.statusCode).toBe(200);
    expect(metadata.body).toMatchObject({
      resource: 'https://myfinediet.com/api/mcp',
      authorization_servers: ['https://myfinediet.com/api/member/oauth'],
      scopes_supported: ['food.read', 'journal.read', 'journal.write'],
    });
  });
});
