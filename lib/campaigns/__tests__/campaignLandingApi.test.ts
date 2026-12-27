import { newDesign } from '../emailDesign';
import { createEmptyEmailSequence } from '../campaignLandingTypes';

type SiteRow = {
  id: string;
  key: string;
  status: 'draft' | 'published';
  data: unknown;
  updated_at: string | null;
};

type AuditRow = Record<string, unknown> & { id: string; entity_id: string };

const mockDb = {
  rows: [] as SiteRow[],
  audits: [] as AuditRow[],
  failInsertKey: null as string | null,
  failAudit: false,
  failAuditAfter: null as number | null,
  afterFailedAudit: null as null | (() => void),
  nextId: 1,
};

function mockNextUuid() {
  const n = String(mockDb.nextId++).padStart(12, '0');
  return `00000000-0000-4000-8000-${n}`;
}

jest.mock('@/lib/supabaseServerClient', () => {
  function matches(
    row: Record<string, unknown>,
    filters: Array<{ op: 'eq' | 'like'; column: string; value: unknown }>,
  ) {
    return filters.every((filter) => {
      const current = row[filter.column];
      if (filter.op === 'eq') return current === filter.value;
      const pattern = String(filter.value);
      if (pattern.endsWith('%')) return String(current).startsWith(pattern.slice(0, -1));
      return String(current) === pattern;
    });
  }

  return {
    supabaseAdmin: {
      from(table: string) {
        const filters: Array<{ op: 'eq' | 'like'; column: string; value: unknown }> = [];
        let pendingUpdate: Partial<SiteRow> | null = null;
        let pendingDelete = false;
        let pendingInsert: Record<string, unknown> | null = null;
        const query = {
          select() {
            return query;
          },
          eq(column: string, value: unknown) {
            filters.push({ op: 'eq', column, value });
            return query;
          },
          like(column: string, value: unknown) {
            filters.push({ op: 'like', column, value });
            return query;
          },
          order() {
            const data = table === 'site_content' ? mockDb.rows.filter((row) => matches(row, filters)) : [];
            return Promise.resolve({ data, error: null });
          },
          async maybeSingle() {
            if (pendingInsert) {
              if (table === 'content_audit_log') {
                const entityId = pendingInsert.entity_id;
                if (entityId == null) {
                  return {
                    data: null,
                    error: { message: 'null value in column "entity_id" violates not-null constraint' },
                  };
                }
                if (
                  typeof entityId !== 'string' ||
                  !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(entityId)
                ) {
                  return { data: null, error: { message: 'invalid input syntax for type uuid' } };
                }
                if (
                  mockDb.failAudit ||
                  (mockDb.failAuditAfter !== null && mockDb.audits.length >= mockDb.failAuditAfter)
                ) {
                  mockDb.afterFailedAudit?.();
                  return { data: null, error: { message: 'audit insert failed' } };
                }
                const audit = { ...(pendingInsert as AuditRow), id: mockNextUuid() };
                mockDb.audits.push(audit);
                return { data: audit, error: null };
              }
              const row = pendingInsert as SiteRow;
              if (mockDb.failInsertKey && row.key === mockDb.failInsertKey) {
                return { data: null, error: { message: `forced insert failure for ${row.key}` } };
              }
              if (mockDb.rows.some((existing) => existing.key === row.key && existing.status === row.status)) {
                return { data: null, error: { message: 'duplicate key value violates unique constraint 23505' } };
              }
              const stored = { ...row, id: row.id || mockNextUuid() };
              mockDb.rows.push(stored);
              return { data: stored, error: null };
            }
            const source = table === 'site_content' ? mockDb.rows : mockDb.audits;
            const data = source.find((row) => matches(row as Record<string, unknown>, filters)) ?? null;
            return { data, error: null };
          },
          insert(payload: SiteRow | Record<string, unknown>) {
            pendingInsert = payload as Record<string, unknown>;
            return query;
          },
          update(payload: Partial<SiteRow>) {
            pendingUpdate = payload;
            return query;
          },
          delete() {
            pendingDelete = true;
            return query;
          },
          then(resolve: (value: { data: unknown; error: null }) => unknown) {
            if (pendingDelete) {
              if (table === 'content_audit_log') {
                const deleted = mockDb.audits.filter((row) => matches(row, filters));
                mockDb.audits = mockDb.audits.filter((row) => !matches(row, filters));
                return Promise.resolve(resolve({ data: deleted, error: null }));
              }
              const deleted = mockDb.rows.filter((row) => matches(row, filters));
              mockDb.rows = mockDb.rows.filter((row) => !matches(row, filters));
              return Promise.resolve(resolve({ data: deleted, error: null }));
            }
            if (pendingUpdate) {
              const updated: SiteRow[] = [];
              mockDb.rows = mockDb.rows.map((row) => {
                if (!matches(row, filters)) return row;
                const next = { ...row, ...pendingUpdate };
                updated.push(next);
                return next;
              });
              return Promise.resolve(resolve({ data: updated, error: null }));
            }
            const data =
              table === 'site_content'
                ? mockDb.rows.filter((row) => matches(row, filters))
                : mockDb.audits.filter((row) => matches(row, filters));
            return Promise.resolve(resolve({ data, error: null }));
          },
        };
        return query;
      },
    },
  };
});

