const mockSnapshot = jest.fn();

jest.mock('@/lib/campaigns/campaignPublishApi', () => ({
  getPublishedCampaignSnapshot: (...args: unknown[]) => mockSnapshot(...args),
}));

jest.mock('@/components/modules/ModuleRenderer', () => ({
  ModuleRenderer: () => null,
}));

import { readFileSync } from 'fs';
import { resolve } from 'path';
import { getServerSideProps } from '@/pages/campaigns/[landingSlug]';
import { HELD_CTA_HREF } from '@/lib/campaigns/campaignCtaGuard';

/**
 * This suite lives outside pages/. Next.js treats files under pages/ as
 * routes, so a colocated Jest file is compiled by `next build`.
 */

const originalFlag = process.env.CAMPAIGN_PUBLIC_LANDING_ENABLED;

beforeEach(() => {
  jest.resetAllMocks();
  process.env.CAMPAIGN_PUBLIC_LANDING_ENABLED = 'true';
});

afterAll(() => {
  if (originalFlag === undefined) delete process.env.CAMPAIGN_PUBLIC_LANDING_ENABLED;
  else process.env.CAMPAIGN_PUBLIC_LANDING_ENABLED = originalFlag;
});

describe('public campaign landing route', () => {
  it('404s while the public route hold is in place', async () => {
    delete process.env.CAMPAIGN_PUBLIC_LANDING_ENABLED;
    const result = await getServerSideProps({
      params: { landingSlug: 'qa-campaign-alpha' },
    } as never);
    expect(result).toEqual({ notFound: true });
    expect(mockSnapshot).not.toHaveBeenCalled();
  });

  it('404s when the published pair is missing', async () => {
    mockSnapshot.mockResolvedValue(null);
    const result = await getServerSideProps({
      params: { landingSlug: 'qa-campaign-alpha' },
    } as never);
    expect(result).toEqual({ notFound: true });
  });

  it('renders a consistent published snapshot and holds checkout', async () => {
    mockSnapshot.mockResolvedValue({
      landingSlug: 'qa-campaign-alpha',
      publicationId: 'pub-1',
      landing: {
        landingSlug: 'qa-campaign-alpha',
        assessmentSlug: 'gut-check',
        title: 'QA Campaign',
        status: 'published',
        destinationMode: 'first-question',
      },
      composition: {
        key: 'composition:campaign:qa-campaign-alpha',
        modules: [
          {
            id: 'hero',
            type: 'hero.standard.v1',
            content: {
              headline: 'QA',
              ctaPrimaryHref: '/assessments/gut-check/start',
              ctaSecondaryHref: '/checkout/start',
              images: { desktop: '/d.jpg', mobile: '/m.jpg' },
            },
          },
        ],
      },
      landingUpdatedAt: '2026-12-20T08:00:00.000Z',
      compositionUpdatedAt: '2026-12-20T08:00:00.000Z',
    });

    const result = await getServerSideProps({
      params: { landingSlug: 'qa-campaign-alpha' },
    } as never);

    expect(mockSnapshot).toHaveBeenCalledWith('qa-campaign-alpha');
    expect(result).toMatchObject({
      props: {
        landing: { landingSlug: 'qa-campaign-alpha', status: 'published' },
        composition: {
          modules: [
            {
              content: {
                ctaPrimaryHref: '/assessments/gut-check/start',
                ctaSecondaryHref: HELD_CTA_HREF,
              },
            },
          ],
        },
        cta: { publicActive: true, checkoutHeld: true },
      },
    });
  });

  it('keeps editorial and approval metadata out of serialized public props', async () => {
    const slug = 'qa-campaign-alpha';
    mockSnapshot.mockResolvedValue({
      landing: {
        landingSlug: slug,
        title: 'QA',
        assessmentSlug: 'gut-check',
        destinationMode: 'first-question',
        status: 'published',
        notes: 'private-draft',
        sourcePR: 'private-source',
        approvalNote: 'private-approval',
        approvedBy: 'private-actor',
        approvedLandingUpdatedAt: 'private-token',
        extra: { text: 'private-unknown' },
      },
      composition: { key: 'composition:campaign:' + slug, modules: [] },
    });
    const result = await getServerSideProps({ params: { landingSlug: slug } } as never);
    if (!('props' in result)) throw new Error('Expected public props');
    const props = await result.props;
    expect(props.landing).toEqual({ landingSlug: slug, title: 'QA', status: 'published' });
    expect(JSON.stringify(props)).not.toContain('private-');
  });

  it('holds unapproved public links on a published snapshot', async () => {
    mockSnapshot.mockResolvedValue({
      landingSlug: 'qa-campaign-alpha',
      publicationId: 'pub-1',
      landing: {
        landingSlug: 'qa-campaign-alpha',
        assessmentSlug: 'gut-check',
        title: 'QA Campaign',
        status: 'published',
        destinationMode: 'first-question',
      },
      composition: {
        key: 'composition:campaign:qa-campaign-alpha',
        modules: [
          {
            id: 'hero',
            type: 'hero.standard.v1',
            content: {
              headline: 'QA',
              ctaPrimaryHref: '/assessments/gut-check/start',
              ctaSecondaryHref: 'https://example.com/offer',
              images: { desktop: '/d.jpg', mobile: '/m.jpg' },
            },
          },
        ],
      },
      landingUpdatedAt: '2026-12-20T08:00:00.000Z',
      compositionUpdatedAt: '2026-12-20T08:00:00.000Z',
    });

    const result = await getServerSideProps({
      params: { landingSlug: 'qa-campaign-alpha' },
    } as never);

    expect(result).toMatchObject({
      props: {
        composition: {
          modules: [
            {
              content: {
                ctaPrimaryHref: '/assessments/gut-check/start',
                ctaSecondaryHref: HELD_CTA_HREF,
              },
            },
          ],
        },
      },
    });
  });

  it('404s a published snapshot that still contains checkout, waitlist, or access-code modules', async () => {
    for (const type of [
      'cta.program-offer.v1',
      'grid.program-collections-rail.v1',
      'lead.waitlist-capture.v1',
      'access.code-gate.v1',
    ]) {
      mockSnapshot.mockResolvedValue({
        landingSlug: 'qa-campaign-alpha',
        publicationId: 'pub-1',
        landing: {
          landingSlug: 'qa-campaign-alpha',
          assessmentSlug: 'gut-check',
          title: 'QA Campaign',
          status: 'published',
          destinationMode: 'first-question',
        },
        composition: {
          key: 'composition:campaign:qa-campaign-alpha',
          modules: [{ id: 'unsafe', type, content: {} }],
        },
        landingUpdatedAt: '2026-12-20T08:00:00.000Z',
        compositionUpdatedAt: '2026-12-20T08:00:00.000Z',
      });

      const result = await getServerSideProps({
        params: { landingSlug: 'qa-campaign-alpha' },
      } as never);
      expect(result).toEqual({ notFound: true });
    }
  });

  it('never falls back to draft landing reads', () => {
    const source = readFileSync(resolve(process.cwd(), 'pages/campaigns/[landingSlug].tsx'), 'utf8');
    expect(source).toMatch(/getPublishedCampaignSnapshot/);
    expect(source).not.toMatch(/getCampaignLandingDraft|getCampaignDraftBundle|campaignLandingApi/);
  });
});
