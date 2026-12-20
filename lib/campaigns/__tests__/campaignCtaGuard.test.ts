import { guardCampaignCompositionCtas, HELD_CTA_HREF, resolveCampaignCtaState } from '../campaignCtaGuard';
import type { PageComposition } from '@/lib/modules/types';

const composition: PageComposition = {
  key: 'composition:campaign:discover-your-nutrition-type',
  version: 1,
  modules: [
    {
      id: 'hero',
      type: 'hero.standard.v1',
      content: {
        headline: 'What does your diet look like?',
        ctaPrimaryHref: '/assessments/eating-typology/start',
        images: { desktop: '/d.jpg', mobile: '/m.jpg' },
      },
    },
    {
      id: 'closing',
      type: 'persuasion.simple-cta.v1',
      content: {
        heading: 'Start with curiosity.',
        ctaLabel: 'Discover your nutrition type',
        ctaHref: '/assessments/eating-typology/start',
      },
    },
  ],
};

describe('campaign CTA guard', () => {
  it('holds preview CTAs when the assessment is not publicly active', () => {
    const state = resolveCampaignCtaState({
      assessmentSlug: 'eating-typology',
      destinationMode: 'first-question',
    });
    expect(state.held).toBe(true);
    expect(state.checkoutHeld).toBe(true);
    expect(state.intendedHref).toBe('/assessments/eating-typology/start');

    const guarded = guardCampaignCompositionCtas(composition, {
      assessmentSlug: 'eating-typology',
      destinationMode: 'first-question',
    });
    expect((guarded.composition.modules[0].content as { ctaPrimaryHref?: string }).ctaPrimaryHref).toBe(HELD_CTA_HREF);
    expect((guarded.composition.modules[1].content as { ctaHref?: string }).ctaHref).toBe(HELD_CTA_HREF);
  });

  it('holds checkout CTAs while the assessment remains unreleased', () => {
    const checkout: PageComposition = {
      key: 'composition:campaign:discover-your-nutrition-type',
      modules: [
        {
          id: 'closing',
          type: 'persuasion.simple-cta.v1',
          content: {
            heading: 'Continue',
            ctaLabel: 'Checkout',
            ctaHref: '/checkout/start',
          },
        },
      ],
    };

    const guarded = guardCampaignCompositionCtas(checkout, {
      assessmentSlug: 'eating-typology',
      destinationMode: 'first-question',
    });
    expect((guarded.composition.modules[0].content as { ctaHref?: string }).ctaHref).toBe(HELD_CTA_HREF);
  });

  it('releases only the matching assessment CTA when that assessment is publicly active', () => {
    const live: PageComposition = {
      key: 'composition:campaign:gut-check-campaign',
      modules: [
        {
          id: 'hero',
          type: 'hero.standard.v1',
          content: {
            headline: 'Gut Check',
            ctaPrimaryHref: '/assessments/gut-check/start',
            images: { desktop: '/d.jpg', mobile: '/m.jpg' },
          },
        },
      ],
    };

    const guarded = guardCampaignCompositionCtas(live, {
      assessmentSlug: 'gut-check',
      destinationMode: 'first-question',
    });
    expect(guarded.cta.held).toBe(false);
    expect(guarded.cta.checkoutHeld).toBe(true);
    expect((guarded.composition.modules[0].content as { ctaPrimaryHref?: string }).ctaPrimaryHref).toBe(
      '/assessments/gut-check/start',
    );
  });

  it('holds checkout and Stripe CTAs even when the assessment is publicly active', () => {
    const liveCheckout: PageComposition = {
      key: 'composition:campaign:gut-check-campaign',
      modules: [
        {
          id: 'hero',
          type: 'hero.standard.v1',
          content: {
            headline: 'Gut Check',
            ctaPrimaryHref: '/assessments/gut-check/start',
            ctaSecondaryHref: '/checkout/start',
            images: { desktop: '/d.jpg', mobile: '/m.jpg' },
          },
        },
        {
          id: 'closing',
          type: 'persuasion.simple-cta.v1',
          content: {
            heading: 'Continue',
            ctaLabel: 'Pay',
            ctaHref: 'https://checkout.stripe.com/c/pay/cs_test',
          },
        },
      ],
    };

    const guarded = guardCampaignCompositionCtas(liveCheckout, {
      assessmentSlug: 'gut-check',
      destinationMode: 'first-question',
    });
    expect(guarded.cta.publicActive).toBe(true);
    expect((guarded.composition.modules[0].content as { ctaPrimaryHref?: string }).ctaPrimaryHref).toBe(
      '/assessments/gut-check/start',
    );
    expect((guarded.composition.modules[0].content as { ctaSecondaryHref?: string }).ctaSecondaryHref).toBe(
      HELD_CTA_HREF,
    );
    expect((guarded.composition.modules[1].content as { ctaHref?: string }).ctaHref).toBe(HELD_CTA_HREF);
  });
});
