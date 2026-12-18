/**
 * Shared Fine Diet assessment results presentation.
 *
 * Extracted from the production three-page ResultsScreen without changing the
 * established visual classes or page hierarchy. Both saved-submission results
 * and no-save founder previews render through these same components.
 * Data loading, analytics and downstream actions remain outside the layout.
 */
import React from 'react';
import { Button } from '@/components/ui/Button';
import { ResultsProgressBar } from './ResultsProgressBar';
import type {
  ResultsScreenPage1,
  ResultsScreenPage2,
  ResultsScreenPage3,
} from '@/lib/assessments/results/types';

export function ResultsFlowShell({
  currentPage, children,
}: { currentPage: number; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-brand-900">
      <div className="max-w-2xl mx-auto px-4 py-12">
        <div className="mb-8 px-4">
          <ResultsProgressBar currentPage={currentPage} totalPages={3} />
        </div>
        {children}
        <div className="mt-9 pt-2 border-t border-neutral-700">
          <p className="text-sm text-neutral-400 text-center antialiased">
            This assessment is for educational purposes only and is not a medical diagnosis. It
            does not replace personalized medical advice.
          </p>
        </div>
      </div>
    </div>
  );
}

export function ResultsFlowPageOne({
  page1, onNext,
}: { page1: ResultsScreenPage1; onNext: () => void }) {
  return (
<div>
              <div className="mb-8 px-4">
                <h1 className="text-4xl md:text-4xl font-semibold text-white mb-6 antialiased">
                  {page1.headline}
                </h1>

                {/* Lead Description (Body) */}
                {page1.body && page1.body.length > 0 && (
                  <div className="space-y-4 mb-8">
                    {page1.body.map((paragraph, idx) => (
                      <p key={idx} className="text-lg text-white antialiased leading-snug">
                        {paragraph}
                      </p>
                    ))}
                  </div>
                )}

                {/* Snapshot Section */}
                {page1.snapshotTitle && (
                  <div className="mt-8 mb-6">
                    <h3 className="text-2xl font-semibold text-neutral-50 mb-3 antialiased">
                      {page1.snapshotTitle}
                    </h3>
                    {page1.snapshotBullets && page1.snapshotBullets.length > 0 && (
                      <ul className="ml-10 space-y-1 mb-4">
                        {page1.snapshotBullets.map((bullet, idx) => (
                          <li key={idx} className="text-lg text-white flex items-start antialiased">
                            <div className="w-4 h-4 rounded-full border-2 border-white bg-white flex items-center justify-center flex-shrink-0 mr-3 mt-1">
                              <div className="w-2 h-2 rounded-full bg-brand-900"></div>
                            </div>
                            <span className="leading-relaxed">{bullet}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {/* Meaning Section */}
                {page1.meaningTitle && (
                  <div className=" pt-6 border-neutral-700">
                    <h3 className="text-2xl font-semibold text-neutral-50 mb-3 antialiased">
                      {page1.meaningTitle}
                    </h3>
                    {page1.meaningBody && (
                      <p className="text-lg text-white antialiased leading-snug">
                        {page1.meaningBody}
                      </p>
                    )}
                  </div>
                )}
              </div>
              <div className="flex justify-center mt-8 px-4">
                <button
                  onClick={onNext}
                  className="w-full px-6 py-3 text-base font-semibold text-center text-neutral-900 bg-denim-900 rounded-lg transition-colors duration-200 hover:opacity-90"
                >
                  Next
                </button>
              </div>
            </div>
  );
}

/** Intro used by the regular result page and no-save previews alike. */
export function ResultsFlowPageTwoIntro({ page2 }: { page2: ResultsScreenPage2 }) {
  return (
    <>
      <h1 className="text-4xl md:text-4xl font-semibold text-white mb-6 antialiased">
        {page2.headline}
      </h1>
      {page2.stepBullets && page2.stepBullets.length > 0 && (
        <div className="mb-8">
          <ul className="ml-10 space-y-1">
            {page2.stepBullets.map((bullet, index) => (
              <li key={index} className="text-lg text-white flex items-start antialiased">
                <div className="w-4 h-4 rounded-full border-2 border-white bg-white flex items-center justify-center flex-shrink-0 mr-3 mt-1">
                  <div className="w-2 h-2 rounded-full bg-brand-900"></div>
                </div>
                <span className="leading-relaxed">{bullet}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

export function ResultsFlowPageThree({
  page3, onMethodCtaClick, methodEmailLink,
}: {
  page3: ResultsScreenPage3;
  onMethodCtaClick: () => void;
  methodEmailLink?: React.ReactNode;
}) {
  return (
<div>
              <div className="mb-6 px-4">
                {/* Problem Section */}
                <h1 className="text-4xl md:text-4xl font-semibold text-white mb-3 antialiased">
                  {page3.problemHeadline}
                </h1>

                {page3.problemBody && page3.problemBody.length > 0 && (
                  <div className="space-y-4 mb-8">
                    {page3.problemBody.map((paragraph, idx) => (
                      <p key={idx} className="text-lg text-white antialiased leading-snug">
                        {paragraph}
                      </p>
                    ))}
                  </div>
                )}

                {/* "What most people try" Section */}
                {page3.tryTitle && (
                  <div className="mt-8 mb-0 border-t border-neutral-700">
                    <h3 className="text-2xl font-semibold text-white mb-1 mt-6 antialiased">
                      {page3.tryTitle}
                    </h3>
                    {page3.tryBullets && page3.tryBullets.length > 0 && (
                      <ul className="space-y-0 ml-10 mb-1">
                        {page3.tryBullets.map((bullet, idx) => (
                          <li key={idx} className="text-lg text-white flex items-start antialiased">
                            <span className="text-xl mr-2">•</span>
                            <span className="leading-relaxed">{bullet}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {page3.tryCloser && (
                      <p className="text-sm ml-10 font-light text-white antialiased leading-relaxed mt-0">
                        {page3.tryCloser}
                      </p>
                    )}
                  </div>
                )}

                {/* Missing Mechanism Section */}
                {page3.mechanismTitle && (
                  <div className="mt-8 pt-6 border-t border-neutral-700">
                    <h3 className="text-2xl font-semibold text-white mb-2 antialiased">
                      {page3.mechanismTitle}
                    </h3>
                    {page3.mechanismBodyTop && (
                      <p className="text-lg ml-10 text-white antialiased leading-relaxed mb-3">
                        {page3.mechanismBodyTop}
                      </p>
                    )}

                    {/* Missing Mechanism Pills */}
                    {page3.mechanismPills && page3.mechanismPills.length > 0 && (
                      <div className="flex ml-10 flex-col gap-3 mb-4">
                        {page3.mechanismPills.map((pill, idx) => (
                          <div
                            key={idx}
                            className="w-full px-5 py-1 border border-white/20 rounded-full text-white/60 text-base font-medium antialiased"
                          >
                            {pill}
                          </div>
                        ))}
                      </div>
                    )}

                    {page3.mechanismBodyBottom && (
                      <p className="ml-10 font-light text-lg text-white antialiased leading-relaxed">
                        {page3.mechanismBodyBottom}
                      </p>
                    )}
                  </div>
                )}

                {/* Method Section */}
                {page3.methodTitle && (
                  <div className="mt-8 mb-0 pt-6 border-t border-neutral-700">
                    <h3 className="text-2xl font-semibold text-white mb-3 antialiased">
                      {page3.methodTitle}
                    </h3>
                    {page3.methodBody && page3.methodBody.length > 0 && (
                      <div className="space-y-0 mb-3 ml-10">
                        {page3.methodBody.map((paragraph, idx) => (
                          <p key={idx} className="text-lg text-white antialiased leading-relaxed">
                            {paragraph}
                          </p>
                        ))}
                      </div>
                    )}

                    {/* "In the video, you'll learn" Section */}
                    {page3.methodLearnTitle && (
                      <div className="mt-0 mb-0 ml-10">
                        <h4 className="text-lg font-semibold text-white mb-2 antialiased">
                          {page3.methodLearnTitle}
                        </h4>
                        {page3.methodLearnBullets && page3.methodLearnBullets.length > 0 && (
                          <ul className="space-y-2 ml-10 mb-6">
                            {page3.methodLearnBullets.map((bullet, idx) => (
                              <li key={idx} className="text-lg text-white flex items-start antialiased">
                                <span className="text-xl mr-2">•</span>
                                <span className="leading-relaxed">{bullet}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}

                    {/* Method CTA Buttons */}
                    <div className="mt-8 mb-6 space-y-4">

                      <Button
                        size="lg"
                        className="w-full px-6 py-8 text-base font-semibold text-center text-neutral-900 bg-denim-900 rounded-lg transition-colors duration-200 hover:opacity-90"
                        onClick={onMethodCtaClick}
                      >
                        {page3.methodCtaLabel}
                      </Button>

                      <div className="mt-4">
                        {methodEmailLink ? (
                          <p className="text-white text-sm font-normal antialiased text-center mb-3">
                            Prefer to watch later?{' '}
                            {methodEmailLink}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </div>
                )}
              </div>

            </div>
  );
}
