/**
 * Protected review of nine draft email messages. This page never sends mail.
 * Sender, template design, consent orchestration and Resend setup are separate
 * release-gated integrations.
 */
import Head from 'next/head';
import Link from 'next/link';
import type { GetServerSideProps } from 'next';
import { useState } from 'react';
import { getCurrentUserWithRoleFromSSR } from '@/lib/authServer';
import { EATING_TYPOLOGY_EMAIL_DRAFTS } from '@/lib/marketing/eatingTypologyFunnelEmails';

interface Props { allowed: boolean }
export default function EatingTypologyEmailDraftReview({ allowed }: Props) {
  const [selected, setSelected] = useState('E1');
  if (!allowed) {
    return (
      <>
        <Head><title>Fine Diet · Restricted Email Review</title><meta name="robots" content="noindex,nofollow,noarchive" /></Head>
        <main className="min-h-screen bg-stone-100 px-6 py-20 text-center">
          <h1 className="text-3xl font-semibold text-stone-800">Internal email review</h1>
          <p className="mt-4 text-stone-600">Fine Diet editor or admin access is required.</p>
        </main>
      </>
    );
  }
  const email = EATING_TYPOLOGY_EMAIL_DRAFTS.find(item => item.key === selected) ?? EATING_TYPOLOGY_EMAIL_DRAFTS[0];
  return (
    <>
      <Head><title>[Review] Eating Typology Email Drafts · Fine Diet</title><meta name="robots" content="noindex,nofollow,noarchive" /></Head>
      <main className="min-h-screen bg-brand-50 px-5 pb-24 pt-8 text-brand-900 sm:px-8">
        <div className="mx-auto max-w-6xl">
          <nav className="flex flex-wrap gap-4 text-sm">
            <Link className="underline underline-offset-4" href="/admin/funnels/eating-typology">← Landing page</Link>
            <Link className="underline underline-offset-4" href="/admin/assessments/eating-typology/start">Assessment</Link>
          </nav>
          <div className="mb-8 mt-10">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-brand-900/60">Fine Diet · Funnel V1</p>
            <h1 className="mt-2 text-4xl font-semibold">Email sequence review</h1>
            <p className="mt-3 max-w-3xl text-base text-brand-900/70">
              Nine draft messages across results, education, self-guided app and guided care. This is a visual-only review; no emails are sent.
            </p>
          </div>
          <div className="grid gap-6 lg:grid-cols-[290px_1fr]">
            <div className="space-y-2" aria-label="Email selection">
              {EATING_TYPOLOGY_EMAIL_DRAFTS.map(item => (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setSelected(item.key)}
                  aria-pressed={selected === item.key}
                  className={'w-full rounded-2xl border p-4 text-left transition-colors ' +
                    (selected === item.key ? 'border-brand-900 bg-denim-900' : 'border-brand-900/20 bg-white hover:bg-denim-900/50')}
                >
                  <span className="block text-xs font-semibold uppercase tracking-widest">{item.key} · {item.category}</span>
                  <span className="mt-2 block text-sm font-semibold">{item.subject}</span>
                  <span className="mt-1 block text-xs opacity-60">{item.timing}</span>
                </button>
              ))}
            </div>
            <div className="space-y-5">
              <section className="rounded-2xl border border-brand-900/15 bg-white p-5 sm:p-7">
                <div className="flex flex-wrap justify-between gap-2">
                  <h2 className="font-semibold">Delivery rules</h2>
                  <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900">DRAFT · NO SEND</span>
                </div>
                <p className="mt-3 text-sm"><strong>Timing:</strong> {email.timing}</p>
                <p className="mt-2 text-sm"><strong>Eligibility:</strong> {email.eligibility}</p>
                <p className="mt-2 text-sm"><strong>Destination:</strong> {email.ctaDestination}</p>
                <p className="mt-3 text-xs text-brand-900/60">Email design, sender verification, secure links and consent/suppression workflows still require review.</p>
              </section>
              <article className="overflow-hidden rounded-3xl border border-brand-900/15 bg-white shadow-sm">
                <div className="border-b border-brand-900/10 bg-brand-50 p-5 text-sm sm:px-8">
                  <p><strong>From:</strong> Fine Diet (sender unconfigured)</p>
                  <p className="mt-2"><strong>Subject:</strong> {email.subject}</p>
                  <p className="mt-1 text-brand-900/60"><strong>Preview:</strong> {email.preheader}</p>
                </div>
                <div className="mx-auto max-w-[620px] space-y-5 px-6 py-12 sm:px-12">
                  <h2 className="text-3xl font-semibold">Fine Diet</h2>
                  {email.body.map((paragraph, index) => (
                    <p key={index} className="text-base leading-relaxed text-brand-900/80">{paragraph}</p>
                  ))}
                  <div className="rounded-full bg-gradient-to-bl from-denim-500 to-denim-900 px-6 py-4 text-center font-semibold text-neutral-900">
                    {email.ctaLabel}
                  </div>
                  <p className="border-t border-brand-900/10 pt-5 text-xs leading-relaxed text-brand-900/55">
                    {email.category === 'transactional'
                      ? 'Transactional service message only. No promotional additions.'
                      : 'You are receiving this because you opted into this type of Fine Diet email. Preference and unsubscribe links will be supplied when sending is implemented.'}
                  </p>
                </div>
              </article>
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const user = await getCurrentUserWithRoleFromSSR(context);
  return { props: { allowed: user?.role === 'editor' || user?.role === 'admin' } };
};
