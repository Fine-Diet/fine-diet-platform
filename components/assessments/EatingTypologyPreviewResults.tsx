/**
 * Eating Typology V1.1 founder-review result experience.
 * Renders with the same three-page presentation used by saved ResultsScreen.
 * In-memory preview only: no account, session, email, payment or marketing writes.
 */
import React, { useState } from 'react';
import { useAssessment } from './AssessmentProvider';
import {
  ResultsFlowShell,
  ResultsFlowPageOne,
  ResultsFlowPageTwoIntro,
  ResultsFlowPageThree,
} from './ResultsFlowLayout';
import { resolveResultsScreenContent } from '@/lib/assessments/results/resolveResultsScreenContent';
import type { ResultsPack } from '@/lib/assessments/results/loadResultsPack';
import resultSpec from '@/content/assessments/eating-typology/results_v1-internal.json';

const profiles = ['rhythm-keeper', 'improviser', 'catch-up-eater', 'favorites-eater', 'intentional-eater'] as const;

const supportChoices = [
  {
    title: 'Explore Nutrition OS',
    body: 'You prefer a self-guided tool to notice eating patterns and explore changes. There is no active trial or checkout in this internal review.',
  },
  {
    title: 'Explore individualized nutrition support',
    body: 'You asked about working with a nutrition professional. Practitioner review—not an eating type—determines what support is appropriate. The quiz does not assign labs or care packages.',
  },
  {
    title: 'Explore free resources',
    body: 'You prefer educational resources you can explore at your own pace. These insights do not require a purchase or marketing signup.',
  },
  {
    title: 'Keep your results',
    body: 'You do not need to choose a product or type of support. Your eating tendency and practical observation can stand on their own.',
  },
] as const;

const goalChoices = [
  'building a meal routine',
  'making choices when plans change',
  'exploring how your eating relates to how you feel or perform',
  'discovering ideas and learning more about your habits',
] as const;

const reviewDoc = 'https://docs.google.com/document/d/1PTD9FDj6U1OBDgT6OvaIxwG1co9cU-ykCE6u071BLf0/edit';

export function EatingTypologyPreviewResults() {
  const { state } = useAssessment();
  const [screenIndex, setScreenIndex] = useState<0 | 1 | 2>(0);
  const resultId = state.primaryAvatar;
  const pack = resultSpec.packs[resultId as keyof typeof resultSpec.packs];
  const answerFor = (id: string) => state.answers.find(answer => answer.questionId === id)?.optionId || '';
  const goalIndex = Number(answerFor('et-q11').match(/-opt-([0-3])$/)?.[1] ?? '3');
  const supportIndex = Number(answerFor('et-q12').match(/-opt-([0-3])$/)?.[1] ?? '3');
  const support = supportChoices[supportIndex] || supportChoices[3];
  const scores = state.scoreMap;
  const supported = profiles.filter(id => {
    const positions = id === 'rhythm-keeper' ? [1, 6] : id === 'improviser' ? [2, 7] : id === 'catch-up-eater' ? [3, 8] : id === 'favorites-eater' ? [4, 9] : [5, 10];
    const values = positions.map(i => Number(answerFor(`et-q${i}`).match(/-opt-([0-3])$/)?.[1] ?? -1));
    return values.every(v => v >= 1) && (scores[id] || 0) >= 4;
  }).sort((a, b) => (scores[b] || 0) - (scores[a] || 0));

  if (!pack) {
    return <main className="min-h-screen bg-brand-900 px-8 py-16 text-white"><h1 className="text-3xl font-semibold">Result unavailable</h1><p className="mt-4">No Eating Typology V1 review content exists for this result. We do not substitute another assessment's copy.</p></main>;
  }

  const resolved = resolveResultsScreenContent(pack as ResultsPack, resultId);
  const { page1, page2, page3 } = resolved;
  // Keep the approved result narrative, then present a preference-specific, non-purchasing invitation.
  const individualPage3 = {
    ...page3,
    methodTitle: support.title,
    methodBody: [support.body, 'Your support preference, not your eating type, determines this invitation.'],
    methodLearnTitle: 'Where to go from here',
    methodLearnBullets: [
      'Use the small observation from your result at your own pace.',
      'Share feedback on the questions and result descriptions with Jordan.',
      'Return to the assessment whenever you want to try different answers.',
    ],
    methodCtaLabel: 'Review V1 questions and results',
    methodCtaUrl: reviewDoc,
  };

  const navigate = (next: 0 | 1 | 2) => {
    setScreenIndex(next);
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const topSupported = supported.length
    ? supported.filter(id => (scores[supported[0]] || 0) - (scores[id] || 0) <= 1)
    : [];

  return (
    <ResultsFlowShell currentPage={screenIndex + 1}>
      <div role="status" className="mb-8 rounded-lg border border-amber-300 bg-amber-100 px-5 py-3 text-sm text-amber-950">
        <strong>Internal V1.1 review.</strong> Preview results are computed in memory. No customer record, email, checkout, or account save is created.
      </div>
      {screenIndex === 0 && (
        <>
          <ResultsFlowPageOne page1={page1} onNext={() => navigate(1)} />
          {resultId === 'mixed-tendencies' && topSupported.length > 0 && (
            <section className="mx-4 mt-8 border-t border-white/30 pt-6 text-white">
              <h2 className="text-2xl font-semibold">The tendencies you may recognize</h2>
              {topSupported.map(id => (
                <div key={id} className="mt-5">
                  <h3 className="text-xl font-semibold text-white">{resultSpec.packs[id].label}</h3>
                  <p className="mt-2 text-lg leading-relaxed">{resultSpec.packs[id].summary}</p>
                </div>
              ))}
            </section>
          )}
          {resultId !== 'mixed-tendencies' && resultId !== 'no-clear-pattern' && supported.length > 1 && (
            <p className="mx-4 mt-6 text-sm text-white/80">
              You also showed some signs of: {supported.filter(id => id !== resultId).map(id => resultSpec.packs[id].label).join(', ')}.
            </p>
          )}
        </>
      )}
      {screenIndex === 1 && (
        <section className="pb-8">
          <div className="mb-8 px-4">
            <ResultsFlowPageTwoIntro page2={page2} />
            <p className="mt-5 text-base leading-relaxed text-white">
              Your selected area of interest is {goalChoices[goalIndex]}. This is a starting point for self-discovery, not a nutrition grade.
            </p>
          </div>
          <div className="w-full px-4 pb-6">
            <button type="button" onClick={() => navigate(2)} className="w-full rounded-lg bg-denim-900 px-6 py-6 text-base font-bold text-neutral-900 hover:opacity-90">
              Next
            </button>
            <button type="button" onClick={() => navigate(0)} className="w-full py-4 text-center text-base font-semibold text-brand-300 hover:opacity-70">
              Back
            </button>
          </div>
        </section>
      )}
      {screenIndex === 2 && (
        <>
          <ResultsFlowPageThree
            page3={individualPage3}
            onMethodCtaClick={() => window.open(reviewDoc, '_blank', 'noopener,noreferrer')}
          />
          <div className="px-4">
            <button type="button" onClick={() => navigate(1)} className="w-full py-4 text-base font-semibold text-brand-300 hover:opacity-70">Back</button>
            <a href="/admin/assessments/eating-typology/start" className="mt-2 block w-full rounded-lg border-2 border-white px-6 py-5 text-center font-semibold text-white hover:bg-white/10">Take the assessment again</a>
          </div>
        </>
      )}
    </ResultsFlowShell>
  );
}
