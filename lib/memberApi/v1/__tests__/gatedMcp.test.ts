import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { logDraftJournalId } from '@/lib/logDraft/logDraftIds';
import type { OauthProvider } from '@/lib/memberApi/oauth/provider';
import { externalConnectionId } from '@/lib/memberApi/oauth/resourceServer';
import { computeQuantities } from '@/lib/units/convert';

import { MemoryConfirmationStore } from '../confirmationStore';
import { externalToolNames } from '../externalTools';
import { createMemberApi, type MemberContext, type MemberFood, type MemberJournalRow } from '../foodLogService';
import { startGatedMemberMcp } from '../gatedMcpTransport';

const RESOURCE = 'https://member.example.test/api/mcp';
const PERSON_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PERSON_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CHICKEN = '11111111-1111-4111-8111-111111111111';

const REQUIRED_INPUTS: Record<string, string[]> = {
  search_foods: ['q'],
  get_food_log: ['date'],
  preview_food_log: ['items', 'occurred_at', 'time_zone'],
  commit_food_log: ['preview_id', 'idempotency_key'],
  correct_food_log_entry: ['entry_id', 'expected_version', 'food_id', 'quantity', 'unit', 'occurred_at', 'time_zone'],
  undo_food_log_entry: ['entry_id', 'expected_version'],
};

function token(scope: string, accountId: string, aud: string = RESOURCE) {
  return {
    accountId,
    clientId: 'synthetic-public',
    grantId: `grant-${accountId}`,
    scope,
    aud,
    isExpired: false,
  };
}

function provider(): OauthProvider {
  const rows = new Map<string, ReturnType<typeof token>>([
    ['opaque-food-a', token('food.read', 'auth-a')],
    ['opaque-journal-b', token('journal.write', 'auth-b')],
    ['opaque-member-a', token('food.read journal.read journal.write', 'auth-a')],
    ['opaque-food-write', token('food.write', 'auth-a')],
    ['opaque-other', token('food.read', 'auth-a', 'https://member.example.test/api/other')],
  ]);
  return {
    AccessToken: {
      async find(presented: string) {
        return rows.get(presented);
      },
    },
  } as unknown as OauthProvider;
}

