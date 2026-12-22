import { createEmptyEmailSequence } from '../campaignLandingTypes';

type SiteRow = {
  id: string;
  key: string;
  status: 'draft' | 'published';
  data: Record<string, unknown>;
  updated_at: string | null;
};

type AuditRow = Record<string, unknown> & { id: string; entity_id: string };

const mockDb = {
  rows: [] as SiteRow[],
  audits: [] as AuditRow[],
  nextId: 1,
  rpcCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  failRpc: null as string | null,
};

function mockNextUuid() {
  const n = String(mockDb.nextId++).padStart(12, '0');
  return `00000000-0000-4000-8000-${n}`;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

jest.mock('@/lib/supabaseServerClient', () => {
  function matches(
    row: Record<string, unknown>,
    filters: Array<{ op: 'eq' | 'in'; column: string; value: unknown }>,
  ) {
    return filters.every((filter) => {
      const current = row[filter.column];
      if (filter.op === 'eq') return current === filter.value;
      return Array.isArray(filter.value) && filter.value.includes(current);
    });
  }

  function publish(args: Record<string, unknown>) {
    const slug = String(args.p_landing_slug);
    const landing = mockDb.rows.find((row) => row.key === `campaign:landing:${slug}` && row.status === 'draft');
    const composition = mockDb.rows.find(
      (row) => row.key === `composition:campaign:${slug}` && row.status === 'draft',
    );
    if (!landing) return { data: null, error: { message: 'draft landing not found', code: 'P0002' } };
    if (!composition) return { data: null, error: { message: 'draft composition not found', code: 'P0002' } };
    if (
      landing.updated_at !== args.p_expected_landing_updated_at ||
      composition.updated_at !== args.p_expected_composition_updated_at
    ) {
      return { data: null, error: { message: 'draft version conflict', code: '40001' } };
    }
    if (
      JSON.stringify(landing.data) !== JSON.stringify(args.p_expected_landing) ||
      JSON.stringify(composition.data) !== JSON.stringify(args.p_expected_composition)
    ) {
      return {
        data: null,
        error: { message: 'locked draft JSON does not match the validated snapshot', code: '40001' },
      };
    }

    const publicationId = mockNextUuid();
    const now = new Date(Date.UTC(2026, 11, 20, 8, 0, 0, mockDb.rpcCalls.length)).toISOString();
    const publishedLanding = {
      landingSlug: slug,
      assessmentSlug: landing.data.assessmentSlug,
      title: landing.data.title,
      destinationMode: landing.data.destinationMode ?? 'first-question',
      status: 'published',
      publicationId,
      publishedAt: now,
    };
    const publishedComposition = {
      key: composition.data.key,
      version: composition.data.version ?? 1,
      modules: clone(composition.data.modules),
      publicationId,
      publishedAt: now,
    };

    const upsert = (key: string, data: Record<string, unknown>) => {
      const existing = mockDb.rows.find((row) => row.key === key && row.status === 'published');
      if (existing) {
        existing.data = data;
        existing.updated_at = now;
        return existing;
      }
      const row = { id: mockNextUuid(), key, status: 'published' as const, data, updated_at: now };
      mockDb.rows.push(row);
      return row;
    };

    const publishedLandingRow = upsert(`campaign:landing:${slug}`, publishedLanding);
    const publishedCompositionRow = upsert(`composition:campaign:${slug}`, publishedComposition);
    mockDb.audits.push({
      id: mockNextUuid(),
      actor_id: args.p_actor_id,
      action: 'campaign.landing.publish',
      entity_id: publishedLandingRow.id,
      metadata: { publicationId, approvalNote: args.p_approval_note ?? null },
    });
    mockDb.audits.push({
      id: mockNextUuid(),
      actor_id: args.p_actor_id,
      action: 'campaign.composition.publish',
      entity_id: publishedCompositionRow.id,
      metadata: { publicationId },
    });

    return {
      data: {
        publicationId,
        landingSlug: slug,
        publishedLandingId: publishedLandingRow.id,
        publishedCompositionId: publishedCompositionRow.id,
        publishedLandingUpdatedAt: now,
        publishedCompositionUpdatedAt: now,
      },
      error: null,
    };
  }

  function unpublish(args: Record<string, unknown>) {
    const slug = String(args.p_landing_slug);
    const landing = mockDb.rows.find((row) => row.key === `campaign:landing:${slug}` && row.status === 'published');
    const composition = mockDb.rows.find(
      (row) => row.key === `composition:campaign:${slug}` && row.status === 'published',
    );
    if (!landing || !composition) {
      return { data: null, error: { message: 'published landing not found', code: 'P0002' } };
    }
    if (
      landing.updated_at !== args.p_expected_published_landing_updated_at ||
      composition.updated_at !== args.p_expected_published_composition_updated_at
    ) {
      return { data: null, error: { message: 'published version conflict', code: '40001' } };
    }
    if (landing.data.publicationId !== composition.data.publicationId) {
      return { data: null, error: { message: 'published pair is mismatched', code: '22023' } };
    }

    mockDb.audits.push({
      id: mockNextUuid(),
      actor_id: args.p_actor_id,
      action: 'campaign.landing.unpublish',
      entity_id: landing.id,
      metadata: { publicationId: landing.data.publicationId },
    });
    mockDb.audits.push({
      id: mockNextUuid(),
      actor_id: args.p_actor_id,
      action: 'campaign.composition.unpublish',
      entity_id: composition.id,
      metadata: { publicationId: composition.data.publicationId },
    });
    mockDb.rows = mockDb.rows.filter((row) => row.id !== landing.id && row.id !== composition.id);
    return {
      data: {
        landingSlug: slug,
        publicationId: landing.data.publicationId,
        unpublishedLandingId: landing.id,
        unpublishedCompositionId: composition.id,
      },
      error: null,
    };
  }

  return {
    supabaseAdmin: {
      from(table: string) {
        const filters: Array<{ op: 'eq' | 'in'; column: string; value: unknown }> = [];
        const query = {
          select() {
            return query;
          },
          eq(column: string, value: unknown) {
            filters.push({ op: 'eq', column, value });
            return query;
          },
          in(column: string, value: unknown) {
            filters.push({ op: 'in', column, value });
            return query;
          },
          then(resolve: (value: { data: unknown; error: null }) => unknown) {
            const source = table === 'site_content' ? mockDb.rows : mockDb.audits;
            const data = source.filter((row) => matches(row as Record<string, unknown>, filters));
            return Promise.resolve(resolve({ data, error: null }));
          },
        };
        return query;
      },
      async rpc(name: string, args: Record<string, unknown>) {
        mockDb.rpcCalls.push({ name, args });
        if (mockDb.failRpc) return { data: null, error: { message: mockDb.failRpc } };
        if (name === 'publish_campaign_landing') return publish(args);
        if (name === 'unpublish_campaign_landing') return unpublish(args);
        return { data: null, error: { message: `unknown rpc ${name}` } };
      },
    },
  };
});

import {
  getPublishedCampaignSnapshot,
  publishCampaignLanding,
  unpublishCampaignLanding,
} from '../campaignPublishApi';

const LANDING_UPDATED = '2026-12-20T07:00:00.000Z';
const COMPOSITION_UPDATED = '2026-12-20T07:01:00.000Z';

function seedDraft(overrides?: { invalidModule?: boolean; disallowedType?: string }) {
  mockDb.rows = [
    {
      id: '00000000-0000-4000-8000-000000000101',
      key: 'campaign:landing:qa-campaign-alpha',
      status: 'draft',
      updated_at: LANDING_UPDATED,
      data: {
        landingSlug: 'qa-campaign-alpha',
        assessmentSlug: 'gut-check',
        title: 'QA Campaign',
        status: 'draft',
        destinationMode: 'first-question',
      },
    },
    {
      id: '00000000-0000-4000-8000-000000000102',
      key: 'composition:campaign:qa-campaign-alpha',
      status: 'draft',
      updated_at: COMPOSITION_UPDATED,
      data: {
        key: 'composition:campaign:qa-campaign-alpha',
        version: 1,
        modules: overrides?.invalidModule
          ? [{ id: 'hero', type: 'hero.standard.v1', content: { headline: 'Missing images' } }]
          : overrides?.disallowedType
            ? [
                {
                  id: 'unsafe',
                  type: overrides.disallowedType,
                  content:
                    overrides.disallowedType === 'cta.program-offer.v1'
                      ? { collectionSlug: 'nutrition' }
                      : overrides.disallowedType === 'grid.program-collections-rail.v1'
                        ? { heading: 'Programs' }
                        : overrides.disallowedType === 'lead.waitlist-capture.v1'
                          ? {
                              variant: 'simple',
                              title: 'Join',
                              ctaLabel: 'Submit',
                              campaignKey: 'qa',
                              source: 'campaign',
                            }
                          : {
                              variant: 'simple',
                              title: 'Code',
                              collectEmail: false,
                              ctaLabel: 'Verify',
                              source: 'campaign',
                              campaignKey: 'qa',
                            },
                },
              ]
            : [
                {
                  id: 'hero',
                  type: 'hero.standard.v1',
                  content: {
                    headline: 'QA',
                    ctaPrimaryHref: '/assessments/gut-check/start',
                    images: { desktop: '/d.jpg', mobile: '/m.jpg' },
                  },
                },
              ],
      },
    },
    {
      id: '00000000-0000-4000-8000-000000000103',
      key: 'campaign:emails:qa-campaign-alpha',
      status: 'draft',
      updated_at: LANDING_UPDATED,
      data: createEmptyEmailSequence('qa-campaign-alpha', 'gut-check') as unknown as Record<string, unknown>,
    },
  ];
}

beforeEach(() => {
  mockDb.rows = [];
  mockDb.audits = [];
  mockDb.nextId = 1;
  mockDb.rpcCalls = [];
  mockDb.failRpc = null;
  seedDraft();
});

describe('campaign publish adapter', () => {
  it('publishes landing and composition through one RPC and leaves emails draft-only', async () => {
    mockDb.rows[0].data.notes = 'private draft note';
    const result = await publishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      approvalNote: 'staging rehearsal',
      expectedLandingUpdatedAt: LANDING_UPDATED,
      expectedCompositionUpdatedAt: COMPOSITION_UPDATED,
    });

    expect(result.success).toBe(true);
    expect(mockDb.rpcCalls).toHaveLength(1);
    expect(mockDb.rpcCalls[0].name).toBe('publish_campaign_landing');
    expect(mockDb.rows.filter((row) => row.status === 'published')).toHaveLength(2);
    expect(mockDb.rows.find((row) => row.key === 'campaign:emails:qa-campaign-alpha')?.status).toBe('draft');
    expect(mockDb.audits.map((row) => row.action)).toEqual([
      'campaign.landing.publish',
      'campaign.composition.publish',
    ]);
    expect(mockDb.audits.every((row) => typeof row.entity_id === 'string' && row.entity_id.length > 0)).toBe(true);

    const snapshot = await getPublishedCampaignSnapshot('qa-campaign-alpha');
    expect(snapshot?.publicationId).toBe(result.success ? result.publicationId : null);
    expect(snapshot?.landing.status).toBe('published');
    expect(snapshot?.landing).not.toHaveProperty('notes');
    expect(snapshot?.landing).not.toHaveProperty('approvedBy');
    expect(snapshot?.landing).not.toHaveProperty('approvalNote');
    expect(mockDb.audits[0]).toMatchObject({
      actor_id: '00000000-0000-4000-8000-000000000201',
      metadata: { approvalNote: 'staging rehearsal' },
    });
  });

  it('refuses publish without confirmation or version tokens', async () => {
    await expect(
      publishCampaignLanding({
        landingSlug: 'qa-campaign-alpha',
        actorId: '00000000-0000-4000-8000-000000000201',
        confirmed: false,
        expectedLandingUpdatedAt: LANDING_UPDATED,
        expectedCompositionUpdatedAt: COMPOSITION_UPDATED,
      }),
    ).resolves.toMatchObject({ success: false, invalid: true });

    await expect(
      publishCampaignLanding({
        landingSlug: 'qa-campaign-alpha',
        actorId: '00000000-0000-4000-8000-000000000201',
        confirmed: true,
      }),
    ).resolves.toMatchObject({ success: false, conflict: true });
    expect(mockDb.rpcCalls).toHaveLength(0);
  });

  it('refuses resolver, waitlist, and access-code modules before calling the RPC', async () => {
    for (const disallowedType of [
      'cta.program-offer.v1',
      'grid.program-collections-rail.v1',
      'lead.waitlist-capture.v1',
      'access.code-gate.v1',
    ]) {
      seedDraft({ disallowedType });
      const result = await publishCampaignLanding({
        landingSlug: 'qa-campaign-alpha',
        actorId: '00000000-0000-4000-8000-000000000201',
        confirmed: true,
        expectedLandingUpdatedAt: LANDING_UPDATED,
        expectedCompositionUpdatedAt: COMPOSITION_UPDATED,
      });
      expect(result).toMatchObject({ success: false, invalid: true });
      expect(String(result.success ? '' : result.error)).toContain(disallowedType);
      expect(mockDb.rpcCalls).toHaveLength(0);
      expect(mockDb.rows.some((row) => row.status === 'published')).toBe(false);
    }
  });

  it('refuses invalid composition modules before calling the RPC', async () => {
    seedDraft({ invalidModule: true });
    const result = await publishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      expectedLandingUpdatedAt: LANDING_UPDATED,
      expectedCompositionUpdatedAt: COMPOSITION_UPDATED,
    });
    expect(result).toMatchObject({ success: false, invalid: true });
    expect(mockDb.rpcCalls).toHaveLength(0);
    expect(mockDb.rows.some((row) => row.status === 'published')).toBe(false);
  });

  it('returns a conflict when draft timestamps are stale', async () => {
    const result = await publishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      expectedLandingUpdatedAt: '2026-12-19T00:00:00.000Z',
      expectedCompositionUpdatedAt: COMPOSITION_UPDATED,
    });
    expect(result).toMatchObject({ success: false, conflict: true });
    expect(mockDb.rows.some((row) => row.status === 'published')).toBe(false);
  });

  it('fail-closes a mismatched published pair', async () => {
    mockDb.rows.push(
      {
        id: '00000000-0000-4000-8000-000000000301',
        key: 'campaign:landing:qa-campaign-alpha',
        status: 'published',
        updated_at: LANDING_UPDATED,
        data: {
          landingSlug: 'qa-campaign-alpha',
          assessmentSlug: 'gut-check',
          title: 'QA Campaign',
          status: 'published',
          publicationId: 'pub-a',
        },
      },
      {
        id: '00000000-0000-4000-8000-000000000302',
        key: 'composition:campaign:qa-campaign-alpha',
        status: 'published',
        updated_at: COMPOSITION_UPDATED,
        data: {
          key: 'composition:campaign:qa-campaign-alpha',
          publicationId: 'pub-b',
          modules: [],
        },
      },
    );

    await expect(getPublishedCampaignSnapshot('qa-campaign-alpha')).resolves.toBeNull();
  });

  it('unpublishes the pair, keeps drafts, and retains audit evidence', async () => {
    const published = await publishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      expectedLandingUpdatedAt: LANDING_UPDATED,
      expectedCompositionUpdatedAt: COMPOSITION_UPDATED,
    });
    expect(published.success).toBe(true);

    const unpublished = await unpublishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      expectedPublishedLandingUpdatedAt: published.success ? published.publishedLandingUpdatedAt : null,
      expectedPublishedCompositionUpdatedAt: published.success
        ? published.publishedCompositionUpdatedAt
        : null,
    });

    expect(unpublished.success).toBe(true);
    expect(mockDb.rows.filter((row) => row.status === 'published')).toHaveLength(0);
    expect(mockDb.rows.filter((row) => row.status === 'draft')).toHaveLength(3);
    expect(mockDb.audits.map((row) => row.action)).toEqual([
      'campaign.landing.publish',
      'campaign.composition.publish',
      'campaign.landing.unpublish',
      'campaign.composition.unpublish',
    ]);
    await expect(getPublishedCampaignSnapshot('qa-campaign-alpha')).resolves.toBeNull();
  });

  it('allows repeat publish with the same draft tokens and writes a new audit pair', async () => {
    const first = await publishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      expectedLandingUpdatedAt: LANDING_UPDATED,
      expectedCompositionUpdatedAt: COMPOSITION_UPDATED,
    });
    const second = await publishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      expectedLandingUpdatedAt: LANDING_UPDATED,
      expectedCompositionUpdatedAt: COMPOSITION_UPDATED,
    });

    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(mockDb.rpcCalls).toHaveLength(2);
    if (!first.success || !second.success) throw new Error('Expected both publishes to succeed');
    expect(second.publicationId).not.toBe(first.publicationId);
    expect(second.publishedLandingUpdatedAt).not.toBe(first.publishedLandingUpdatedAt);
    const stale = await unpublishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      expectedPublishedLandingUpdatedAt: first.publishedLandingUpdatedAt,
      expectedPublishedCompositionUpdatedAt: first.publishedCompositionUpdatedAt,
    });
    expect(stale).toMatchObject({ success: false, conflict: true });
    const current = await getPublishedCampaignSnapshot('qa-campaign-alpha');
    expect(current?.publicationId).toBe(second.publicationId);
    expect(mockDb.rows.filter((row) => row.status === 'published')).toHaveLength(2);
    expect(mockDb.audits.map((row) => row.action)).toEqual([
      'campaign.landing.publish',
      'campaign.composition.publish',
      'campaign.landing.publish',
      'campaign.composition.publish',
    ]);
    expect(mockDb.rows.find((row) => row.key === 'campaign:emails:qa-campaign-alpha')?.status).toBe('draft');
  });

  it('returns not found when unpublish is replayed after the pair is gone', async () => {
    const published = await publishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      expectedLandingUpdatedAt: LANDING_UPDATED,
      expectedCompositionUpdatedAt: COMPOSITION_UPDATED,
    });
    const tokens = {
      expectedPublishedLandingUpdatedAt: published.success ? published.publishedLandingUpdatedAt : null,
      expectedPublishedCompositionUpdatedAt: published.success
        ? published.publishedCompositionUpdatedAt
        : null,
    };
    await unpublishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      ...tokens,
    });

    const replay = await unpublishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      ...tokens,
    });
    expect(replay).toMatchObject({ success: false, notFound: true });
    expect(mockDb.rows.filter((row) => row.status === 'published')).toHaveLength(0);
  });

  it('returns a conflict when a concurrent draft save invalidates publish tokens', async () => {
    const landing = mockDb.rows.find((row) => row.key === 'campaign:landing:qa-campaign-alpha');
    if (landing) landing.updated_at = '2026-12-20T07:30:00.000Z';

    const result = await publishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      expectedLandingUpdatedAt: LANDING_UPDATED,
      expectedCompositionUpdatedAt: COMPOSITION_UPDATED,
    });
    expect(result).toMatchObject({ success: false, conflict: true });
    expect(mockDb.rows.some((row) => row.status === 'published')).toBe(false);
    expect(mockDb.audits).toHaveLength(0);
  });

  it('writes no published rows or audits when the publish RPC fails', async () => {
    mockDb.failRpc = 'publish transaction failed';
    const result = await publishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      expectedLandingUpdatedAt: LANDING_UPDATED,
      expectedCompositionUpdatedAt: COMPOSITION_UPDATED,
    });
    expect(result.success).toBe(false);
    expect(mockDb.rows.some((row) => row.status === 'published')).toBe(false);
    expect(mockDb.audits).toHaveLength(0);
    expect(mockDb.rows.find((row) => row.key === 'campaign:emails:qa-campaign-alpha')?.data).toMatchObject({
      activation: 'disabled',
    });
  });

  it('fail-closes a missing published pair and never reads draft rows as public', async () => {
    await expect(getPublishedCampaignSnapshot('qa-campaign-alpha')).resolves.toBeNull();
    expect(mockDb.rows.every((row) => row.status === 'draft')).toBe(true);
  });

  it('fail-closes a published snapshot that contains a disallowed module', async () => {
    mockDb.rows.push(
      {
        id: '00000000-0000-4000-8000-000000000301',
        key: 'campaign:landing:qa-campaign-alpha',
        status: 'published',
        updated_at: LANDING_UPDATED,
        data: {
          landingSlug: 'qa-campaign-alpha',
          assessmentSlug: 'gut-check',
          title: 'QA Campaign',
          status: 'published',
          publicationId: 'pub-unsafe',
        },
      },
      {
        id: '00000000-0000-4000-8000-000000000302',
        key: 'composition:campaign:qa-campaign-alpha',
        status: 'published',
        updated_at: COMPOSITION_UPDATED,
        data: {
          key: 'composition:campaign:qa-campaign-alpha',
          publicationId: 'pub-unsafe',
          modules: [
            {
              id: 'waitlist',
              type: 'lead.waitlist-capture.v1',
              content: {
                variant: 'simple',
                title: 'Join',
                ctaLabel: 'Submit',
                campaignKey: 'qa',
                source: 'campaign',
              },
            },
          ],
        },
      },
    );

    await expect(getPublishedCampaignSnapshot('qa-campaign-alpha')).resolves.toBeNull();
  });

  it('returns a conflict when published unpublish tokens are stale', async () => {
    const published = await publishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      expectedLandingUpdatedAt: LANDING_UPDATED,
      expectedCompositionUpdatedAt: COMPOSITION_UPDATED,
    });
    expect(published.success).toBe(true);

    const stale = await unpublishCampaignLanding({
      landingSlug: 'qa-campaign-alpha',
      actorId: '00000000-0000-4000-8000-000000000201',
      confirmed: true,
      expectedPublishedLandingUpdatedAt: '2026-12-19T00:00:00.000Z',
      expectedPublishedCompositionUpdatedAt: published.success
        ? published.publishedCompositionUpdatedAt
        : null,
    });
    expect(stale).toMatchObject({ success: false, conflict: true });
    expect(mockDb.rows.filter((row) => row.status === 'published')).toHaveLength(2);
  });
});
