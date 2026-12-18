/**
 * Protected, no-write eating typology V1 for internal founder/practitioner review.
 * Deliberately separate from the public assessment registry and CMS publishing gates.
 * Neither completing nor resetting this page writes answers to a server.
 */
import { useState } from 'react';
import type { GetServerSideProps } from 'next';
import Head from 'next/head';
import Link from 'next/link';
import { getCurrentUserWithRoleFromSSR, type AuthenticatedUser } from '@/lib/authServer';
import {
  TYPOLOGY_VERSION, QUESTIONS, FREQUENCY_OPTIONS, GOALS, SUPPORT,
  PROFILES, classifyTypology, type AnswerRecord, type ProfileId,
} from '@/lib/assessments/eatingTypology/internalV1';

interface Props { allowed: boolean }
const yes = 'rounded-xl border border-stone-300 bg-white px-4 py-4 text-left text-stone-800 transition hover:border-stone-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-600';
const chosen = 'border-amber-700 bg-amber-50 ring-1 ring-amber-700';
const doc = 'https://docs.google.com/document/d/1PTD9FDj6U1OBDgT6OvaIxwG1co9cU-ykCE6u071BLf0/edit';

export default function EatingTypologyInternalV1({ allowed }: Props) {
  const [step, setStep] = useState(-1);
  const [answers, setAnswers] = useState<AnswerRecord>({});
  const [showResult, setShowResult] = useState(false);
  if (!allowed) return (
    <main className="min-h-screen bg-stone-100 px-6 py-20 text-center">
      <h1 className="text-2xl font-semibold">Internal review only</h1>
      <p className="mt-4">Sign in with a Fine Diet editor or admin account to access this private assessment preview.</p>
      <Link href="/" className="mt-6 inline-block underline">Return to Fine Diet</Link>
    </main>
  );

  const question = QUESTIONS[step];
  const options: ReadonlyArray<{ value: string | number; label: string }> =
    step < 10 ? FREQUENCY_OPTIONS : step === 10 ? GOALS : SUPPORT;
  const value = question ? answers[question.id] : null;
  const result = showResult ? classifyTypology(answers) : null;
  const reset = () => { setAnswers({}); setShowResult(false); setStep(-1); };
  const finish = () => { setShowResult(true); setStep(QUESTIONS.length); };
  return (
    <>
      <Head>
        <title>Eating Typology V1 — Internal Fine Diet Review</title>
        <meta name="robots" content="noindex,nofollow,noarchive" />
      </Head>
      <main className="min-h-screen bg-[#f9f6f1] px-4 py-8 text-stone-800 sm:px-8 sm:py-12">
        <div className="mx-auto max-w-2xl">
          <div className="mb-7 flex flex-wrap items-center justify-between gap-2 text-xs uppercase tracking-widest text-stone-600">
            <span>Fine Diet / Internal Review</span>
            <span>Questions {TYPOLOGY_VERSION.questions} · Results {TYPOLOGY_VERSION.results} · Rules {TYPOLOGY_VERSION.rules}</span>
          </div>
          <div className="mb-8 rounded-xl border border-amber-700/30 bg-amber-50 px-4 py-3 text-sm text-stone-700">
            <strong>Founder test V1 — not public or clinically validated.</strong> Your selections stay in this browser session; this preview does not save results, send emails, create accounts or connect to checkout.
          </div>
          {step === -1 && !showResult && (
            <section className="rounded-3xl border border-stone-200 bg-white p-7 shadow-sm sm:p-11">
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-stone-500">General eating typology</p>
              <h1 className="mt-5 text-4xl font-semibold tracking-tight sm:text-5xl">What does your diet look like?</h1>
              <p className="mt-5 text-lg leading-relaxed text-stone-600">Discover your eating tendencies, what shapes your everyday food choices, and something new to explore about yourself.</p>
              <p className="mt-5 text-sm text-stone-500">12 questions · About 3 minutes · No grade or diagnosis</p>
              <button type="button" onClick={() => setStep(0)} className="mt-8 w-full rounded-xl bg-[#43382e] px-6 py-4 font-semibold text-white hover:bg-[#5a493b]">Discover your nutrition type</button>
            </section>
          )}
          {step >= 0 && step < QUESTIONS.length && !showResult && (
            <section className="rounded-3xl border border-stone-200 bg-white p-6 shadow-sm sm:p-10">
              <div className="mb-6 flex items-center justify-between gap-4 text-sm text-stone-500">
                <span>Question {step + 1} of {QUESTIONS.length}</span><span>{Math.round((step / QUESTIONS.length) * 100)}% complete</span>
              </div>
              <div className="mb-8 h-1.5 overflow-hidden rounded-full bg-stone-100">
                <div className="h-full bg-amber-700" style={{ width: `${(step / QUESTIONS.length) * 100}%` }} />
              </div>
              <p className="mb-3 text-sm text-stone-500">{step < 10 ? 'Think about the past seven days. How often was this true for you?' : 'A little about your interests'}</p>
              <h1 className="mb-8 text-2xl font-semibold leading-tight sm:text-3xl">{question.prompt}</h1>
              <div role="radiogroup" aria-label={question.prompt} className="grid gap-3">
                {options.map(option => (
                  <button type="button" role="radio" aria-checked={value === option.value} key={String(option.value)}
                    onClick={() => setAnswers(previous => ({ ...previous, [question.id]: option.value }))}
                    className={`${yes} ${value === option.value ? chosen : ''}`}>
                    <span className="mr-3 inline-flex h-5 w-5 items-center justify-center rounded-full border border-stone-500" aria-hidden="true">{value === option.value ? '●' : ''}</span>{option.label}
                  </button>
                ))}
              </div>
              <div className="mt-8 flex justify-between gap-3">
                <button type="button" onClick={() => setStep(step === 0 ? -1 : step - 1)} className="rounded-xl border border-stone-300 px-5 py-3 font-medium">Back</button>
                <button type="button" disabled={value === undefined} onClick={() => step === QUESTIONS.length - 1 ? finish() : setStep(step + 1)}
                  className="rounded-xl bg-[#43382e] px-7 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40">
                  {step === QUESTIONS.length - 1 ? 'See my results' : 'Continue'}
                </button>
              </div>
            </section>
          )}
          {result && (
            <section className="space-y-6">
              <div className="rounded-3xl border border-stone-200 bg-white p-7 shadow-sm sm:p-10">
                <p className="text-xs font-semibold uppercase tracking-widest text-stone-500">Your eating tendency / V1</p>
                <h1 className="mt-4 text-3xl font-semibold sm:text-4xl">{result.heading}</h1>
                <p className="mt-5 leading-relaxed text-stone-600">{result.explanation}</p>
                {result.displayed.length > 0 && (
                  <div className="mt-7 space-y-4">
                    {result.displayed.map((id: ProfileId) => (
                      <div key={id} className="rounded-xl bg-[#f7f2e8] p-5">
                        {result.kind === 'mixed' && <h2 className="mb-2 text-xl font-semibold">{PROFILES[id].label}</h2>}
                        {result.kind === 'mixed' && <p className="text-sm leading-relaxed">{PROFILES[id].description}</p>}
                        <p className="mt-2 text-sm"><strong>Something to explore:</strong> {PROFILES[id].explore}</p>
                      </div>
                    ))}
                  </div>
                )}
                {result.displayed.length === 0 && (
                  <div className="mt-6 rounded-xl bg-[#f7f2e8] p-5"><strong>Something to explore:</strong> {result.action}</div>
                )}
                {result.secondary.length > 0 && (
                  <p className="mt-5 text-sm text-stone-600">Other tendencies worth noting: {result.secondary.map(id => PROFILES[id].label).join(', ')}.</p>
                )}
                <p className="mt-6 text-xs text-stone-500">This brief self-report describes tendencies, not dietary quality, nutritional adequacy, health or a fixed personal identity. Results can change.</p>
              </div>
              <div className="rounded-3xl border border-stone-200 bg-white p-7 shadow-sm sm:p-10">
                <p className="text-xs font-semibold uppercase tracking-widest text-stone-500">Where to go from here</p>
                <h2 className="mt-3 text-2xl font-semibold">{result.nextStep.label}</h2>
                <p className="mt-4 leading-relaxed text-stone-600">{result.nextStep.description}</p>
                <p className="mt-5 text-sm text-stone-500">This recommendation is based only on your stated support preference, independently of the eating type. Purchases, email marketing and clinical intake are disabled for this internal preview.</p>
              </div>
              <div className="flex flex-wrap gap-3">
                <button type="button" onClick={reset} className="rounded-xl bg-[#43382e] px-6 py-3 font-semibold text-white">Retake with different answers</button>
                <a href={doc} target="_blank" rel="noreferrer" className="rounded-xl border border-stone-400 px-6 py-3 font-semibold">Review or edit V1 content</a>
              </div>
            </section>
          )}
          <p className="mt-8 text-xs text-stone-500">Internal prototype. No results are sent to Fine Diet, saved to an account, or shared with third parties. Versioned code and QA review are required before customer launch.</p>
        </div>
      </main>
    </>
  );
}

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const user: AuthenticatedUser | null = await getCurrentUserWithRoleFromSSR(context);
  // Fail closed unless an authenticated editor or admin; protects the entire page, not just the button.
  return { props: { allowed: user?.role === 'editor' || user?.role === 'admin' } };
};
