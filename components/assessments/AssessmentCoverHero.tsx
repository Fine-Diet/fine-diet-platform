/**
 * AssessmentCoverHero
 *
 * Generic, full-viewport cover/landing hero for assessment routes. Renders a
 * background image (with optional mobile override), a legibility overlay, the
 * Fine Diet wordmark, headline + optional subheadline, a primary CTA that starts (or
 * resumes) the assessment, and a login prompt/link.
 *
 * This component is assessment-agnostic — it renders exactly what the
 * AssessmentCoverConfig gives it. No Gut Check-specific copy or scoring
 * semantics live here. The same template serves every registered assessment
 * until a future packet introduces per-assessment cover templates.
 *
 * Per the stacked-page-sections rule, the hero is layer 0: a flat-bottom
 * full-bleed surface with no rounded corners and no negative top margin.
 */

import React from 'react';
import Image from 'next/image';
import Link from 'next/link';
import type { AssessmentCoverConfig } from '@/lib/assessments/coverConfig';
import { ctaAttributes } from '@/lib/marketing/cta';

interface AssessmentCoverHeroProps {
  cover: AssessmentCoverConfig;
  /** href that starts/resumes the assessment (e.g. /assessments/<slug>/start). */
  startHref: string;
}

export function AssessmentCoverHero({ cover, startHref }: AssessmentCoverHeroProps) {
  const desktopFocal = cover.desktopFocalPoint
    ? `${cover.desktopFocalPoint.x}% ${cover.desktopFocalPoint.y}%`
    : '50% 40%';
  const mobileFocal = cover.mobileFocalPoint
    ? `${cover.mobileFocalPoint.x}% ${cover.mobileFocalPoint.y}%`
    : '50% 30%';

  const hasImage = Boolean(cover.heroImageUrl);
  const mobileImageUrl = cover.mobileHeroImageUrl ?? cover.heroImageUrl;
  const opacityPct = Math.max(0, Math.min(1, cover.overlayOpacity)) * 100;

  return (
    <section
      className="relative min-h-[100svh] w-full overflow-hidden bg-brand-900 text-white"
      aria-labelledby="assessment-cover-headline"
    >
      {/* Background image layer */}
      {hasImage && (
        <>
          <div
            className="absolute inset-0 hidden bg-cover bg-no-repeat md:block"
            style={{
              backgroundImage: cover.heroImageUrl
                ? `url(${cover.heroImageUrl})`
                : undefined,
              backgroundPosition: desktopFocal,
            }}
            role="img"
            aria-label={cover.imageAlt ?? 'Assessment cover background'}
          />
          {mobileImageUrl && (
            <div
              className="absolute inset-0 bg-cover bg-no-repeat md:hidden"
              style={{
                backgroundImage: `url(${mobileImageUrl})`,
                backgroundPosition: mobileFocal,
              }}
              role="img"
              aria-label={cover.imageAlt ?? 'Assessment cover background'}
            />
          )}
        </>
      )}

      {/* Legibility overlay */}
      <div
        className="absolute inset-0 bg-black"
        style={{ opacity: hasImage ? `${opacityPct}%` : 0.92 }}
        aria-hidden="true"
      />
      {/* Foreground */}
      <div className="relative z-10 min-h-[100svh]">
        {/* Wordmark */}
        <header className="absolute inset-x-0 top-0 z-20 flex justify-center px-5 pt-7 sm:pt-10 md:pt-[6vh]">
          <Link
            href="/"
            className="inline-flex items-center transition-opacity hover:opacity-80 focus-visible:rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
          >
            <Image
              src="/images/home/Fine-Diet-Logo.svg"
              alt={cover.logoText}
              width={140}
              height={32}
              priority
              className="h-5 w-auto"
            />
          </Link>
        </header>

        {/* Headline + CTA follows the public hero.standard.v1 composition. */}
        <div className="mx-auto flex min-h-[100svh] max-w-[1200px] flex-col items-center justify-center gap-2 px-6 py-24 text-center sm:px-10">
          <div className="text-white">
            <h1
              id="assessment-cover-headline"
              className="antialiased whitespace-pre-line text-hero-mobile font-sans font-semibold leading-none sm:text-6xl lg:text-6xl lg:leading-none"
            >
              {cover.headline}
            </h1>
            {cover.subheadline && (
              <p className="antialiased mt-2 text-lg font-light leading-5 text-white">
                {cover.subheadline}
              </p>
            )}
          </div>

          <div className="w-full max-w-lg">
            <Link
              href={startHref} {...ctaAttributes(startHref)}
              className="antialiased mx-auto block w-full rounded-full bg-[#6AB1AE] px-8 py-4 text-center text-base font-semibold text-white transition-opacity duration-200 hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white sm:py-5"
            >
              {cover.ctaLabel}
            </Link>

            <div className="mt-4 flex flex-wrap items-center justify-center gap-x-1 text-sm font-medium text-white/75">
              <span>{cover.loginPrompt}</span>
              <Link
                href={cover.loginHref}
                className="font-semibold text-[#6AB1AE] underline-offset-4 transition-colors hover:text-white hover:underline focus-visible:rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
              >
                {cover.loginLabel}
              </Link>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