import {
  cloneCampaignDraft,
  createCampaignDraft,
  getCampaignCompositionForPreview,
  getCampaignDraftBundle,
  getCampaignEmailsDraft,
  saveCampaignCompositionDraft,
  saveCampaignEmailsDraft,
  saveCampaignLandingDraft,
} from '../campaignLandingApi';

const actorId = 'editor-fixture';

function seedDraft(landingSlug: string, assessmentSlug: string, updatedAt = '2026-12-20T00:00:00.000Z') {
  mockDb.rows.push(
    {
      id: mockNextUuid(),
      key: `campaign:landing:${landingSlug}`,
      status: 'draft',
      updated_at: updatedAt,
      data: {
        landingSlug,
        assessmentSlug,
        title: 'Seed campaign',
        status: 'draft',
        destinationMode: 'first-question',
      },
    },
    {
      id: mockNextUuid(),
      key: `composition:campaign:${landingSlug}`,
      status: 'draft',
      updated_at: updatedAt,
      data: {
        key: `composition:campaign:${landingSlug}`,
        version: 1,
        modules: [
          {
            id: 'hero',
            type: 'hero.standard.v1',
            content: {
              headline: 'Seed headline',
              images: { desktop: '/d.jpg', mobile: '/m.jpg' },
            },
          },
        ],
      },
    },
    {
      id: mockNextUuid(),
      key: `campaign:emails:${landingSlug}`,
      status: 'draft',
      updated_at: updatedAt,
      data: createEmptyEmailSequence(landingSlug, assessmentSlug),
    },
  );
}

beforeEach(() => {
  mockDb.rows = [];
  mockDb.audits = [];
  mockDb.failInsertKey = null;
  mockDb.failAudit = false;
  mockDb.failAuditAfter = null;
  mockDb.afterFailedAudit = null;
  mockDb.nextId = 1;
});

