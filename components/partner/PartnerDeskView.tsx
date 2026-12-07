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
        {desk.closed && (
          <section>
            <h1 className="text-3xl font-semibold">Partner desk unavailable</h1>
            <p className="mt-3 text-brand-700">{desk.closedReason}</p>
          </section>
        )}
        {!desk.closed && desk.mode === 'admin_preview' && (
          <p className="mb-4 rounded-md bg-neutral-900 px-4 py-3 text-sm text-brand-50">
            Admin preview of one partner. This is not that partner’s session.
          </p>
        )}
        {!desk.closed && !desk.partner && (
          <section>
            <h1 className="text-3xl font-semibold">No partner profile</h1>
            <p className="mt-3 text-brand-700">This account is not linked to a partner record, so there is nothing to show. Other partners’ agreements and payments stay hidden.</p>
          </section>
        )}
        {!desk.closed && desk.partner && section === 'home' && (
          <section className="space-y-4">
            <h1 className="text-3xl font-semibold">{desk.partner.displayName}</h1>
            <p>Relationship: {desk.partner.partnership === 'affiliate' ? 'Affiliate' : 'Non-commission partner'}.</p>
            <p>Onboarding stage: {desk.partner.onboarding}.</p>
            <p>Agreements on file: {desk.agreements.length}. Resources on file: {desk.resources.length}.</p>
            <p className="text-sm text-brand-700">This desk shows only the partner linked to this sign-in. It does not show other partners, company totals, or member health information.</p>
            <p className="text-sm text-brand-700">Notices are disabled. Nothing is sent from this desk.</p>
          </section>
        )}
        {!desk.closed && desk.partner && section === 'performance' && (
          <section className="space-y-3">
            <h1 className="text-3xl font-semibold">Performance</h1>
            <p>Attributed checkouts: unavailable.</p>
            <p>Clicks: unavailable.</p>
            <p className="text-sm text-brand-700">{desk.performance.reason}</p>
            <p className="text-sm text-brand-700">Company checkout totals are not shown here, including when this partner’s own attribution is unavailable.</p>
          </section>
        )}
        {!desk.closed && desk.partner && section === 'payments' && (
          <section className="space-y-3">
            <h1 className="text-3xl font-semibold">Payments</h1>
            <p>Amount owed: {desk.payments.owedCents == null ? 'unavailable' : desk.payments.owedCents}.</p>
            <p>Amount paid: {desk.payments.paidCents == null ? 'unavailable' : desk.payments.paidCents}.</p>
            <p className="text-sm text-brand-700">Source: {desk.payments.source}. Affiliate Payout owns the ledger. This desk cannot move money.</p>
            <h2 className="pt-2 text-lg font-medium">Payment history</h2>
            {desk.paymentHistory.length === 0 ? (
              <p className="text-sm text-brand-700">{desk.paymentHistoryReason}</p>
            ) : null}
            <button type="button" disabled className="rounded-md bg-brand-100 px-3 py-2 text-sm text-brand-700">Payout controls are not part of this desk</button>
          </section>
        )}
        {!desk.closed && desk.partner && section === 'agreement' && (
          <section>
            <h1 className="text-3xl font-semibold">Agreement</h1>
            {desk.agreements.length === 0 ? (
              <p className="mt-3 text-sm text-brand-700">No agreement is on file for this partner. Another partner’s terms stay hidden.</p>
            ) : desk.agreements.map((agreement) => (
              <article key={agreement.id} className="mt-4 rounded-[14px] border border-[#d8d3c6] bg-[#fffcf6] p-4">
                <h2 className="font-medium">{agreement.title} · version {agreement.version} · {agreement.status}</h2>
                <p className="mt-2 whitespace-pre-wrap text-sm">{agreement.body}</p>
                <ul className="mt-2 text-xs text-brand-700">
                  {desk.signoffs.filter((item) => item.agreementVersionId === agreement.id).map((item) => (
                    <li key={item.id}>{item.signedAt} · {item.method} · {item.documentSha256}</li>
                  ))}
                </ul>
                {desk.signoffs.filter((item) => item.agreementVersionId === agreement.id).length === 0 && (
                  <p className="mt-2 text-xs text-brand-700">No sign-off is recorded for this version.</p>
                )}
              </article>
            ))}
            <h2 className="mt-6 font-medium">Resources</h2>
            {desk.resources.length === 0 ? (
              <p className="mt-2 text-sm text-brand-700">No resources are on file for this partner.</p>
            ) : (
              <ul className="mt-2 text-sm">
                {desk.resources.map((resource) => <li key={resource.id}>{resource.title}</li>)}
              </ul>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
