/**
 * Module: persuasion.simple-cta.v1
 *
 * Optional heading and copy (list or paragraph) with a full-width CTA.
 * With no visible copy, auto spacing renders a compact standalone button.
 */

import Link from 'next/link';
import type { PersuasionSimpleCtaV1Content } from '@/lib/modules/types';
import { ctaAttributes } from '@/lib/marketing/cta';

interface Props {
  content: PersuasionSimpleCtaV1Content;
  darkestSurface?: boolean;
  followingOverlap?: 0 | 32 | 64;
}

export function PersuasionSimpleCtaV1({ content, darkestSurface = false, followingOverlap = 0 }: Props) {
  const variant = content.variant ?? 'list';
  const heading = content.heading?.trim();
  const intro = variant === 'list' ? content.intro?.trim() : undefined;
  const items = (content.items ?? []).filter((item) => item.trim());
  const paragraphs = variant === 'paragraph'
    ? (content.bodyParagraphs ?? []).filter((para) => para.trim())
    : [];
  const hasCopy = Boolean(heading || intro || items.length || paragraphs.length);
  const spacing = content.spacing ?? 'auto';
  // Retain 16/24px of visible bottom space even when the next section overlaps.
  const compactBottom = followingOverlap === 64
    ? 'pb-20 sm:pb-[88px]'
    : followingOverlap === 32 ? 'pb-12 sm:pb-14' : 'pb-4 sm:pb-6';
  const isCompact = spacing === 'compact' || (spacing === 'auto' && !hasCopy);
  const padding = spacing === 'flush-top'
    ? `pt-0 ${compactBottom}`
    : isCompact
      ? `pt-4 sm:pt-6 ${compactBottom}`
      : followingOverlap === 64 ? 'pt-14 sm:pt-16 lg:pt-20 pb-20 sm:pb-[88px]' : 'py-14 sm:py-16 lg:py-20';

  const titleTone = darkestSurface ? 'text-white' : 'text-brand-900';
  const bodyTone = darkestSurface ? 'text-white/70' : 'text-brand-900/70';
  const listTone = darkestSurface ? 'text-white/80' : 'text-brand-900/80';
  const markerTone = darkestSurface ? 'text-white/60' : 'text-brand-900/40';

  return (
    <section className={`px-6 sm:px-10 ${padding}${darkestSurface ? ' bg-neutral-950' : ''}`}>
      <div className="mx-auto max-w-3xl">
        {heading && (
          <h2 className={`antialiased mb-5 font-sans text-3xl font-semibold leading-tight sm:text-4xl lg:text-5xl lg:leading-tight ${titleTone}`}>
            {heading}
          </h2>
        )}

        {variant === 'list' && (
          <>
            {intro && (
              <p className={`antialiased mb-3 text-base font-light leading-5 ${bodyTone}`}>
                {intro}
              </p>
            )}
            {items.length > 0 && (
              <ul className="mb-8">
                {items.map((item, i) => (
                  <li key={i} className={`antialiased flex items-start gap-3 text-base font-light leading-normal ${listTone}`}>
                    <span className={`flex-shrink-0 ${markerTone}`}>&mdash;</span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {variant === 'paragraph' && (paragraphs.length > 0 || items.length > 0) && (
          <div className="mb-8 space-y-4">
            {paragraphs.map((para, i) => (
              <p key={i} className={`antialiased text-base font-light leading-5 ${bodyTone}`}>
                {para}
              </p>
            ))}
            {items.length > 0 && (
              <ul className={`${paragraphs.length > 0 ? 'mt-4 ' : ''}space-y-2`}>
                {items.map((item, i) => (
                  <li key={i} className={`antialiased flex items-start gap-3 text-base font-light leading-5 ${listTone}`}>
                    <span className={`mt-px flex-shrink-0 ${markerTone}`}>&mdash;</span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <Link
          href={content.ctaHref} {...ctaAttributes(content.ctaHref)}
          className="block w-full rounded-full bg-gradient-to-bl from-denim-500 to-denim-900 px-8 py-4 text-center text-base font-semibold text-neutral-900 antialiased transition-opacity duration-200 hover:opacity-90 sm:py-5"
        >
          {content.ctaLabel}
        </Link>
      </div>
    </section>
  );
}