describe('campaign draft adapter write path', () => {
  it('creates isolated landing, composition, and nine no-send email drafts', async () => {
    const result = await createCampaignDraft({
      landingSlug: 'qa-campaign-alpha',
      assessmentSlug: 'gut-check',
      title: 'QA Campaign Alpha',
      actorId,
    });

    expect(result).toEqual({ success: true });
    const bundle = await getCampaignDraftBundle('qa-campaign-alpha');
    expect(bundle?.landing.data.landingSlug).toBe('qa-campaign-alpha');
    expect(bundle?.landing.data.assessmentSlug).toBe('gut-check');
    expect(bundle?.composition?.data.modules).toEqual([]);
    expect(bundle?.emails?.data.emails).toHaveLength(9);
    expect(bundle?.emails?.data.activation).toBe('disabled');
    expect(mockDb.rows.every((row) => row.status === 'draft')).toBe(true);
    expect(mockDb.audits.some((entry) => entry.action === 'campaign.create_draft')).toBe(true);
    expect(mockDb.audits.every((entry) => typeof entry.entity_id === 'string' && entry.entity_id.length > 0)).toBe(
      true,
    );
    expect(mockDb.audits.every((entry) => mockDb.rows.some((row) => row.id === entry.entity_id))).toBe(true);
  });

  it('rejects invalid create slugs without writing', async () => {
    const result = await createCampaignDraft({
      landingSlug: 'Not A Slug',
      assessmentSlug: 'gut-check',
      title: 'Invalid',
      actorId,
    });
    expect(result.success).toBe(false);
    expect(mockDb.rows).toHaveLength(0);
  });

  it('rejects a duplicate landing slug', async () => {
    seedDraft('qa-campaign-alpha', 'gut-check');
    const result = await createCampaignDraft({
      landingSlug: 'qa-campaign-alpha',
      assessmentSlug: 'baseline-readiness',
      title: 'Duplicate',
      actorId,
    });
    expect(result).toEqual({
      success: false,
      error: 'A draft campaign with this landing slug already exists',
    });
  });

  it('saves metadata, reloads it, and clones onto a new landing slug', async () => {
    await createCampaignDraft({
      landingSlug: 'qa-campaign-alpha',
      assessmentSlug: 'gut-check',
      title: 'QA Campaign Alpha',
      actorId,
    });

    const created = await getCampaignDraftBundle('qa-campaign-alpha');
    const save = await saveCampaignLandingDraft({
      record: {
        ...created!.landing.data,
        title: 'QA Campaign Alpha edited',
        notes: 'Edited in isolated mock store',
      },
      actorId,
      expectedUpdatedAt: created!.landing.updatedAt,
    });
    expect(save.success).toBe(true);

    const reloaded = await getCampaignDraftBundle('qa-campaign-alpha');
    expect(reloaded?.landing.data.title).toBe('QA Campaign Alpha edited');
    expect(reloaded?.landing.data.notes).toBe('Edited in isolated mock store');

    const cloned = await cloneCampaignDraft({
      sourceLandingSlug: 'qa-campaign-alpha',
      landingSlug: 'qa-campaign-beta',
      actorId,
    });
    expect(cloned).toEqual({ success: true });

    const cloneBundle = await getCampaignDraftBundle('qa-campaign-beta');
    expect(cloneBundle?.landing.data.landingSlug).toBe('qa-campaign-beta');
    expect(cloneBundle?.landing.data.assessmentSlug).toBe('gut-check');
    expect(cloneBundle?.emails?.data.landingSlug).toBe('qa-campaign-beta');
    expect(cloneBundle?.emails?.data.activation).toBe('disabled');
    expect(await getCampaignDraftBundle('qa-campaign-alpha')).not.toBeNull();
  });

  it('rejects clone onto an existing slug and invalid clone slugs', async () => {
    seedDraft('qa-campaign-alpha', 'gut-check');
    expect(
      await cloneCampaignDraft({
        sourceLandingSlug: 'qa-campaign-alpha',
        landingSlug: 'qa-campaign-alpha',
        actorId,
      }),
    ).toEqual({
      success: false,
      error: 'A draft campaign with this landing slug already exists',
    });
    expect(
      await cloneCampaignDraft({
        sourceLandingSlug: 'qa-campaign-alpha',
        landingSlug: 'nope_slug',
        actorId,
      }),
    ).toMatchObject({ success: false });
  });

  it('detects a stale draft version and leaves the stored record unchanged', async () => {
    seedDraft('qa-campaign-alpha', 'gut-check', '2026-12-20T01:00:00.000Z');
    const result = await saveCampaignLandingDraft({
      record: {
        landingSlug: 'qa-campaign-alpha',
        assessmentSlug: 'gut-check',
        title: 'Stale write',
        status: 'draft',
        destinationMode: 'first-question',
      },
      actorId,
      expectedUpdatedAt: '2026-12-19T00:00:00.000Z',
    });

    expect(result).toMatchObject({ success: false, conflict: true });
    const bundle = await getCampaignDraftBundle('qa-campaign-alpha');
    expect(bundle?.landing.data.title).toBe('Seed campaign');
  });

  it('rejects a missing version token on an existing draft', async () => {
    seedDraft('qa-campaign-alpha', 'gut-check');
    const result = await saveCampaignLandingDraft({
      record: {
        landingSlug: 'qa-campaign-alpha',
        assessmentSlug: 'gut-check',
        title: 'No version',
        status: 'draft',
        destinationMode: 'first-question',
      },
      actorId,
    });
    expect(result).toMatchObject({ success: false, conflict: true });
    expect((await getCampaignDraftBundle('qa-campaign-alpha'))?.landing.data.title).toBe('Seed campaign');
  });

  it('lets only one concurrent editor win an atomic version check', async () => {
    seedDraft('qa-campaign-alpha', 'gut-check', '2026-12-20T01:00:00.000Z');
    const [first, second] = await Promise.all([
      saveCampaignLandingDraft({
        record: {
          landingSlug: 'qa-campaign-alpha',
          assessmentSlug: 'gut-check',
          title: 'Writer A',
          status: 'draft',
          destinationMode: 'first-question',
        },
        actorId,
        expectedUpdatedAt: '2026-12-20T01:00:00.000Z',
      }),
      saveCampaignLandingDraft({
        record: {
          landingSlug: 'qa-campaign-alpha',
          assessmentSlug: 'gut-check',
          title: 'Writer B',
          status: 'draft',
          destinationMode: 'first-question',
        },
        actorId: 'editor-b',
        expectedUpdatedAt: '2026-12-20T01:00:00.000Z',
      }),
    ]);

    const successes = [first, second].filter((result) => result.success);
    const conflicts = [first, second].filter((result) => !result.success && result.conflict);
    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(1);
    const title = (await getCampaignDraftBundle('qa-campaign-alpha'))?.landing.data.title;
    expect(['Writer A', 'Writer B']).toContain(title);
  });

  it('rolls back a create when the composition insert fails', async () => {
    mockDb.failInsertKey = 'composition:campaign:qa-campaign-alpha';
    const result = await createCampaignDraft({
      landingSlug: 'qa-campaign-alpha',
      assessmentSlug: 'gut-check',
      title: 'QA Campaign Alpha',
      actorId,
    });
    expect(result.success).toBe(false);
    expect(mockDb.rows).toHaveLength(0);
  });

  it('rolls back a clone when the email insert fails', async () => {
    seedDraft('qa-campaign-alpha', 'gut-check');
    mockDb.failInsertKey = 'campaign:emails:qa-campaign-beta';
    const result = await cloneCampaignDraft({
      sourceLandingSlug: 'qa-campaign-alpha',
      landingSlug: 'qa-campaign-beta',
      actorId,
    });
    expect(result.success).toBe(false);
    expect(mockDb.rows.filter((row) => row.key.includes('qa-campaign-beta'))).toHaveLength(0);
    expect(await getCampaignDraftBundle('qa-campaign-alpha')).not.toBeNull();
  });

  it('does not delete another writer’s partial leftover campaign', async () => {
    mockDb.rows.push({
      id: mockNextUuid(),
      key: 'campaign:landing:qa-campaign-alpha',
      status: 'draft',
      updated_at: '2026-12-20T00:00:00.000Z',
      data: {
        landingSlug: 'qa-campaign-alpha',
        assessmentSlug: 'gut-check',
        title: 'Partial leftover',
        status: 'draft',
        destinationMode: 'first-question',
      },
    });

    const result = await createCampaignDraft({
      landingSlug: 'qa-campaign-alpha',
      assessmentSlug: 'gut-check',
      title: 'Recovered campaign',
      actorId,
    });
    expect(result.success).toBe(false);
    expect(String((result as { error: string }).error)).toMatch(/incomplete campaign draft/i);
    expect(mockDb.rows).toHaveLength(1);
    expect((mockDb.rows[0].data as { title: string }).title).toBe('Partial leftover');
  });

  it('lets only one concurrent create win the same landing slug', async () => {
    const [first, second] = await Promise.all([
      createCampaignDraft({
        landingSlug: 'qa-campaign-alpha',
        assessmentSlug: 'gut-check',
        title: 'Writer A',
        actorId,
      }),
      createCampaignDraft({
        landingSlug: 'qa-campaign-alpha',
        assessmentSlug: 'baseline-readiness',
        title: 'Writer B',
        actorId: 'editor-b',
      }),
    ]);

    const successes = [first, second].filter((result) => result.success);
    expect(successes).toHaveLength(1);
    const bundle = await getCampaignDraftBundle('qa-campaign-alpha');
    expect(bundle?.composition).not.toBeNull();
    expect(bundle?.emails?.data.emails).toHaveLength(9);
    expect(mockDb.rows.filter((row) => row.key.includes('qa-campaign-alpha'))).toHaveLength(3);
  });

  it('does not restore over a later editor after an audit failure', async () => {
    seedDraft('qa-campaign-alpha', 'gut-check', '2026-12-20T01:00:00.000Z');
    mockDb.failAudit = true;
    mockDb.afterFailedAudit = () => {
      mockDb.rows = mockDb.rows.map((row) =>
        row.key === 'campaign:landing:qa-campaign-alpha'
          ? {
              ...row,
              updated_at: '2026-12-20T03:00:00.000Z',
              data: { ...(row.data as object), title: 'Writer B later save' },
            }
          : row,
      );
    };

    const result = await saveCampaignLandingDraft({
      record: {
        landingSlug: 'qa-campaign-alpha',
        assessmentSlug: 'gut-check',
        title: 'Writer A',
        status: 'draft',
        destinationMode: 'first-question',
      },
      actorId,
      expectedUpdatedAt: '2026-12-20T01:00:00.000Z',
    });

    expect(result.success).toBe(false);
    expect(String((result as { error: string }).error)).toMatch(/conditional rollback skipped/i);
    const bundle = await getCampaignDraftBundle('qa-campaign-alpha');
    expect(bundle?.landing.data.title).toBe('Writer B later save');
    expect(bundle?.landing.updatedAt).toBe('2026-12-20T03:00:00.000Z');
  });

  it('rejects a null audit entity_id under the production NOT NULL rule', async () => {
    const { supabaseAdmin } = jest.requireMock('@/lib/supabaseServerClient') as {
      supabaseAdmin: { from: (table: string) => { insert: (payload: Record<string, unknown>) => { select: () => { maybeSingle: () => Promise<{ error: { message: string } | null }> } } } };
    };
    const result = await supabaseAdmin
      .from('content_audit_log')
      .insert({ action: 'campaign.landing.save_draft', entity_id: null })
      .select()
      .maybeSingle();
    expect(result.error?.message).toMatch(/not-null/i);
  });

  it('rolls back a landing save when the audit insert fails', async () => {
    seedDraft('qa-campaign-alpha', 'gut-check', '2026-12-20T01:00:00.000Z');
    mockDb.failAudit = true;
    const result = await saveCampaignLandingDraft({
      record: {
        landingSlug: 'qa-campaign-alpha',
        assessmentSlug: 'gut-check',
        title: 'Should roll back',
        status: 'draft',
        destinationMode: 'first-question',
      },
      actorId,
      expectedUpdatedAt: '2026-12-20T01:00:00.000Z',
    });
    expect(result.success).toBe(false);
    expect(String((result as { error: string }).error)).toMatch(/audit log/i);
    const bundle = await getCampaignDraftBundle('qa-campaign-alpha');
    expect(bundle?.landing.data.title).toBe('Seed campaign');
    expect(bundle?.landing.updatedAt).toBe('2026-12-20T01:00:00.000Z');
    expect(mockDb.audits).toHaveLength(0);
  });

  it('rejects invalid landing metadata', async () => {
    const result = await saveCampaignLandingDraft({
      record: {
        landingSlug: 'qa-campaign-alpha',
        assessmentSlug: 'gut-check',
        title: '',
        status: 'draft',
        destinationMode: 'first-question',
      },
      actorId,
    });
    expect(result.success).toBe(false);
    expect(mockDb.rows).toHaveLength(0);
  });

  it('rejects unknown module types and drops invalid module content from preview', async () => {
    seedDraft('qa-campaign-alpha', 'gut-check');

    const unknown = await saveCampaignCompositionDraft({
      landingSlug: 'qa-campaign-alpha',
      composition: {
        modules: [{ id: 'bad', type: 'not-a-module', content: {} }],
      },
      actorId,
      expectedUpdatedAt: '2026-12-20T00:00:00.000Z',
    });
    expect(unknown.success).toBe(false);

    mockDb.rows = mockDb.rows.map((row) =>
      row.key === 'composition:campaign:qa-campaign-alpha'
        ? {
            ...row,
            data: {
              key: 'composition:campaign:qa-campaign-alpha',
              version: 1,
              modules: [
                {
                  id: 'hero',
                  type: 'hero.standard.v1',
                  content: { headline: 'Missing images' },
                },
                {
                  id: 'ok',
                  type: 'hero.standard.v1',
                  content: {
                    headline: 'Valid hero',
                    images: { desktop: '/d.jpg', mobile: '/m.jpg' },
                  },
                },
              ],
            },
          }
        : row,
    );

    const preview = await getCampaignCompositionForPreview('qa-campaign-alpha');
    expect(preview?.modules).toHaveLength(1);
    expect(preview?.modules[0].id).toBe('ok');
  });

  it('forces email drafts to stay no-send and rejects activation', async () => {
    seedDraft('qa-campaign-alpha', 'gut-check');
    const sequence = createEmptyEmailSequence('qa-campaign-alpha', 'gut-check');

    const enabled = await saveCampaignEmailsDraft({
      sequence: { ...sequence, activation: 'enabled' as 'disabled' },
      actorId,
      expectedUpdatedAt: '2026-12-20T00:00:00.000Z',
    });
    expect(enabled.success).toBe(true);
    expect((await getCampaignEmailsDraft('qa-campaign-alpha'))?.data.activation).toBe('disabled');

    const afterEnable = await getCampaignEmailsDraft('qa-campaign-alpha');
    const saved = await saveCampaignEmailsDraft({
      sequence: {
        ...sequence,
        emails: sequence.emails.map((email) =>
          email.key === 'T0' ? { ...email, subject: 'Updated transactional subject' } : email,
        ),
      },
      actorId,
      expectedUpdatedAt: afterEnable?.updatedAt,
    });
    expect(saved.success).toBe(true);

    const reloaded = await getCampaignEmailsDraft('qa-campaign-alpha');
    expect(reloaded?.data.activation).toBe('disabled');
    expect(reloaded?.data.deliveryStatus).toBe('not-configured');
    expect(reloaded?.data.senderVerified).toBe(false);
    expect(reloaded?.data.emails.find((email) => email.key === 'T0')?.category).toBe('transactional');
    expect(reloaded?.data.emails.find((email) => email.key === 'E1')?.category).toBe('education');
    expect(reloaded?.data.emails.find((email) => email.key === 'T0')?.subject).toBe(
      'Updated transactional subject',
    );
  });

  it('retries a create cleanly after a mid-write rollback', async () => {
    mockDb.failInsertKey = 'composition:campaign:qa-campaign-alpha';
    const failed = await createCampaignDraft({
      landingSlug: 'qa-campaign-alpha',
      assessmentSlug: 'gut-check',
      title: 'QA Campaign Alpha',
      actorId,
    });
    expect(failed.success).toBe(false);
    expect(mockDb.rows).toHaveLength(0);
    expect(mockDb.audits).toHaveLength(0);

    mockDb.failInsertKey = null;
    const retried = await createCampaignDraft({
      landingSlug: 'qa-campaign-alpha',
      assessmentSlug: 'gut-check',
      title: 'QA Campaign Alpha',
      actorId,
    });
    expect(retried).toEqual({ success: true });
    expect(mockDb.rows).toHaveLength(3);
    expect(mockDb.audits).toHaveLength(4);
    expect(mockDb.audits.every((entry) => mockDb.rows.some((row) => row.id === entry.entity_id))).toBe(true);
  });

  it('rolls back owned rows and audits when a later create audit fails', async () => {
    mockDb.failAuditAfter = 2;
    const result = await createCampaignDraft({
      landingSlug: 'qa-campaign-alpha',
      assessmentSlug: 'gut-check',
      title: 'QA Campaign Alpha',
      actorId,
    });
    expect(result.success).toBe(false);
    expect(String((result as { error: string }).error)).toMatch(/audit log/i);
    expect(mockDb.rows).toHaveLength(0);
    expect(mockDb.audits).toHaveLength(0);
  });

  it('lets only one concurrent clone win the same target slug', async () => {
    seedDraft('qa-campaign-alpha', 'gut-check');
    const [first, second] = await Promise.all([
      cloneCampaignDraft({
        sourceLandingSlug: 'qa-campaign-alpha',
        landingSlug: 'qa-campaign-beta',
        actorId,
      }),
      cloneCampaignDraft({
        sourceLandingSlug: 'qa-campaign-alpha',
        landingSlug: 'qa-campaign-beta',
        actorId: 'editor-b',
      }),
    ]);

    const successes = [first, second].filter((result) => result.success);
    expect(successes).toHaveLength(1);
    expect(mockDb.rows.filter((row) => row.key.includes('qa-campaign-beta'))).toHaveLength(3);
    expect(await getCampaignDraftBundle('qa-campaign-alpha')).not.toBeNull();
    expect((await getCampaignDraftBundle('qa-campaign-beta'))?.emails?.data.activation).toBe('disabled');
  });
});

