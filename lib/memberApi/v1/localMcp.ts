import { createServer, type IncomingMessage, type Server } from 'http';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

import { formatMemberToolText } from './confirmPresentation';
import { MEMBER_API_V1_TOOLS, dispatchMemberTool } from './dispatch';
import type { createMemberApi, MemberContext } from './foodLogService';

type Api = ReturnType<typeof createMemberApi>;

const TOOL_SCHEMAS = {
  search_foods: { q: z.string(), limit: z.number().optional() },
  get_food_log: { date: z.string() },
  preview_food_log: {
    items: z.array(z.object({ food_id: z.string(), quantity: z.number(), unit: z.string() })),
    occurred_at: z.string(),
    time_zone: z.string(),
  },
  commit_food_log: { preview_id: z.string(), idempotency_key: z.string() },
  correct_food_log_entry: {
    entry_id: z.string(),
    expected_version: z.string(),
    food_id: z.string().optional(),
    quantity: z.number().optional(),
    unit: z.string().optional(),
    occurred_at: z.string().optional(),
    time_zone: z.string().optional(),
  },
  undo_food_log_entry: { entry_id: z.string(), expected_version: z.string() },
} as const;

function toolResult(run: () => Promise<unknown>) {
  return async () => {
    try {
      const result = await run();
      return { content: [{ type: 'text' as const, text: formatMemberToolText(result) }] };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Request failed.';
      return { content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }], isError: true };
    }
  };
}

function registerLibraryTools(server: McpServer, api: Api, ctx: MemberContext): void {
  const nutrients = z.object({
    calories: z.number().nullable().optional(),
    protein_g: z.number().nullable().optional(),
    carbs_g: z.number().nullable().optional(),
    fat_g: z.number().nullable().optional(),
    fiber_g: z.number().nullable().optional(),
  }).optional();
  server.registerTool('create_personal_food', {
    description: 'create_personal_food',
    inputSchema: {
      name: z.string(),
      serving_g: z.number(),
      origin: z.string(),
      evidence_class: z.string(),
      nutrients,
    },
  }, async (args) => toolResult(() => api.previewPersonalFood(ctx, args))());
  server.registerTool('save_saved_meal', {
    description: 'save_saved_meal',
    inputSchema: {
      title: z.string(),
      servings: z.number(),
      components: z.array(z.object({ food_id: z.string(), quantity_g: z.number() })),
    },
  }, async (args) => toolResult(() => api.previewSavedMeal(ctx, args))());
  server.registerTool('log_saved_meal', {
    description: 'log_saved_meal',
    inputSchema: {
      meal_id: z.string(),
      consumed_servings: z.number(),
      occurred_at: z.string(),
      time_zone: z.string(),
    },
  }, async (args) => toolResult(() => api.previewSavedMealLog(ctx, args))());
  server.registerTool('correct_saved_meal_log', {
    description: 'correct_saved_meal_log',
    inputSchema: {
      entry_id: z.string(),
      expected_version: z.string(),
      consumed_servings: z.number(),
    },
  }, async (args) => toolResult(() => api.previewCorrectSavedMeal(ctx, args))());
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

/**
 * Local Streamable HTTP server for the six A1 tools. Each request gets its own
 * SDK server and transport, which is the stateless mode. The public
 * pages/api/mcp route does not import this module and stays closed.
 */
export async function startLocalMemberMcp(
  api: Api,
  ctx: MemberContext,
  options?: { library?: boolean },
): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const httpServer: Server = createServer(async (req, res) => {
    const server = new McpServer({ name: 'fine-diet-member-local', version: '1.0.0' });
    for (const name of MEMBER_API_V1_TOOLS) {
      server.registerTool(name, {
        description: name,
        inputSchema: TOOL_SCHEMAS[name],
      }, async (args: Record<string, unknown>) => {
        try {
          const result = await dispatchMemberTool(api, ctx, name, args ?? {});
          return { content: [{ type: 'text' as const, text: formatMemberToolText(result) }] };
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Request failed.';
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }], isError: true };
        }
      });
    }
    if (options?.library) registerLibraryTools(server, api, ctx);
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
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const address = httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Local MCP did not bind.');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve, reject) => {
      httpServer.closeAllConnections();
      httpServer.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}

export async function connectLocalMemberMcp(url: string): Promise<Client> {
  const client = new Client({ name: 'fine-diet-member-local-test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(url));
  await client.connect(transport);
  return client;
}
