import type { NextApiRequest, NextApiResponse } from 'next';

import mcpHandler from '@/pages/api/mcp';
import protectedResource from '@/pages/api/member/mcp/protected-resource';
import { qaMemberMcpDecision } from '../qaMcpGate';

const QA_ENV = {
  MEMBER_MCP_QA_TRANSPORT: 'true',
  MEMBER_OAUTH_ENABLED: 'true',
  VERCEL_ENV: 'preview',
  VERCEL_PROJECT_ID: 'prj_member_qa_private',
  NEXT_PUBLIC_SUPABASE_URL: 'https://ymdhsvuaixiwhlioiree.supabase.co',
  NEXT_PUBLIC_SITE_URL: 'https://member-qa.example.test',
  MEMBER_OAUTH_ISSUER: 'https://member-qa.example.test/api/member/oauth',
  MEMBER_MCP_RESOURCE: 'https://member-qa.example.test/api/mcp',
};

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

describe('private QA MCP gate', () => {
  const previous: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of Object.keys(QA_ENV)) {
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

  it('stays closed for production, the payments project, and the loopback flag', () => {
    expect(qaMemberMcpDecision(process.env).open).toBe(false);
    process.env.MEMBER_MCP_QA_TRANSPORT = 'true';
    process.env.MEMBER_OAUTH_ENABLED = 'true';
    process.env.MEMBER_MCP_GATED_TRANSPORT = 'true';
    process.env.VERCEL_ENV = 'production';
    process.env.VERCEL_PROJECT_ID = 'prj_member_qa_private';
    process.env.NEXT_PUBLIC_SUPABASE_URL = QA_ENV.NEXT_PUBLIC_SUPABASE_URL;
    process.env.MEMBER_OAUTH_ISSUER = QA_ENV.MEMBER_OAUTH_ISSUER;
    process.env.MEMBER_MCP_RESOURCE = QA_ENV.MEMBER_MCP_RESOURCE;
    expect(qaMemberMcpDecision(process.env).open).toBe(false);

    process.env.VERCEL_ENV = 'preview';
    process.env.VERCEL_PROJECT_ID = 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I';
    expect(qaMemberMcpDecision(process.env).open).toBe(false);
    process.env.VERCEL_PROJECT_ID = 'prj_dhm3g8xGGRQaPbpcgQmQwnSe7qU2';
    expect(qaMemberMcpDecision(process.env).open).toBe(false);
    process.env.VERCEL_PROJECT_ID = 'prj_member_qa_private';
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://tssvlflebugqhtogqdfs.supabase.co';
    expect(qaMemberMcpDecision(process.env).open).toBe(false);
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://ikvkqpbwlpevqlshdkdz.supabase.co';
    expect(qaMemberMcpDecision(process.env).open).toBe(false);
    process.env.NEXT_PUBLIC_SUPABASE_URL = QA_ENV.NEXT_PUBLIC_SUPABASE_URL;
    process.env.MEMBER_MCP_RESOURCE = 'https://myfinediet.com/api/mcp';
    process.env.MEMBER_OAUTH_ISSUER = 'https://myfinediet.com/api/member/oauth';
    expect(qaMemberMcpDecision(process.env).open).toBe(false);
    delete process.env.MEMBER_MCP_GATED_TRANSPORT;
  });

  it('advertises only the external scopes on a private preview', () => {
    Object.assign(process.env, QA_ENV);
    const decision = qaMemberMcpDecision(process.env);
    expect(decision.open).toBe(true);
    if (!decision.open) return;
    expect(decision.metadata.scopes_supported).toEqual(['food.read', 'journal.read', 'journal.write']);
    expect(JSON.stringify(decision.metadata)).not.toContain('food.write');
    expect(JSON.stringify(decision.metadata)).not.toContain('plan.');
    expect(decision.metadata.authorization_servers).toEqual([
      'https://member-qa.example.test/api/member/oauth',
    ]);
    expect(decision.metadataUrl).toBe(
      'https://member-qa.example.test/.well-known/oauth-protected-resource/api/mcp',
    );

    const challenge = response();
    mcpHandler(
      { method: 'POST', headers: {} } as unknown as NextApiRequest,
      challenge as unknown as NextApiResponse,
    );
    expect(challenge.statusCode).toBe(401);
    expect(challenge.body).toEqual({ error: 'invalid_token' });
    expect(challenge.headers['WWW-Authenticate']).toContain(`resource_metadata="${decision.metadataUrl}"`);

    const jwt = response();
    mcpHandler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.sig' },
      } as unknown as NextApiRequest,
      jwt as unknown as NextApiResponse,
    );
    expect(jwt.statusCode).toBe(401);
    expect(jwt.headers['WWW-Authenticate']).toContain('resource_metadata');

    const metadata = response();
    protectedResource({ method: 'GET' } as unknown as NextApiRequest, metadata as unknown as NextApiResponse);
    expect(metadata.statusCode).toBe(200);
    expect(metadata.body).toEqual(decision.metadata);
  });

  it('hides the metadata document when the preview gate is off', () => {
    const metadata = response();
    protectedResource({ method: 'GET' } as unknown as NextApiRequest, metadata as unknown as NextApiResponse);
    expect(metadata.statusCode).toBe(404);
    expect(metadata.body).toEqual({ error: 'not_found' });
    const mcp = response();
    mcpHandler(
      { method: 'POST', headers: { authorization: 'Bearer opaque-token' } } as unknown as NextApiRequest,
      mcp as unknown as NextApiResponse,
    );
    expect(mcp.statusCode).toBe(401);
    expect(mcp.body).toEqual({ error: 'member_mcp_unavailable' });
    expect(mcp.headers['WWW-Authenticate']).not.toContain('resource_metadata');
  });
});
