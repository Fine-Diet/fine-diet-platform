import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HeroStandardV1 } from '../HeroStandardV1';
import { SystemCardsScrollerV1 } from '../SystemCardsScrollerV1';
import { heroStandardV1Schema, systemCardsScrollerV1Schema } from '@/lib/modules/schema';
import { MODULE_FIELD_DESCRIPTORS } from '@/lib/modules/fieldDescriptors';

jest.mock('next/router', () => ({ useRouter: () => ({ push: jest.fn() }) }));

const hero = {
  headline: 'What does your diet look like?',
  body: 'Discover your tendencies.',
  images: { desktop: '/images/home.jpg', mobile: '/images/home.jpg' },
  height: 'medium' as const,
  ctaPrimaryLabel: 'Discover your nutrition type',
  ctaPrimaryHref: '/assessments/eating-typology/start',
};
const scroller = {
  heading: 'Which sounds like you?',
  cards: [{ eyebrow: 'The Rhythm Keeper', headline: 'A familiar routine', description: 'Notice your rhythm.', image: '/images/card.jpg' }],
};

describe('campaign typography controls', () => {
  it('retains the hero default gap, opting in to 12px without changing headline spacing', () => {
    const defaultHtml = renderToStaticMarkup(<HeroStandardV1 content={hero} />);
    const relaxedHtml = renderToStaticMarkup(<HeroStandardV1 content={{ ...hero, ctaSpacing: 'relaxed' }} />);
    expect(defaultHtml).toContain('justify-center gap-2 px-6');
    expect(relaxedHtml).toContain('justify-center gap-3 px-6');
    expect(relaxedHtml).toContain('mt-2 text-base');
    expect(relaxedHtml).toContain('Discover your nutrition type');
  });
  it('preserves default uppercase while allowing natural authored case', () => {
    const defaultHtml = renderToStaticMarkup(<SystemCardsScrollerV1 content={scroller} />);
    const naturalHtml = renderToStaticMarkup(<SystemCardsScrollerV1 content={{ ...scroller, eyebrowCase: 'natural' }} />);
    expect(defaultHtml).toContain('uppercase tracking-[0.18em]');
    expect(naturalHtml).toContain('normal-case tracking-wide');
    expect(naturalHtml).not.toContain('uppercase tracking-[0.18em]');
    expect(naturalHtml).toContain('The Rhythm Keeper');
  });
  it('validates and exposes optional enum settings for editors', () => {
    expect(heroStandardV1Schema.parse({ ...hero, ctaSpacing: 'relaxed' }).ctaSpacing).toBe('relaxed');
    expect(heroStandardV1Schema.safeParse({ ...hero, ctaSpacing: 'random' }).success).toBe(false);
    expect(systemCardsScrollerV1Schema.parse({ ...scroller, eyebrowCase: 'natural' }).eyebrowCase).toBe('natural');
    expect(systemCardsScrollerV1Schema.safeParse({ ...scroller, eyebrowCase: 'random' }).success).toBe(false);
    expect(MODULE_FIELD_DESCRIPTORS['hero.standard.v1'].find(field => field.key === 'ctaSpacing')?.options).toEqual(['default', 'relaxed']);
    expect(MODULE_FIELD_DESCRIPTORS['system.cards-scroller.v1'].find(field => field.key === 'eyebrowCase')?.options).toEqual(['uppercase', 'natural']);
  });
});
