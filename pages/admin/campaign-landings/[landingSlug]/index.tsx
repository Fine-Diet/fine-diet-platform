import type { GetServerSideProps } from 'next';
import Head from 'next/head';
import Link from 'next/link';
import { useState } from 'react';

import { isAuthRedirect, requireCampaignEditorFromSSR } from '@/lib/campaigns/campaignAdminAuth';
import { getCampaignCompositionForEditing, getCampaignLandingDraft } from '@/lib/campaigns/campaignLandingApi';
import { getPublishedCampaignSnapshot } from '@/lib/campaigns/campaignPublishApi';
import { isCampaignPublishEnabled } from '@/lib/campaigns/campaignPublishGate';
import type { CampaignLandingRecord } from '@/lib/campaigns/campaignLandingTypes';
import { resolveCampaignCtaState } from '@/lib/campaigns/campaignCtaGuard';

interface PublishedTokens {
  publicationId: string;
  landingUpdatedAt: string | null;
  compositionUpdatedAt: string | null;
}

interface Props {
  landing: CampaignLandingRecord;
  updatedAt: string | null;
  compositionUpdatedAt: string | null;
  published: PublishedTokens | null;
  role: 'editor' | 'admin';
  publishEnabled: boolean;
}

export default function CampaignLandingMetadataEditor({
  landing: initial,
  updatedAt: initialUpdatedAt,
  compositionUpdatedAt,
  published: initialPublished,
  role,
  publishEnabled,
}: Props) {
  const [landing, setLanding] = useState(initial);
  const [updatedAt, setUpdatedAt] = useState(initialUpdatedAt);
  const [published, setPublished] = useState(initialPublished);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [approvalNote, setApprovalNote] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const cta = resolveCampaignCtaState(landing);
  const isAdmin = role === 'admin';
  const canPublish =
    publishEnabled &&
    isAdmin &&
    confirmed &&
    Boolean(updatedAt) &&
    Boolean(compositionUpdatedAt) &&
    !publishing;
  const canUnpublish =
    publishEnabled &&
    isAdmin &&
    confirmed &&
    Boolean(published?.landingUpdatedAt) &&
    Boolean(published?.compositionUpdatedAt) &&
    !publishing;

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError('');
    setSaved(false);
    setNotice('');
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

  async function postPublishAction(action: 'publish' | 'unpublish') {
    setPublishing(true);
    setError('');
    setNotice('');
    try {
      const body =
        action === 'publish'
          ? {
              action,
              confirmed: true,
              approvalNote,
              expectedLandingUpdatedAt: updatedAt,
              expectedCompositionUpdatedAt: compositionUpdatedAt,
            }
          : {
              action,
              confirmed: true,
              expectedPublishedLandingUpdatedAt: published?.landingUpdatedAt ?? null,
              expectedPublishedCompositionUpdatedAt: published?.compositionUpdatedAt ?? null,
            };
      const res = await fetch(`/api/admin/campaign-landings/${landing.landingSlug}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!json.success) {
        const message = json.error ?? (action === 'publish' ? 'Publishing is held.' : 'Unpublish failed.');
        setError(
          res.status === 409
            ? `${message} Reload this page to refresh the composition version token after editing modules.`
            : message,
        );
        return;
      }
      setNotice(
        action === 'publish'
          ? 'Campaign published. Reload to refresh published version tokens.'
          : 'Campaign unpublished. Drafts remain editable.',
      );
      setConfirmed(false);
      if (action === 'unpublish') setPublished(null);
      window.location.reload();
    } finally {
      setPublishing(false);
    }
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
        {saved && <div className="mb-5 rounded-md bg-blue-50 border border-blue-200 px-4 py-3 text-sm text-blue-700">Draft saved. Publishing remains held until the server-side activation gate is enabled.</div>}
        {notice && <div className="mb-5 rounded-md bg-blue-50 border border-blue-200 px-4 py-3 text-sm text-blue-700">{notice}</div>}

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
          </div>
        </form>

        <section className="mt-6 bg-white rounded-lg shadow-sm border border-gray-200 p-5 space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Publish / unpublish</h2>
            <p className="mt-1 text-sm text-gray-600">
              Admin approval uses the current draft and published version tokens. Email send, assessment activation, and checkout stay disabled.
            </p>
          </div>

          {!publishEnabled && (
            <div className="rounded-md bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
              Campaign publishing is held. The live route still returns 403 until a distinct staging rehearsal enables the server-side activation gate.
            </div>
          )}
          {publishEnabled && !isAdmin && (
            <div className="rounded-md bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
              Publishing is admin-only. Editors can continue drafting and previewing.
            </div>
          )}

          <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-gray-500">Draft landing token</dt>
              <dd className="font-mono text-xs text-gray-800 break-all">{updatedAt ?? 'missing'}</dd>
            </div>
            <div>
              <dt className="text-gray-500">Draft composition token</dt>
              <dd className="font-mono text-xs text-gray-800 break-all">{compositionUpdatedAt ?? 'missing'}</dd>
            </div>
            <div>
              <dt className="text-gray-500">Published landing token</dt>
              <dd className="font-mono text-xs text-gray-800 break-all">{published?.landingUpdatedAt ?? 'unpublished'}</dd>
            </div>
            <div>
              <dt className="text-gray-500">Published composition token</dt>
              <dd className="font-mono text-xs text-gray-800 break-all">{published?.compositionUpdatedAt ?? 'unpublished'}</dd>
            </div>
          </dl>

          <label className="block text-sm">
            <span className="text-gray-700">Approval note</span>
            <textarea
              className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900"
              rows={3}
              value={approvalNote}
              onChange={(e) => setApprovalNote(e.target.value)}
              disabled={!isAdmin}
            />
          </label>
          <label className="flex items-start gap-2 text-sm text-gray-800">
            <input
              type="checkbox"
              className="mt-1"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              disabled={!isAdmin}
            />
            <span>I confirm this admin publish or unpublish action for the version tokens shown above.</span>
          </label>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => postPublishAction('publish')}
              disabled={!canPublish}
              className="px-4 py-2 bg-gray-900 text-white text-sm font-medium rounded-md hover:bg-gray-800 disabled:opacity-40"
            >
              {publishing ? 'Working…' : publishEnabled ? 'Publish campaign' : 'Publish held'}
            </button>
            <button
              type="button"
              onClick={() => postPublishAction('unpublish')}
              disabled={!canUnpublish}
              className="px-4 py-2 bg-gray-200 text-gray-800 text-sm font-medium rounded-md hover:bg-gray-300 disabled:opacity-40"
            >
              Unpublish campaign
            </button>
          </div>
        </section>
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
  const [composition, published] = await Promise.all([
    getCampaignCompositionForEditing(landingSlug),
    getPublishedCampaignSnapshot(landingSlug),
  ]);
  return {
    props: {
      landing: landing.data,
      updatedAt: landing.updatedAt,
      compositionUpdatedAt: composition?.updatedAt ?? null,
      published: published
        ? {
            publicationId: published.publicationId,
            landingUpdatedAt: published.landingUpdatedAt,
            compositionUpdatedAt: published.compositionUpdatedAt,
          }
        : null,
      role: auth.role === 'admin' ? 'admin' : 'editor',
      publishEnabled: isCampaignPublishEnabled(),
    },
  };
};