it('round trips and clones a design without changing other drafts or bypassing stale checks', async () => {
  seedDraft('qa-campaign-alpha', 'gut-check');
  const slug = 'qa-campaign-alpha';
  const before = (await getCampaignEmailsDraft(slug))!;
  const sequence = createEmptyEmailSequence(slug, 'gut-check');
  sequence.emails[1].design = {
    ...newDesign(),
    modules: ['two', 'one'].map(id => ({
      type: 'spacer', id, height: 8, surface: 'theme', top: 0, bottom: 0, inset: 0,
    })),
  };
  const args = { sequence, actorId, expectedUpdatedAt: before.updatedAt };
  expect((await saveCampaignEmailsDraft(args)).success).toBe(true);
  expect(mockDb.audits.some(a => a.action === 'campaign.emails.save_draft')).toBe(true);
  expect(await saveCampaignEmailsDraft(args)).toMatchObject({success: false, conflict: true});
  expect((await getCampaignEmailsDraft(slug))?.data).toEqual(sequence);
  const target = 'qa-campaign-beta';
  expect((await cloneCampaignDraft({sourceLandingSlug: slug, landingSlug: target, actorId})).success).toBe(true);
  expect((await getCampaignEmailsDraft(target))?.data).toEqual({...sequence, landingSlug: target});
});

it('does not replace a future design with blank emails during clone', async () => {
  seedDraft('qa-campaign-alpha', 'gut-check');
  const row = mockDb.rows.find(r => r.key.startsWith('campaign:emails:'))!;
  const data = row.data as ReturnType<typeof createEmptyEmailSequence>;
  Object.assign(data.emails[1], {design: {version: 2}});
  const result = await cloneCampaignDraft({sourceLandingSlug:'qa-campaign-alpha', landingSlug:'qa-campaign-beta', actorId});
  expect(result.success).toBe(false);
  expect(mockDb.rows).toHaveLength(3);
});
