import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PersuasionSimpleCtaV1 } from '../PersuasionSimpleCtaV1';
import { persuasionSimpleCtaV1Schema, pageCompositionSchema } from '@/lib/modules/schema';
import { MODULE_FIELD_DESCRIPTORS } from '@/lib/modules/fieldDescriptors';
import type { PersuasionSimpleCtaV1Content } from '@/lib/modules/types';

const BUTTON = { ctaLabel: 'Discover your nutrition type', ctaHref: '/assessments/eating-typology/start' };
const render = (content: PersuasionSimpleCtaV1Content, followingOverlap: 0 | 32 | 64 = 0, darkestSurface = false) =>
  renderToStaticMarkup(<PersuasionSimpleCtaV1 content={content} followingOverlap={followingOverlap} darkestSurface={darkestSurface} />);

describe('persuasion.simple-cta.v1 optional copy and compact spacing', () => {
  it('validates a button-only record and retains the required button fields', () => {
    expect(persuasionSimpleCtaV1Schema.parse(BUTTON)).toEqual(BUTTON);
    expect(persuasionSimpleCtaV1Schema.safeParse({ ctaHref: BUTTON.ctaHref }).success).toBe(false);
    expect(persuasionSimpleCtaV1Schema.safeParse({ ctaLabel: BUTTON.ctaLabel }).success).toBe(false);
    expect(persuasionSimpleCtaV1Schema.safeParse({ ...BUTTON, spacing: 'arbitrary' }).success).toBe(false);
  });

  it('exposes optional heading and safe spacing choices in the editor', () => {
    const fields = MODULE_FIELD_DESCRIPTORS['persuasion.simple-cta.v1'];
    expect(fields.find((field) => field.key === 'heading')?.optional).toBe(true);
    expect(fields.find((field) => field.key === 'spacing')?.options).toEqual(['auto', 'standard', 'compact', 'flush-top']);
  });

  it.each(['list', 'paragraph'] as const)('renders no placeholder copy or empty gap in %s mode', (variant) => {
    const html = render({ ...BUTTON, variant, heading: '  ', intro: ' ', items: [' '], bodyParagraphs: ['\n'] });
    expect(html).not.toMatch(/<(h2|p|ul|li)\b|mb-5|mb-8/);
    expect(html).toContain('pt-4 sm:pt-6 pb-4 sm:pb-6');
    expect(html).toContain(BUTTON.ctaLabel);
    expect(html).toContain('href="' + BUTTON.ctaHref + '"');
  });

  it('keeps standard spacing and copy for an existing populated module', () => {
    const html = render({ ...BUTTON, heading: 'Ready?', intro: 'Notice your patterns', items: ['Try one small thing.'] });
    expect(html).toContain('py-14 sm:py-16 lg:py-20');
    expect(html).toContain('<h2');
    expect(html).toContain('Notice your patterns');
    expect(html).toContain('Try one small thing.');
  });

  it('renders compact and flush-top explicitly and reserves the next overlap', () => {
    expect(render({ ...BUTTON, spacing: 'compact' }, 32)).toContain('pt-4 sm:pt-6 pb-12 sm:pb-14');
    expect(render({ ...BUTTON, spacing: 'flush-top' }, 32)).toContain('pt-0 pb-12 sm:pb-14');
    expect(render({ ...BUTTON, spacing: 'flush-top' }, 64)).toContain('pt-0 pb-20 sm:pb-[88px]');
    expect(render({ ...BUTTON, spacing: 'standard' })).toContain('py-14 sm:py-16 lg:py-20');
  });

  it('renders the new surface and readable copy without changing the button palette', () => {
    const html = render({ ...BUTTON, heading: 'Ready?', intro: 'Try it' }, 0, true);
    expect(html).toContain('bg-neutral-950');
    expect(html).toContain('text-white');
    expect(html).toContain('text-white/70');
    expect(html).toContain('from-denim-500 to-denim-900');
  });

  it('accepts a composition with the new surface without weakening CTA validation', () => {
    const composition = { key: 'qa', version: 1, modules: [{ id: 'cta', type: 'persuasion.simple-cta.v1', content: BUTTON, chrome: { surface: 'neutral-950' } }] };
    expect(pageCompositionSchema.safeParse(composition).success).toBe(true);
  });
});
