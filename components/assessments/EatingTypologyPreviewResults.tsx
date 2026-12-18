/**
 * Eating Typology V1.1 founder-review result experience.
 * Uses the shared runner's in-memory preview state and the approved Flow v2
 * result-pack content. No submission, email capture, checkout or data write.
 */
import { useAssessment } from './AssessmentProvider';
import resultSpec from '@/content/assessments/eating-typology/results_v1-internal.json';

const profiles = ['rhythm-keeper','improviser','catch-up-eater','favorites-eater','intentional-eater'] as const;
type Profile = typeof profiles[number];
const supportChoices = [
  { title: 'Explore Nutrition OS', body: 'Your preference is self-guided support. Learn how Fine Diet can help you observe patterns. No trial or checkout is active in this review.' },
  { title: 'Explore individualized nutrition support', body: 'You asked about professional guidance. A practitioner can help determine whether and what kind of support is appropriate. The quiz never assigns tests or care packages.' },
  { title: 'Explore free resources', body: 'You prefer to explore at your own pace. Useful learning should not depend on a purchase or marketing signup.' },
  { title: 'Keep your results', body: 'You do not have to choose a product or support option. Your result and practical exercise stand on their own.' },
];
const goalChoices = ['meal routine','choices when circumstances change','how eating relates to how I feel or perform','ideas and curiosity'];

export function EatingTypologyPreviewResults() {
  const { state } = useAssessment();
  const resultId = state.primaryAvatar;
  const pack = resultSpec.packs[resultId as keyof typeof resultSpec.packs];
  const answerFor = (id: string) => state.answers.find(a => a.questionId === id)?.optionId || '';
  const supportIndex = Number(answerFor('et-q12').match(/-opt-([0-3])$/)?.[1] ?? '3');
  const goalIndex = Number(answerFor('et-q11').match(/-opt-([0-3])$/)?.[1] ?? '3');
  const support = supportChoices[supportIndex] || supportChoices[3];
  const scores = state.scoreMap;
  const supported = profiles.filter(id => {
    const q = id === 'rhythm-keeper' ? [1,6] : id === 'improviser' ? [2,7] : id === 'catch-up-eater' ? [3,8] : id === 'favorites-eater' ? [4,9] : [5,10];
    const values = q.map(i => Number(answerFor(`et-q${i}`).match(/-opt-([0-3])$/)?.[1] ?? -1));
    return values.every(v => v >= 1) && (scores[id] || 0) >= 4;
  }).sort((a,b) => (scores[b] || 0)-(scores[a] || 0));

  if (!pack) return <main className="mx-auto max-w-xl p-8"><h1>Result unavailable</h1><p>There is no published review copy for this result. Do not use fallback Gut Check content.</p></main>;

  return (
    <main className="min-h-screen bg-[#f9f6f1] px-4 py-10 text-[#43382e] sm:px-8 sm:py-16">
      <div className="mx-auto max-w-3xl">
        <div className="mb-8 rounded-lg border border-amber-300 bg-amber-50 px-5 py-3 text-sm text-stone-700">
          <strong>Internal review — V1.1.</strong> In-memory test result. No prospect record, marketing email, checkout or account save.
        </div>
        <div className="rounded-3xl border border-[#e6ddd0] bg-white p-7 sm:p-12">
          <p className="text-xs font-bold uppercase tracking-[0.19em] text-[#8b745e]">Your eating tendency</p>
          <h1 className="mt-4 text-3xl font-semibold sm:text-5xl">{pack.flow.page1.headline}</h1>
          {pack.flow.page1.body.map((text,i) => <p key={i} className="mt-5 text-base leading-relaxed text-stone-700">{text}</p>)}
          <div className="mt-8 rounded-2xl bg-[#f7f2e9] p-6">
            <h2 className="text-lg font-semibold">{pack.flow.page1.snapshotTitle}</h2>
            <ul className="mt-4 list-disc space-y-2 pl-5 text-stone-700">
              {pack.flow.page1.snapshotBullets.map((text,i)=><li key={i}>{text}</li>)}
            </ul>
            <p className="mt-5 text-sm text-stone-700">{pack.flow.page1.meaningBody}</p>
          </div>
          {resultId === 'mixed-tendencies' && (
            <div className="mt-7 space-y-4">
              <h2 className="text-xl font-semibold">Tendencies you may recognize</h2>
              {supported.filter(id => (scores[supported[0]] || 0)-(scores[id] || 0)<=1).map(id => {
                const candidate = resultSpec.packs[id];
                return <div key={id} className="rounded-xl border border-stone-200 p-4">
                  <h3 className="font-semibold">{candidate.label}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-stone-700">{candidate.summary}</p>
                </div>;
              })}
            </div>
          )}
          {resultId !== 'mixed-tendencies' && resultId !== 'no-clear-pattern' && supported.length>1 && (
            <p className="mt-6 text-sm text-stone-600">You also showed some signs of: {supported.filter(id => id!==resultId).map(id => resultSpec.packs[id].label).join(', ')}.</p>
          )}
        </div>
        <div className="mt-6 rounded-3xl border border-[#e6ddd0] bg-white p-7 sm:p-12">
          <p className="text-xs font-bold uppercase tracking-[0.19em] text-[#8b745e]">One practical idea</p>
          <h2 className="mt-4 text-2xl font-semibold">{pack.flow.page2.headline}</h2>
          <p className="mt-4 leading-relaxed text-stone-700">{pack.flow.page2.stepBullets[0]}</p>
          <p className="mt-5 text-sm text-stone-600">You said you would like to explore {goalChoices[goalIndex]}. This is a starting observation, not a medical or nutritional evaluation.</p>
        </div>
        <div className="mt-6 rounded-3xl border border-[#e6ddd0] bg-white p-7 sm:p-12">
          <p className="text-xs font-bold uppercase tracking-[0.19em] text-[#8b745e]">Your next step, your choice</p>
          <h2 className="mt-4 text-2xl font-semibold">{support.title}</h2>
          <p className="mt-4 leading-relaxed text-stone-700">{support.body}</p>
          <p className="mt-5 text-sm text-stone-500">Your support preference, not your type, determines the invitation. No clinical or purchase routing is active.</p>
        </div>
        <div className="mt-8 flex flex-wrap gap-3">
          <a href="/admin/assessments/eating-typology/start" className="rounded-full bg-[#43382e] px-6 py-3 font-semibold text-white">Take the assessment again</a>
          <a href="https://docs.google.com/document/d/1PTD9FDj6U1OBDgT6OvaIxwG1co9cU-ykCE6u071BLf0/edit" target="_blank" rel="noreferrer" className="rounded-full border border-stone-500 px-6 py-3 font-semibold">Review question and result copy</a>
        </div>
      </div>
    </main>
  );
}
