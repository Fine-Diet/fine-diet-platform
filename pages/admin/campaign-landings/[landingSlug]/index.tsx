import type { GetServerSideProps } from 'next';
import Head from 'next/head';
import Link from 'next/link';
import { useState } from 'react';

import { isAuthRedirect, requireCampaignEditorFromSSR } from '@/lib/campaigns/campaignAdminAuth';
import { getCampaignLandingDraft } from '@/lib/campaigns/campaignLandingApi';
import type { CampaignLandingRecord } from '@/lib/campaigns/campaignLandingTypes';
import { resolveCampaignCtaState } from '@/lib/campaigns/campaignCtaGuard';

interface Props {
  landing: CampaignLandingRecord;
  updatedAt: string | null;
}

export default function CampaignLandingMetadataEditor({ landing: initial, updatedAt: initialUpdatedAt }: Props) {
  const [landing, setLanding] = useState(initial);
  const [updatedAt, setUpdatedAt] = useState(initialUpdatedAt);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const cta = resolveCampaignCtaState(landing);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const res = await fetch(`/api/admin/campaign-landings/${landing.landingSlug}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ record: landing, expectedUpdatedAt: updatedAt }),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error ?? 'Save failed');
        return;
      }
      setUpdatedAt(json.updatedAt);
      setSaved(true);
    } finally {
      setSaving(false);
    }
  }

  async function handlePublishHold() {
    const res = await fetch(`/api/admin/campaign-landings/${landing.landingSlug}/publish`, { method: 'POST' });
    const json = await res.json();
    setError(json.error ?? 'Publishing is held.');
  }

  return (
    <>
      <Head>
        <title>{`${landing.title} · Campaign draft`}</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10 text-gray-900">
        <div className="mb-6 text-sm text-gray-500">
          <Link href="/admin/campaign-landings" className="hover:text-gray-700">Campaign landings</Link>
          {' / '}
          <span className="font-mono text-gray-700">{landing.landingSlug}</span>
        </div>
        <div className="mb-6 flex items-center justify-between gap-3 flex-wrap">
          <h1 className="text-2xl font-bold text-gray-900">{landing.title}</h1>
          <div className="flex items-center gap-3 text-sm">
            <Link href={`/admin/campaign-landings/${landing.landingSlug}/composition`} className="text-blue-600 hover:underline">Modules</Link>
            <Link href={`/admin/campaign-landings/${landing.landingSlug}/emails`} className="text-blue-600 hover:underline">Emails</Link>
            <Link href={`/admin/campaign-landings/${landing.landingSlug}/preview`} className="text-blue-600 hover:underline">Preview</Link>
          </div>
        </div>

        {cta.held && (
          <div className="mb-5 rounded-md bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
            {cta.reason} Intended destination: <span className="font-mono">{cta.intendedHref}</span>
          </div>
        )}
        {error && <div className="mb-5 rounded-md bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">{error}</div>}
        {saved && <div className="mb-5 rounded-md bg-blue-50 border border-blue-200 px-4 py-3 text-sm text-blue-700">Draft saved. Publishing remains held.</div>}

        <form onSubmit={handleSave} className="bg-white rounded-lg shadow-sm border border-gray-200 p-5 space-y-4">
          <label className="block text-sm">
            <span className="text-gray-700">Title</span>
            <input className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900" value={landing.title} onChange={(e) => setLanding({ ...landing, title: e.target.value })} />
          </label>
          <label className="block text-sm">
            <span className="text-gray-700">Landing slug</span>
            <input className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 font-mono bg-gray-50 text-gray-900" value={landing.landingSlug} readOnly />
          </label>
          <label className="block text-sm">
            <span className="text-gray-700">Assessment slug</span>
            <input className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 font-mono text-gray-900" value={landing.assessmentSlug} onChange={(e) => setLanding({ ...landing, assessmentSlug: e.target.value })} />
          </label>
          <label className="block text-sm">
            <span className="text-gray-700">Destination mode</span>
            <select className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900" value={landing.destinationMode} onChange={(e) => setLanding({ ...landing, destinationMode: e.target.value as CampaignLandingRecord['destinationMode'] })}>
              <option value="first-question">First question</option>
              <option value="cover">Assessment cover</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="text-gray-700">Notes</span>
            <textarea className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900" rows={4} value={landing.notes ?? ''} onChange={(e) => setLanding({ ...landing, notes: e.target.value })} />
          </label>
          <div className="flex items-center gap-3">
            <button type="submit" disabled={saving} className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-700 disabled:opacity-40">
              {saving ? 'Saving…' : 'Save draft'}
            </button>
            <button type="button" onClick={handlePublishHold} className="px-4 py-2 bg-gray-200 text-gray-600 text-sm font-medium rounded-md">
              Publish held
            </button>
          </div>
        </form>
      </div>
    </>
  );
}

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const auth = await requireCampaignEditorFromSSR(context);
  if (isAuthRedirect(auth)) return auth;
  const landingSlug = String(context.params?.landingSlug ?? '');
  const landing = await getCampaignLandingDraft(landingSlug);
  if (!landing) return { notFound: true };
  return { props: { landing: landing.data, updatedAt: landing.updatedAt } };
};
