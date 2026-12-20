import { createEmptyEmailSequence } from '../campaignLandingTypes';

type SiteRow = {
  key: string;
  status: 'draft' | 'published';
  data: unknown;
  updated_at: string | null;
};

const mockDb = {
  rows: [] as SiteRow[],
  audits: [] as Record<string, unknown>[],
};

jest.mock('@/lib/supabaseServerClient', () => {
  function matches(row: SiteRow, filters: Array<{ op: 'eq' | 'like'; column: string; value: unknown }>) {
    return filters.every((filter) => {
      const current = row[filter.column as keyof SiteRow];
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
            const data = table === 'site_content' ? mockDb.rows.find((row) => matches(row, filters)) ?? null : null;
            return { data, error: null };
          },
          async upsert(payload: SiteRow) {
            const index = mockDb.rows.findIndex((row) => row.key === payload.key && row.status === payload.status);
            if (index >= 0) mockDb.rows[index] = { ...mockDb.rows[index], ...payload };
            else mockDb.rows.push({ ...payload });
            return { error: null };
          },
          async insert(payload: Record<string, unknown>) {
            mockDb.audits.push(payload);
            return { error: null };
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
    });
    expect(enabled.success).toBe(true);
    expect((await getCampaignEmailsDraft('qa-campaign-alpha'))?.data.activation).toBe('disabled');

    const saved = await saveCampaignEmailsDraft({
      sequence: {
        ...sequence,
        emails: sequence.emails.map((email) =>
          email.key === 'T0' ? { ...email, subject: 'Updated transactional subject' } : email,
        ),
      },
      actorId,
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
});
