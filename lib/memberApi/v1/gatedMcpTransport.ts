import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

import { looksLikeSupabaseCredential } from '@/lib/memberApi/oauth/containment';
import {
  authenticateOpaqueAccessToken,
  type JournalResolution,
  type PersonResolution,
} from '@/lib/memberApi/oauth/resourceServer';
import type { OauthProvider } from '@/lib/memberApi/oauth/provider';

import { formatMemberToolText } from './confirmPresentation';
import { dispatchMemberTool } from './dispatch';
import { externalToolNames } from './externalTools';
import type { createMemberApi, MemberContext } from './foodLogService';

type Api = ReturnType<typeof createMemberApi>;

const SCHEMAS: Record<string, Record<string, z.ZodTypeAny>> = {
  search_foods: { q: z.string(), limit: z.number().optional(), person_id: z.string().optional() },
  get_food_log: { date: z.string(), person_id: z.string().optional() },
  preview_food_log: {
    items: z.array(z.object({ food_id: z.string(), quantity: z.number(), unit: z.string() })),
    occurred_at: z.string(),
    time_zone: z.string(),
    person_id: z.string().optional(),
  },
  commit_food_log: { preview_id: z.string(), idempotency_key: z.string(), person_id: z.string().optional() },
  correct_food_log_entry: {
    entry_id: z.string(),
    expected_version: z.string(),
    food_id: z.string(),
    quantity: z.number(),
    unit: z.string(),
    occurred_at: z.string(),
    time_zone: z.string(),
    person_id: z.string().optional(),
  },
  undo_food_log_entry: { entry_id: z.string(), expected_version: z.string(), person_id: z.string().optional() },
};

export interface GatedMcpDependencies {
  api: Api;
  provider: OauthProvider;
  resource: string;
  resolvePerson: (authUserId: string) => Promise<PersonResolution>;
  resolveJournal: (personId: string) => Promise<JournalResolution>;
}

function bearer(req: IncomingMessage): string {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return '';
  const [scheme, value] = header.split(' ');
  if (scheme !== 'Bearer' || !value) return '';
  return value.trim();
}

function readBody(req: IncomingMessage): Promise<unknown> {
  if (req.method !== 'POST') return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

async function contextFor(deps: GatedMcpDependencies, presented: string): Promise<MemberContext> {
  return authenticateOpaqueAccessToken(
    deps.provider,
    presented,
    deps.resource,
    deps.resolvePerson,
    deps.resolveJournal,
  );
}

export async function serveGatedMemberMcp(
  deps: GatedMcpDependencies,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('WWW-Authenticate', 'Bearer realm="fine-diet-member", error="invalid_token"');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.statusCode = 404;
    res.end();
    return;
  }
  const presented = bearer(req);
  if (!presented || looksLikeSupabaseCredential(presented)) {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: 'invalid_token' }));
    return;
  }
  let ctx: MemberContext;
  try {
    ctx = await contextFor(deps, presented);
  } catch {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: 'invalid_token' }));
    return;
  }
  if (ctx.connectionId === 'web' || ctx.scopes.includes('food.write')) {
    res.statusCode = 401;
    res.end(JSON.stringify({ error: 'invalid_token' }));
    return;
  }
  const names = externalToolNames(ctx.scopes);
  const server = new McpServer({ name: 'fine-diet-member-gated', version: '1.0.0' });
  for (const name of names) {
    server.registerTool(name, {
      description: name,
      inputSchema: SCHEMAS[name],
    }, async (args: Record<string, unknown>) => {
      const safe = { ...args };
      delete safe.person_id;
      try {
        const result = await dispatchMemberTool(deps.api, ctx, name, safe);
        return { content: [{ type: 'text' as const, text: formatMemberToolText(result) }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Request failed.';
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }], isError: true };
      }
    });
  }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  try {
    await server.connect(transport);
    const body = await readBody(req);
    await transport.handleRequest(req, res, body);
  } catch {
    if (!res.headersSent) {
      res.statusCode = 400;
      res.end();
    }
  } finally {
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
  }
}

/** Loopback transport for an isolated synthetic proof. The public route does not call this. */
export async function startGatedMemberMcp(deps: GatedMcpDependencies): Promise<{ url: string; close: () => Promise<void> }> {
  const httpServer: Server = createServer((req, res) => {
    void serveGatedMemberMcp(deps, req, res);
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const address = httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Gated MCP did not bind.');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => {
      httpServer.closeAllConnections();
      httpServer.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}

export function memberMcpTransportMode(): 'closed' | 'gated' {
  if (process.env.MEMBER_MCP_GATED_TRANSPORT === 'true' && process.env.MEMBER_OAUTH_ENABLED === 'true') {
    return 'gated';
  }
  return 'closed';
}
