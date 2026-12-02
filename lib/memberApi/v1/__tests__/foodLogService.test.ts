import { computeQuantities } from '@/lib/units/convert';
import { logDraftJournalId } from '@/lib/logDraft/logDraftIds';
import { MemoryConfirmationStore } from '../confirmationStore';
import { MemoryRateLimiter } from '../rateLimit';
import { createMemberApi, type MemberApiDependencies, type MemberContext, type MemberFood, type MemberJournalRow } from '../foodLogService';
import { dispatchMemberTool } from '../dispatch';

const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CHICKEN = '11111111-1111-4111-8111-111111111111';
const SECRET = '22222222-2222-4222-8222-222222222222';

function food(overrides: Partial<MemberFood> = {}): MemberFood {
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
    ...overrides,
  };
}

function ctx(personId: string, scopes: MemberContext['scopes'] = ['food.read', 'journal.read', 'journal.write']): MemberContext {
  return {
    authUserId: `auth-${personId}`,
    personId,
    connectionId: 'test',
    scopes,
    grantSource: 'entitlement',
  };
}

function harness(options?: {
  grantAllowed?: boolean;
  grantFailed?: boolean;
  takeRate?: MemberApiDependencies['takeRate'];
  commitIdentity?: 'journal' | 'draft';
}) {
  const catalog = new Map<string, MemberFood>([
    [CHICKEN, food()],
    [SECRET, food({ id: SECRET, name: 'Private bar', sourceType: 'user', sourceProvider: 'fine_diet', owner: B } as Partial<MemberFood>)],
  ]);
  const ownedBy = new Map<string, string>([[SECRET, B]]);
  let now = new Date('2026-06-02T15:00:00.000Z');
  let commits = 0;
  const rows = new Map<string, MemberJournalRow>();
  const visible = (id: string, personId: string) => {
    const item = catalog.get(id);
    if (!item) return null;
    const owner = ownedBy.get(id);
    if (owner && owner !== personId) return null;
    if (!owner && (item.sourceProvider === 'off' || item.sourceType === 'user')) return null;
    return item;
  };
  const api = createMemberApi({
    now: () => now,
    lookupGrant: async () => ({
      allowed: options?.grantAllowed !== false,
      failed: options?.grantFailed === true,
    }),
    searchFoods: async (query, personId) => {
      const found: MemberFood[] = [];
      catalog.forEach((item) => {
        if (!visible(item.id, personId)) return;
        if (item.name.toLowerCase().includes(query.toLowerCase())) found.push(item);
      });
      return found;
    },
    getFood: async (id, personId) => visible(id, personId),
    commitDraft: async (_personId, input) => {
      commits += 1;
      const entries = input.entries.map((entry) => {
        const quantity = entry.payload.quantity as number;
        const unit = entry.payload.unit as string;
        const conversion = computeQuantities(unit, quantity, 100, null, { refuseUnknownHousehold: true });
        const row: MemberJournalRow = {
          id: options?.commitIdentity === 'draft'
            ? entry.draftEntryId
            : logDraftJournalId(input.sessionId, entry.draftEntryId),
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
    listIntakeDay: async () => {
      const found: MemberJournalRow[] = [];
      rows.forEach((row) => found.push(row));
      return found;
    },
    getEntry: async (_personId, id) => rows.get(id) ?? null,
    updateEntry: async (_personId, id, patch) => {
      const current = rows.get(id);
      if (!current) return null;
      if (patch.expectedUpdatedAt && current.updatedAt !== patch.expectedUpdatedAt) return null;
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
    takeRate: options?.takeRate,
    store: new MemoryConfirmationStore(),
  });
  return {
    api,
    catalog,
    rows,
    commitCount() { return commits; },
    setNow(value: Date) { now = value; },
  };
}

describe('member API v1 food log', () => {
  const previousSite = process.env.NEXT_PUBLIC_SITE_URL;

  beforeAll(() => {
    process.env.NEXT_PUBLIC_SITE_URL = 'https://fine-diet-member-qa.vercel.app';
  });

  afterAll(() => {
    if (previousSite == null) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = previousSite;
  });

  it('logs 150g as 300 kcal and 15g protein, then corrects and undoes only that entry', async () => {
    const { api, rows } = harness();
    const member = ctx(A);
    const preview = await api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: 150, unit: 'g' }],
      occurred_at: '2026-06-02T03:30:00.000Z',
      time_zone: 'America/Chicago',
    });
    expect(preview.date_local).toBe('2026-06-01');
    expect(preview.items[0].name).toBe('Roasted chicken');
    expect(preview.items[0].consumed).toEqual({
      calories: 300, protein_g: 15, carbs_g: 0, fat_g: 7.5, fiber_g: 0, quantity_g: 150,
    });
    expect(preview.confirmation.path).toBe(`/app/log/confirm/${preview.preview_id}`);
    expect(preview.expires_at).toBe('2026-06-02T15:15:00.000Z');
    expect(preview.confirmation.url).toBe(
      `https://fine-diet-member-qa.vercel.app/app/log/confirm/${preview.preview_id}`,
    );

    await expect(api.commitFoodLog(member, {
      preview_id: preview.preview_id,
      idempotency_key: 'same-key-01',
    })).rejects.toMatchObject({ code: 'unconfirmed' });

    await api.confirmPreview(member, preview.preview_id);
    const committed = await api.commitFoodLog(member, {
      preview_id: preview.preview_id,
      idempotency_key: 'same-key-01',
    }) as { entries: Array<{ id: string; link: { path: string }; consumed: { calories: number; protein_g: number } }> };
    expect(committed.entries[0].consumed).toEqual({
      calories: 300, protein_g: 15, carbs_g: 0, fat_g: 7.5, fiber_g: 0, quantity_g: 150,
    });
    expect(committed.entries[0].link.path).toBe(`/app/log/entry/${committed.entries[0].id}`);

    const day = await api.getFoodLog(member, '2026-06-01');
    expect(day.entries).toHaveLength(1);
    expect(day.totals).toEqual({ calories: 300, protein_g: 15, incomplete: false });

    const correction = await api.correctFoodLogEntry(member, {
      entry_id: committed.entries[0].id,
      expected_version: '2026-06-01T18:00:00.000Z',
      food_id: CHICKEN,
      quantity: 100,
      unit: 'g',
      occurred_at: '2026-06-02T03:30:00.000Z',
      time_zone: 'America/Chicago',
    });
    await api.confirmPreview(member, correction.preview_id);
    const corrected = await api.commitFoodLog(member, {
      preview_id: correction.preview_id,
      idempotency_key: 'correct-key-1',
    }) as { entry: { consumed: { calories: number; protein_g: number }; id: string; version: string } };
    expect(corrected.entry.consumed).toEqual({
      calories: 200, protein_g: 10, carbs_g: 0, fat_g: 5, fiber_g: 0, quantity_g: 100,
    });

    const undo = await api.undoFoodLogEntry(member, {
      entry_id: corrected.entry.id,
      expected_version: corrected.entry.version,
    });
    await api.confirmPreview(member, undo.preview_id);
    const removed = await api.commitFoodLog(member, {
      preview_id: undo.preview_id,
      idempotency_key: 'undo-key-0001',
    });
    expect(removed).toMatchObject({ status: 'removed', entry_id: corrected.entry.id });
    expect(rows.size).toBe(0);
    const after = await api.getFoodLog(member, '2026-06-01');
    expect(after.entries).toEqual([]);
    expect(after.totals.calories).toBe(0);
  });

  it('replays one commit for sequential and parallel retries and conflicts a changed request', async () => {
    const { api, commitCount } = harness();
    const member = ctx(A);
    const preview = await api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: 150, unit: 'g' }],
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    });
    await api.confirmPreview(member, preview.preview_id);
    const key = 'retry-key-01';
    const first = await api.commitFoodLog(member, { preview_id: preview.preview_id, idempotency_key: key });
    for (let i = 0; i < 9; i += 1) {
      await expect(api.commitFoodLog(member, { preview_id: preview.preview_id, idempotency_key: key })).resolves.toEqual(first);
    }
    const parallel = await Promise.all(
      Array.from({ length: 10 }, () => api.commitFoodLog(member, { preview_id: preview.preview_id, idempotency_key: key })),
    );
    expect(parallel.every((receipt) => JSON.stringify(receipt) === JSON.stringify(first))).toBe(true);
    expect(commitCount()).toBe(1);

    const other = await api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: 100, unit: 'g' }],
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    });
    await api.confirmPreview(member, other.preview_id);
    await expect(api.commitFoodLog(member, {
      preview_id: other.preview_id,
      idempotency_key: key,
    })).rejects.toMatchObject({ code: 'conflict' });
    expect(commitCount()).toBe(1);
  });

  it('hides another member food and denies a missing scope or failed grant', async () => {
    const { api } = harness();
    const member = ctx(A);
    await expect(api.previewFoodLog(member, {
      items: [{ food_id: SECRET, quantity: 1, unit: 'serving' }],
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    })).rejects.toMatchObject({ code: 'not_found' });
    const found = await api.searchFoods(member, 'bar', 20);
    expect(found.results).toEqual([]);
    await expect(api.searchFoods(ctx(A, ['journal.read']), 'chicken', 20)).rejects.toMatchObject({ code: 'not_authorized' });

    const denied = harness({ grantFailed: true });
    await expect(denied.api.getFoodLog(ctx(A), '2026-06-01')).rejects.toMatchObject({ code: 'not_authorized' });
  });

  it('rejects non-finite quantity, an unknown measure, a stale catalog, and a stale version', async () => {
    const { api, catalog } = harness();
    const member = ctx(A);
    await expect(api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: Number.NaN, unit: 'g' }],
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    })).rejects.toMatchObject({ code: 'invalid' });
    await expect(api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: -1, unit: 'g' }],
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    })).rejects.toMatchObject({ code: 'invalid' });

    const cup = await api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: 1, unit: 'cup' }],
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    });
    expect(cup.committable).toBe(false);
    await api.confirmPreview(member, cup.preview_id);
    await expect(api.commitFoodLog(member, {
      preview_id: cup.preview_id,
      idempotency_key: 'cup-key-0001',
    })).rejects.toMatchObject({ code: 'invalid' });

    const preview = await api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: 100, unit: 'g' }],
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    });
    catalog.set(CHICKEN, food({ calories: 250, updatedAt: '2026-02-01T00:00:00.000Z' }));
    await api.confirmPreview(member, preview.preview_id);
    await expect(api.commitFoodLog(member, {
      preview_id: preview.preview_id,
      idempotency_key: 'stale-key-01',
    })).rejects.toMatchObject({ code: 'stale' });

    catalog.set(CHICKEN, food());
    const fresh = await api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: 100, unit: 'g' }],
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    });
    await api.confirmPreview(member, fresh.preview_id);
    const committed = await api.commitFoodLog(member, {
      preview_id: fresh.preview_id,
      idempotency_key: 'fresh-key-01',
    }) as { entries: Array<{ id: string }> };
    await expect(api.correctFoodLogEntry(member, {
      entry_id: committed.entries[0].id,
      expected_version: 'not-the-version',
      food_id: CHICKEN,
      quantity: 100,
      unit: 'g',
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    })).rejects.toMatchObject({ code: 'stale' });
  });

  it('dispatches the six tool names in process and still requires confirmation', async () => {
    const { api } = harness();
    const member = ctx(A);
    const preview = await dispatchMemberTool(api, member, 'preview_food_log', {
      items: [{ food_id: CHICKEN, quantity: 150, unit: 'g' }],
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    }) as { preview_id: string };
    await expect(dispatchMemberTool(api, member, 'commit_food_log', {
      preview_id: preview.preview_id,
      idempotency_key: 'tool-key-01',
    })).rejects.toMatchObject({ code: 'unconfirmed' });
    expect(await dispatchMemberTool(api, member, 'search_foods', { q: 'chicken', limit: 5 })).toMatchObject({
      results: [expect.objectContaining({ id: CHICKEN, name: 'Roasted chicken' })],
    });
  });

  it('refuses to correct or undo a grouped meal entry', async () => {
    const { api, rows } = harness();
    rows.set('group-1', {
      id: 'group-1',
      type: 'intake',
      occurredAt: '2026-06-01T18:00:00.000Z',
      updatedAt: '2026-06-01T18:00:00.000Z',
      quantityG: 100,
      payload: { meal_group: { name: 'Lunch' }, calories: 400, quantity: 1 },
    });
    await expect(api.correctFoodLogEntry(ctx(A), {
      entry_id: 'group-1',
      expected_version: '2026-06-01T18:00:00.000Z',
      food_id: CHICKEN,
      quantity: 100,
      unit: 'g',
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    })).rejects.toMatchObject({ code: 'invalid' });
    expect(rows.has('group-1')).toBe(true);
  });

  it('stops the next write after the per-minute write limit', async () => {
    const limiter = new MemoryRateLimiter({ read: 60, write: 1 });
    const { api } = harness({
      takeRate: (personId, bucket, nowMs) => limiter.take(personId, bucket, nowMs),
    });
    const member = ctx(A);
    await api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: 100, unit: 'g' }],
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    });
    await expect(api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: 100, unit: 'g' }],
      occurred_at: '2026-06-01T18:00:00.000Z',
      time_zone: 'America/Chicago',
    })).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('rejects a commit whose journal id is not the draft hash', async () => {
    const { api } = harness({ commitIdentity: 'draft' });
    const member = ctx(A);
    const preview = await api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: 100, unit: 'g' }],
      occurred_at: '2026-06-02T03:30:00.000Z',
      time_zone: 'America/Chicago',
    });
    await api.confirmPreview(member, preview.preview_id);
    await expect(api.commitFoodLog(member, {
      preview_id: preview.preview_id,
      idempotency_key: 'wrong-id-key',
    })).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('keeps a stale correction stale when only protein matches', async () => {
    const { api, rows } = harness();
    const member = ctx(A);
    const preview = await api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: 100, unit: 'g' }],
      occurred_at: '2026-06-02T03:30:00.000Z',
      time_zone: 'America/Chicago',
    });
    await api.confirmPreview(member, preview.preview_id);
    const committed = await api.commitFoodLog(member, {
      preview_id: preview.preview_id,
      idempotency_key: 'partial-key',
    }) as { entries: Array<{ id: string }> };
    const correction = await api.correctFoodLogEntry(member, {
      entry_id: committed.entries[0].id,
      expected_version: '2026-06-01T18:00:00.000Z',
      food_id: CHICKEN,
      quantity: 100,
      unit: 'g',
      occurred_at: '2026-06-02T03:30:00.000Z',
      time_zone: 'America/Chicago',
    });
    const row = rows.get(committed.entries[0].id);
    if (!row) throw new Error('missing row');
    row.payload = { ...row.payload, calories: 1 };
    row.updatedAt = '2026-06-01T18:30:00.000Z';
    await api.confirmPreview(member, correction.preview_id);
    await expect(api.commitFoodLog(member, {
      preview_id: correction.preview_id,
      idempotency_key: 'partial-correct',
    })).rejects.toMatchObject({ code: 'stale' });
    expect(rows.get(committed.entries[0].id)?.payload.calories).toBe(1);
  });

  it('does not recreate an entry that disappeared before undo finished', async () => {
    const { api, rows } = harness();
    const member = ctx(A);
    const preview = await api.previewFoodLog(member, {
      items: [{ food_id: CHICKEN, quantity: 100, unit: 'g' }],
      occurred_at: '2026-06-02T03:30:00.000Z',
      time_zone: 'America/Chicago',
    });
    await api.confirmPreview(member, preview.preview_id);
    const committed = await api.commitFoodLog(member, {
      preview_id: preview.preview_id,
      idempotency_key: 'undo-gap',
    }) as { entries: Array<{ id: string; version: string }> };
    const undo = await api.undoFoodLogEntry(member, {
      entry_id: committed.entries[0].id,
      expected_version: committed.entries[0].version,
    });
    await api.confirmPreview(member, undo.preview_id);
    rows.delete(committed.entries[0].id);
    const removed = await api.commitFoodLog(member, {
      preview_id: undo.preview_id,
      idempotency_key: 'undo-gap-commit',
    }) as { status: string };
    expect(removed.status).toBe('removed');
    expect(rows.size).toBe(0);
  });

  it('does not let food.write confirm or commit a food log', async () => {
    const { api } = harness();
    const writer = ctx(A);
    const foodOnly = ctx(A, ['food.read', 'food.write']);
    const preview = await api.previewFoodLog(writer, {
      items: [{ food_id: CHICKEN, quantity: 100, unit: 'g' }],
      occurred_at: '2026-06-02T03:30:00.000Z',
      time_zone: 'America/Chicago',
    });
    await expect(api.confirmPreview(foodOnly, preview.preview_id)).rejects.toMatchObject({ code: 'not_authorized' });
    await expect(api.commitFoodLog(foodOnly, {
      preview_id: preview.preview_id,
      idempotency_key: 'scope-key',
    })).rejects.toMatchObject({ code: 'not_authorized' });
  });

  it('keeps an external connection when a signed-in member confirms the preview', async () => {
    const { api } = harness();
    const external = ctx(A, ['food.read', 'journal.read', 'journal.write']);
    external.connectionId = 'oauth:grant-1';
    const web = ctx(A, ['food.read', 'journal.read', 'journal.write']);
    web.connectionId = 'web';
    const preview = await api.previewFoodLog(external, {
      items: [{ food_id: CHICKEN, quantity: 100, unit: 'g' }],
      occurred_at: '2026-06-02T03:30:00.000Z',
      time_zone: 'America/Chicago',
    });
    await expect(api.reviewPreview(web, preview.preview_id)).rejects.toMatchObject({ code: 'not_found' });
    await expect(api.reviewSignedInPreview(ctx(B), preview.preview_id)).rejects.toMatchObject({ code: 'not_found' });
    const reviewed = await api.reviewSignedInPreview(web, preview.preview_id);
    expect(reviewed.items[0]?.name).toBe('Roasted chicken');
    await expect(api.confirmPreview(web, preview.preview_id)).rejects.toMatchObject({ code: 'not_found' });
    const confirmed = await api.confirmSignedInPreview(web, preview.preview_id);
    expect(confirmed.connection_id).toBe('oauth:grant-1');
    const committed = await api.commitFoodLog(external, {
      preview_id: preview.preview_id,
      idempotency_key: 'external-confirm',
    }) as { entries: unknown[] };
    expect(committed.entries).toHaveLength(1);
    await expect(api.commitFoodLog(web, {
      preview_id: preview.preview_id,
      idempotency_key: 'web-cannot-commit',
    })).rejects.toMatchObject({ code: 'not_found' });
  });
});
