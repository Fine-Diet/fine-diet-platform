import Link from 'next/link';

import type { PartnerDeskSlice } from '@/lib/commercial/types';

const LINKS = [
  { href: '/partner', label: 'Home' },
  { href: '/partner/performance', label: 'Performance' },
  { href: '/partner/payments', label: 'Payments' },
  { href: '/partner/agreement', label: 'Agreement' },
];

export function PartnerDeskView({
  section,
  desk,
  preview,
}: {
  section: 'home' | 'performance' | 'payments' | 'agreement';
  desk: PartnerDeskSlice;
  preview: boolean;
}) {
  return (
    <div className="min-h-screen bg-brand-50 text-brand-900">
      <header className="bg-brand-900 px-6 py-4 text-brand-50">
        <p className="font-serif text-xl">Fine Diet</p>
        <p className="text-xs uppercase tracking-wide text-accent-300">Partner desk</p>
        <nav className="mt-3 flex flex-wrap gap-4 text-sm">
          {LINKS.map((link) => (
            <Link key={link.href} href={preview ? `${link.href}?preview=${desk.partner?.id ?? ''}` : link.href} className="underline">
              {link.label}
            </Link>
          ))}
        </nav>
      </header>
      <main className="mx-auto max-w-3xl px-6 py-8">
        {desk.mode === 'admin_preview' && (
          <p className="mb-4 rounded-md bg-neutral-900 px-4 py-3 text-sm text-brand-50">
            Admin preview of one partner. This is not that partner’s session.
          </p>
        )}
        {!desk.partner && (
          <section>
            <h1 className="text-3xl font-semibold">No partner profile</h1>
            <p className="mt-3 text-brand-700">This account is not linked to a partner record, so there is nothing to show. Other partners’ agreements and payments stay hidden.</p>
          </section>
        )}
        {desk.partner && section === 'home' && (
          <section>
            <h1 className="text-3xl font-semibold">{desk.partner.displayName}</h1>
            <p className="mt-3">Onboarding: {desk.partner.onboarding}. Relationship: {desk.partner.partnership}.</p>
            <p className="mt-2 text-sm text-brand-700">Your desk shows your agreements, your resources, and payment status when Affiliate Payout has a ledger contract. It does not show other partners or member health information.</p>
          </section>
        )}
        {desk.partner && section === 'performance' && (
          <section>
            <h1 className="text-3xl font-semibold">Performance</h1>
            <p className="mt-3">Attributed checkouts: blank. Clicks: blank.</p>
            <p className="mt-2 text-sm text-brand-700">{desk.performance.reason}</p>
          </section>
        )}
        {desk.partner && section === 'payments' && (
          <section>
            <h1 className="text-3xl font-semibold">Payments</h1>
            <p className="mt-3">Standard planning rule: $12 on the first annual paid term, or $6 then $6 across the first two quarterly paid terms. Nothing on a trial.</p>
            <p className="mt-3">Amount owed: {desk.payments.owedCents == null ? 'blank' : desk.payments.owedCents}. Amount paid: {desk.payments.paidCents == null ? 'blank' : desk.payments.paidCents}.</p>
            <p className="mt-2 text-sm text-brand-700">Source: {desk.payments.source}. Payout controls are not part of this desk.</p>
            <button type="button" disabled className="mt-4 rounded-md bg-brand-100 px-3 py-2 text-sm text-brand-700">Payout controls are not part of this desk</button>
          </section>
        )}
        {desk.partner && section === 'agreement' && (
          <section>
            <h1 className="text-3xl font-semibold">Agreement</h1>
            {desk.agreements.map((agreement) => (
              <article key={agreement.id} className="mt-4 rounded-[14px] border border-[#d8d3c6] bg-[#fffcf6] p-4">
                <h2 className="font-medium">{agreement.title} · version {agreement.version} · {agreement.status}</h2>
                <p className="mt-2 whitespace-pre-wrap text-sm">{agreement.body}</p>
                <ul className="mt-2 text-xs text-brand-700">
                  {desk.signoffs.filter((item) => item.agreementVersionId === agreement.id).map((item) => (
                    <li key={item.id}>{item.signedAt} · {item.method} · {item.documentSha256}</li>
                  ))}
                </ul>
              </article>
            ))}
            <h2 className="mt-6 font-medium">Resources</h2>
            <ul className="mt-2 text-sm">
              {desk.resources.map((resource) => <li key={resource.id}>{resource.title}</li>)}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}