describe('gated member MCP transport', () => {
  const previousCanary = process.env.MEMBER_CANARY_AUTH_USER_ID;

  beforeAll(() => {
    process.env.MEMBER_CANARY_AUTH_USER_ID = 'auth-a';
  });

  afterAll(() => {
    if (previousCanary === undefined) delete process.env.MEMBER_CANARY_AUTH_USER_ID;
    else process.env.MEMBER_CANARY_AUTH_USER_ID = previousCanary;
  });

  it('keeps external tools inside the token scopes and the token person', () => {
    expect(externalToolNames(['food.read'])).toEqual(['search_foods']);
    expect(externalToolNames(['journal.write'])).toEqual([
      'preview_food_log',
      'commit_food_log',
      'correct_food_log_entry',
      'undo_food_log_entry',
    ]);
    expect(externalToolNames(['food.read', 'food.write', 'plan.write', 'grocery.write'])).toEqual(['search_foods']);
  });

  it('serves only the permitted manifest and refuses another account, a JWT, and food.write', async () => {
    const seen: string[] = [];
    const api = createMemberApi({
      now: () => new Date('2026-06-02T15:00:00.000Z'),
      lookupGrant: async () => ({ allowed: true }),
      searchFoods: async (_query, personId) => {
        seen.push(personId);
        return [];
      },
      getFood: async () => null,
      commitDraft: async () => { throw new Error('unused'); },
      listIntakeDay: async () => [],
      getEntry: async () => null,
      updateEntry: async () => null,
      deleteEntry: async () => false,
      store: new MemoryConfirmationStore(),
    });
    const gated = await startGatedMemberMcp({
      api,
      provider: provider(),
      resource: RESOURCE,
      resolvePerson: async (authUserId) => ({
        personId: authUserId === 'auth-a' ? PERSON_A : authUserId === 'auth-b' ? PERSON_B : null,
      }),
      resolveJournal: async () => ({ allowed: true, grantSource: 'entitlement' }),
    });
    const connect = async (bearer: string) => {
      const client = new Client({ name: 'gated-test', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(gated.url), {
        requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
      });
      await client.connect(transport);
      return client;
    };
    try {
      const cookieOnly = await fetch(gated.url, { headers: { cookie: 'sb-access-token=session' } });
      expect(cookieOnly.status).toBe(401);
      const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYXV0aGVudGljYXRlZCJ9.signature';
      const jwtResponse = await fetch(gated.url, { headers: { Authorization: `Bearer ${jwt}` } });
      expect(jwtResponse.status).toBe(401);

      const food = await connect('opaque-food-a');
      const listed = await food.listTools();
      expect(listed.tools.map((tool) => tool.name)).toEqual(['search_foods']);
      await food.callTool({
        name: 'search_foods',
        arguments: { q: 'oats', person_id: PERSON_B },
      });
      expect(seen).toEqual([PERSON_A]);

      await expect(connect('opaque-journal-b')).rejects.toThrow();
      await expect(connect('opaque-food-write')).rejects.toThrow();
      await expect(connect('opaque-other')).rejects.toThrow();
      await food.close();
    } finally {
      await gated.close();
    }
  });

  it('requires the correction inputs and completes correction, confirmation, commit, and undo', async () => {
    const { api, rows } = journalApi();
    const member: MemberContext = {
      authUserId: 'auth-a',
      personId: PERSON_A,
      connectionId: externalConnectionId('grant-auth-a'),
      scopes: ['food.read', 'journal.read', 'journal.write'],
      grantSource: 'entitlement',
    };
    const gated = await startGatedMemberMcp({
      api,
      provider: provider(),
      resource: RESOURCE,
      resolvePerson: async (authUserId) => ({
        personId: authUserId === 'auth-a' ? PERSON_A : null,
      }),
      resolveJournal: async () => ({ allowed: true, grantSource: 'entitlement' }),
    });
    const client = new Client({ name: 'gated-correction', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(gated.url), {
      requestInit: { headers: { Authorization: 'Bearer opaque-member-a' } },
    });
    await client.connect(transport);
    try {
      const listed = await client.listTools();
      const schemas = Object.fromEntries(listed.tools.map((tool) => [tool.name, tool.inputSchema as {
        required?: string[];
        properties?: Record<string, { items?: { required?: string[] } }>;
      }]));
      expect(Object.keys(schemas).sort()).toEqual(Object.keys(REQUIRED_INPUTS).sort());
      for (const [name, required] of Object.entries(REQUIRED_INPUTS)) {
        const schema = schemas[name];
        expect([...(schema.required ?? [])].sort()).toEqual([...required].sort());
        expect(schema.properties).toHaveProperty('person_id');
      }
      const previewItems = schemas.preview_food_log.properties?.items?.items;
      expect(previewItems.required).toEqual(expect.arrayContaining(['food_id', 'quantity', 'unit']));

      const rejected = await client.callTool({
        name: 'correct_food_log_entry',
        arguments: { entry_id: 'missing', expected_version: '2026-06-01T18:00:00.000Z' },
      });
      expect(rejected.isError).toBe(true);
      expect((rejected.content as Array<{ text: string }>)[0].text).toMatch(/food_id/);

      const occurred = {
        occurred_at: '2026-06-02T03:30:00.000Z',
        time_zone: 'America/Chicago',
      };
      const preview = toolJson(await client.callTool({
        name: 'preview_food_log',
        arguments: {
          items: [{ food_id: CHICKEN, quantity: 150, unit: 'g' }],
          ...occurred,
        },
      }));
      await api.confirmPreview(member, preview.preview_id);
      const committed = toolJson(await client.callTool({
        name: 'commit_food_log',
        arguments: { preview_id: preview.preview_id, idempotency_key: 'gated-commit-1' },
      }));
      expect(committed.entries[0].consumed).toMatchObject({ calories: 300, protein_g: 15, quantity_g: 150 });

      const correction = toolJson(await client.callTool({
        name: 'correct_food_log_entry',
        arguments: {
          entry_id: committed.entries[0].id,
          expected_version: committed.entries[0].version,
          food_id: CHICKEN,
          quantity: 100,
          unit: 'g',
          ...occurred,
        },
      }));
      expect(correction.confirmation.path).toContain('/app/log/confirm/');
      await api.confirmPreview(member, correction.preview_id);
      const corrected = toolJson(await client.callTool({
        name: 'commit_food_log',
        arguments: { preview_id: correction.preview_id, idempotency_key: 'gated-correct-1' },
      }));
      expect(corrected.status).toBe('corrected');
      expect(corrected.entry.consumed).toMatchObject({ calories: 200, protein_g: 10, quantity_g: 100 });

      const undo = toolJson(await client.callTool({
        name: 'undo_food_log_entry',
        arguments: {
          entry_id: corrected.entry.id,
          expected_version: corrected.entry.version,
        },
      }));
      await api.confirmPreview(member, undo.preview_id);
      const removed = toolJson(await client.callTool({
        name: 'commit_food_log',
        arguments: { preview_id: undo.preview_id, idempotency_key: 'gated-undo-0001' },
      }));
      expect(removed).toMatchObject({ status: 'removed', entry_id: corrected.entry.id });
      expect(rows.size).toBe(0);
      const day = toolJson(await client.callTool({
        name: 'get_food_log',
        arguments: { date: '2026-06-01' },
      }));
      expect(day.entries).toEqual([]);
    } finally {
      await client.close();
      await gated.close();
    }
  });
});

function toolJson(result: { content?: unknown }): {
  preview_id: string;
  confirmation: { path: string };
  entries: Array<{ id: string; version: string; consumed: { calories: number; protein_g: number; quantity_g: number } }>;
  entry: { id: string; version: string; consumed: { calories: number; protein_g: number; quantity_g: number } };
  status: string;
  entry_id: string;
} {
  const content = result.content as Array<{ text: string }>;
  const text = content[0].text;
  return JSON.parse(text.slice(text.indexOf('{')));
}

function journalFood(): MemberFood {
  return {
    id: CHICKEN,
    name: 'Roasted chicken',
    brandName: null,
    servingSizeG: 100,
    servingUnit: 'g',
    measures: [],
    calories: 200,
    proteinG: 10,
    carbsG: 0,
    fatG: 5,
    fiberG: 0,
    sourceType: 'common',
    sourceProvider: 'usda',
    confidence: 'high',
    verified: true,
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function journalApi() {
  const rows = new Map<string, MemberJournalRow>();
  const api = createMemberApi({
    now: () => new Date('2026-06-02T15:00:00.000Z'),
    lookupGrant: async () => ({ allowed: true }),
    searchFoods: async () => [journalFood()],
    getFood: async (id) => id === CHICKEN ? journalFood() : null,
    commitDraft: async (_personId, input) => {
      const entries = input.entries.map((entry) => {
        const quantity = entry.payload.quantity as number;
        const unit = entry.payload.unit as string;
        const conversion = computeQuantities(unit, quantity, 100, null, { refuseUnknownHousehold: true });
        const row: MemberJournalRow = {
          id: logDraftJournalId(input.sessionId, entry.draftEntryId),
          type: 'intake',
          occurredAt: input.occurredAt,
          updatedAt: '2026-06-01T18:00:00.000Z',
          quantityG: conversion.quantityG,
          payload: {
            ...entry.payload,
            quantity: conversion.servingQty,
            unit: conversion.unit,
            log_draft_entry_id: entry.draftEntryId,
            consumed_day: { date_local: '2026-06-01', time_zone: input.requestTimeZone },
          },
        };
        rows.set(row.id, row);
        return row;
      });
      return { entries, alreadyCommitted: false };
    },
    listIntakeDay: async () => [...rows.values()],
    getEntry: async (_personId, id) => rows.get(id) ?? null,
    updateEntry: async (_personId, id, patch) => {
      const current = rows.get(id);
      if (!current || (patch.expectedUpdatedAt && current.updatedAt !== patch.expectedUpdatedAt)) return null;
      const quantity = patch.payload.quantity as number;
      const unit = patch.payload.unit as string;
      const conversion = computeQuantities(unit, quantity, 100, null, { refuseUnknownHousehold: true });
      const next: MemberJournalRow = {
        ...current,
        occurredAt: patch.occurredAt?.toISOString() ?? current.occurredAt,
        updatedAt: '2026-06-01T19:00:00.000Z',
        quantityG: conversion.quantityG,
        payload: {
          ...patch.payload,
          quantity: conversion.servingQty,
          consumed_day: { date_local: '2026-06-01', time_zone: patch.requestTimeZone },
        },
      };
      rows.set(id, next);
      return next;
    },
    deleteEntry: async (_personId, id, expected) => {
      const current = rows.get(id);
      if (!current || (expected && current.updatedAt !== expected)) return false;
      rows.delete(id);
      return true;
    },
    store: new MemoryConfirmationStore(),
  });
  return { api, rows };
}
