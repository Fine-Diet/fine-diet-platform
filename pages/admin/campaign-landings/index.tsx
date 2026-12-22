import type { GetServerSideProps } from 'next';
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useState } from 'react';

import { isAuthRedirect, requireCampaignEditorFromSSR } from '@/lib/campaigns/campaignAdminAuth';
import { listCampaignLandings } from '@/lib/campaigns/campaignLandingApi';
import type { CampaignLandingRecord } from '@/lib/campaigns/campaignLandingTypes';

interface Props {
  campaigns: CampaignLandingRecord[];
}

export default function CampaignLandingsAdminList({ campaigns: initial }: Props) {
  const router = useRouter();
  const [campaigns] = useState(initial);
  const [landingSlug, setLandingSlug] = useState('');
  const [assessmentSlug, setAssessmentSlug] = useState('');
  const [title, setTitle] = useState('');
  const [cloneSource, setCloneSource] = useState(initial[0]?.landingSlug ?? '');
  const [cloneSlug, setCloneSlug] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/admin/campaign-landings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ landingSlug, assessmentSlug, title }),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error ?? 'Create failed');
        return;
      }
      router.push(`/admin/campaign-landings/${json.landingSlug}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleClone(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const res = await fetch('/api/admin/campaign-landings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'clone',
          sourceLandingSlug: cloneSource,
          landingSlug: cloneSlug,
        }),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error ?? 'Clone failed');
        return;
      }
      router.push(`/admin/campaign-landings/${json.landingSlug}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Head>
        <title>Campaign landings · Admin</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10 text-gray-900">
        <div className="mb-6">
          <Link href="/admin" className="text-sm text-gray-500 hover:text-gray-700">← Admin</Link>
          <h1 className="mt-2 text-2xl font-bold text-gray-900">Campaign landings</h1>
          <p className="mt-2 text-sm text-gray-600">
            Author unpublished campaign drafts in the production CMS. Landing slug and assessment slug stay independent.
            Publishing, public assessment activation, email sending, and checkout stay held.
          </p>
        </div>

        {error && (
          <div className="mb-5 rounded-md bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">{error}</div>
        )}

        <div className="bg-white rounded-lg shadow-sm border border-gray-200 mb-6 overflow-hidden">
          {campaigns.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-gray-400">No campaign drafts yet.</div>
          ) : (
            <ul className="divide-y divide-gray-100">
              {campaigns.map((campaign) => (
                <li key={campaign.landingSlug} className="px-5 py-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-gray-900">{campaign.title}</div>
                    <div className="mt-1 text-xs text-gray-500 font-mono">
                      landing:{campaign.landingSlug} · assessment:{campaign.assessmentSlug}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 text-sm">
                    <Link href={`/admin/campaign-landings/${campaign.landingSlug}`} className="text-blue-600 hover:underline">Edit</Link>
                    <Link href={`/admin/campaign-landings/${campaign.landingSlug}/composition`} className="text-blue-600 hover:underline">Modules</Link>
                    <Link href={`/admin/campaign-landings/${campaign.landingSlug}/emails`} className="text-blue-600 hover:underline">Emails</Link>
                    <Link href={`/admin/campaign-landings/${campaign.landingSlug}/preview`} className="text-blue-600 hover:underline">Preview</Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <form onSubmit={handleCreate} className="bg-white rounded-lg shadow-sm border border-gray-200 p-5 mb-4 space-y-3">
          <h2 className="text-sm font-semibold text-gray-700">New campaign draft</h2>
          <input className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 placeholder-gray-400" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <input className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-mono text-gray-900 placeholder-gray-400" placeholder="landing-slug" value={landingSlug} onChange={(e) => setLandingSlug(e.target.value)} />
          <input className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-mono text-gray-900 placeholder-gray-400" placeholder="assessment-slug" value={assessmentSlug} onChange={(e) => setAssessmentSlug(e.target.value)} />
          <button type="submit" disabled={busy} className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-700 disabled:opacity-40">
            Create draft
          </button>
        </form>

        <form onSubmit={handleClone} className="bg-white rounded-lg shadow-sm border border-gray-200 p-5 space-y-3">
          <h2 className="text-sm font-semibold text-gray-700">Clone campaign draft</h2>
          <select className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900" value={cloneSource} onChange={(e) => setCloneSource(e.target.value)}>
            {campaigns.map((campaign) => (
              <option key={campaign.landingSlug} value={campaign.landingSlug}>{campaign.title}</option>
            ))}
          </select>
          <input className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-mono text-gray-900 placeholder-gray-400" placeholder="new-landing-slug" value={cloneSlug} onChange={(e) => setCloneSlug(e.target.value)} />
          <button type="submit" disabled={busy || campaigns.length === 0} className="px-4 py-2 bg-gray-800 text-white text-sm font-medium rounded-md hover:bg-gray-700 disabled:opacity-40">
            Clone draft
          </button>
        </form>
      </div>
    </>
  );
}

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  const auth = await requireCampaignEditorFromSSR(context);
  if (isAuthRedirect(auth)) return auth;
  const campaigns = await listCampaignLandings();
  return { props: { campaigns } };
};
