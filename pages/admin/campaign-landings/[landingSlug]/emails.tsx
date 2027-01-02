import type { GetServerSideProps } from 'next';
import { CampaignDesignWorkspace } from '@/components/admin/CampaignDesignWorkspace';
import { campaignSequenceHref, selectSequenceKey, type DesignerVersion } from '@/lib/campaigns/designerEntry';
import { designerEnabled, readInitialDesigner } from '@/lib/campaigns/hybridServer';
import { EmailDesigner } from '@/components/admin/EmailDesigner';
import { designSchema, newDesign } from '@/lib/campaigns/emailDesign';
import { EmailProofPanel } from '@/components/admin/EmailProofPanel';
import Head from 'next/head';
import Link from 'next/link';
import { useMemo, useState } from 'react';

import { isAuthRedirect, requireCampaignEditorFromSSR } from '@/lib/campaigns/campaignAdminAuth';
import { getCampaignEmailsDraft, getCampaignLandingDraft } from '@/lib/campaigns/campaignLandingApi';
import type { CampaignEmailDraft, CampaignEmailSequence, CampaignLandingRecord } from '@/lib/campaigns/campaignLandingTypes';

interface Props {
  landing: CampaignLandingRecord;
  sequence: CampaignEmailSequence;
  updatedAt: string | null;
  initialKey: string;
  v2: {scope:string;initial:DesignerVersion} | null;
  v2Enabled: boolean;
}

export default function CampaignEmailsEditor(props: Props) {
  const {landing, sequence, v2, initialKey}=props;
  if(v2) return <CampaignDesignWorkspace key={v2.scope} scope={v2.scope} initial={v2.initial}
    backHref={'/admin/campaign-landings/'+landing.landingSlug}
    backLabel="Campaign landing"
    legacyHref={campaignSequenceHref(landing.landingSlug,initialKey,true)}
    messages={sequence.emails.map(email=>({key:email.key,subject:email.subject,href:campaignSequenceHref(landing.landingSlug,email.key)}))}
    activeKey={initialKey}/>;
  return <LegacySequenceEditor {...props}/>;
}

function LegacySequenceEditor({ landing, sequence: initial, updatedAt: initialUpdatedAt, initialKey, v2Enabled }: Props) {
  const [sequence, setSequence] = useState(initial);
  const [updatedAt, setUpdatedAt] = useState(initialUpdatedAt);
  const [selectedKey, setSelectedKey] = useState(initialKey);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const selected = useMemo(
    () => sequence.emails.find((email) => email.key === selectedKey) ?? sequence.emails[0],
    [sequence.emails, selectedKey],
  );

  function updateSelected(patch: Partial<CampaignEmailDraft>) {
    setDirty(true);
    setSequence((prev) => ({
      ...prev,
      emails: prev.emails.map((email) => (email.key === selected.key ? { ...email, ...patch } : email)),
    }));
    setSaved(false);
  }

  async function handleSave() {
    const invalid = sequence.emails.find(e => e.design && !designSchema.safeParse(e.design).success);
    if (invalid) {
      setSelectedKey(invalid.key);
      setError('Complete the highlighted design fields in ' + invalid.key + ' before saving.');
      return;
    }
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const res = await fetch(`/api/admin/campaign-landings/${landing.landingSlug}/emails`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sequence, expectedUpdatedAt: updatedAt }),
      });
      const json = await res.json();
      if (!json.success) {
        setError(json.error ?? 'Save failed');
        return;
      }
      setUpdatedAt(json.updatedAt);
      setDirty(false);
      setSaved(true);
    } catch {
      setError('Could not confirm save. Check your connection and retry.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Head>
        <title>{`Emails — ${landing.title} · Admin`}</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10 text-gray-900">
        <div className="mb-6 text-sm text-gray-500">
          <Link href="/admin/campaign-landings" className="hover:text-gray-700">Campaign landings</Link>
          {' / '}
          <Link href={`/admin/campaign-landings/${landing.landingSlug}`} className="hover:text-gray-700 font-mono">{landing.landingSlug}</Link>
          {' / '}
          <span className="text-gray-700">Emails</span>
        </div>
        <div className="mb-6 flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">Campaign email drafts</h1>
            <p className="mt-1 text-sm text-gray-600">Original campaign drafts (V1). Campaign delivery is disabled. Inbox tests are separate.</p>
          </div>
          <button type="button" onClick={handleSave} disabled={saving} className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-700 disabled:opacity-40">
            {saving ? 'Saving…' : 'Save drafts'}
          </button>
        </div>
        {v2Enabled && (
          <div className="my-4 flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-700">
            {dirty || saving ? <span>Save changes before opening email designer V2.</span> :
              <a className="rounded-lg bg-gray-900 px-4 py-3 font-medium text-white" href={campaignSequenceHref(landing.landingSlug,selected.key)}>{'Open ' + selected.key + ' in email designer V2'}</a>}
            <span>Starts from saved content. V2 has separate drafts and previews.</span>
          </div>
        )}
        <EmailProofPanel slug={landing.landingSlug} messageKey={selected.key}
          enabled={!!selected.design?.modules.length} version={updatedAt} dirty={dirty || saving} />
        {error && <div className="mb-5 rounded-md bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">{error}</div>}
        {saved && <div className="mb-5 rounded-md bg-blue-50 border border-blue-200 px-4 py-3 text-sm text-blue-700">Email drafts saved. Campaign delivery remains disabled.</div>}

        <div className="grid gap-6 md:grid-cols-[200px_minmax(0,1fr)]">
          <ul className="bg-white rounded-lg shadow-sm border border-gray-200 divide-y divide-gray-100 overflow-hidden">
            {sequence.emails.map((email) => (
              <li key={email.key}>
                <button
                  type="button"
                  onClick={() => setSelectedKey(email.key)}
                  className={`w-full text-left px-4 py-3 text-sm ${selected.key === email.key ? 'bg-blue-50 text-blue-800' : 'text-gray-900 hover:bg-gray-50'}`}
                >
                  <div className="font-medium">{email.key}</div>
                  <div className="text-xs text-gray-500 truncate">{email.subject}</div>
                </button>
              </li>
            ))}
          </ul>

          <fieldset disabled={saving} className="space-y-4 min-w-0">
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-5 space-y-3">
              <div className="text-xs uppercase tracking-wide text-gray-400">{selected.category} · {selected.timing}</div>
              {selected.key === 'T0' && (
                <p className="rounded-md bg-blue-50 p-3 text-sm text-blue-900">
                  T0 is a planning draft. Edits here do not change the separate assessment results notification.
                </p>
              )}
              <label className="block text-sm">Subject
                <input className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900" value={selected.subject} onChange={(e) => updateSelected({ subject: e.target.value })} />
              </label>
              <label className="block text-sm">Preview text
                <input className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900" value={selected.preheader} onChange={(e) => updateSelected({ preheader: e.target.value })} />
              </label>
              <label className="block text-sm">Eligibility
                <textarea className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900" rows={2} value={selected.eligibility} onChange={(e) => updateSelected({ eligibility: e.target.value })} />
              </label>
              <label className="block text-sm">Body paragraphs, one per line
                <textarea className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900" rows={8} value={selected.body.join('\n')} onChange={(e) => updateSelected({ body: e.target.value.split('\n').filter((line) => line.trim().length > 0) })} />
              </label>
              <label className="block text-sm">CTA label
                <input className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900" value={selected.ctaLabel} onChange={(e) => updateSelected({ ctaLabel: e.target.value })} />
              </label>
              <label className="block text-sm">CTA destination
                <input className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900" value={selected.ctaDestination} onChange={(e) => updateSelected({ ctaDestination: e.target.value })} />
              </label>
            </div>

            {selected.design ? (
              <EmailDesigner landingSlug={landing.landingSlug} key={selected.key} email={selected} design={selected.design}
                onChange={design => updateSelected({ design })} />
            ) : <>
            {selected.key !== 'T0' && selected.category !== 'transactional' && (
              <button type="button" onClick={() => updateSelected({ design: newDesign() })}
                className="rounded-md bg-brand-400 px-4 py-2 text-brand-50">Create image design</button>
            )}
            <div className="bg-neutral-50 rounded-lg border border-gray-200 p-5">
              <div className="text-xs font-semibold uppercase tracking-wide text-gray-500 mb-3">Visual preview · no send</div>
              <div className="bg-white rounded-md border border-gray-200 p-5">
                <div className="text-xs text-gray-400">Preview text: {selected.preheader}</div>
                <h2 className="mt-2 text-xl font-semibold text-gray-900">{selected.subject}</h2>
                <div className="mt-4 space-y-3 text-sm text-gray-700">
                  {selected.body.map((paragraph, index) => (
                    <p key={`${selected.key}-${index}`}>{paragraph}</p>
                  ))}
                </div>
                <div className="mt-5 inline-flex rounded-md bg-gray-900 px-4 py-2 text-sm text-white">{selected.ctaLabel}</div>
                <p className="mt-2 text-xs text-gray-500">Destination held: {selected.ctaDestination}</p>
                <button type="button" disabled className="mt-4 px-3 py-1.5 rounded-md bg-gray-200 text-xs text-gray-500 cursor-not-allowed">
                  Send disabled
                </button>
              </div>
            </div>
            </>}
          </fieldset>
        </div>
      </div>
    </>
  );
}

export const getServerSideProps: GetServerSideProps<Props> = async (context) => {
  context.res.setHeader('Cache-Control','private, no-store');
  const auth = await requireCampaignEditorFromSSR(context);
  if (isAuthRedirect(auth)) return auth;
  const landingSlug = String(context.params?.landingSlug ?? '');
  const landing = await getCampaignLandingDraft(landingSlug);
  if (!landing) return { notFound: true };
  const emails = await getCampaignEmailsDraft(landingSlug);
  if (!emails) return { notFound: true };
  const v2Enabled=designerEnabled();
  const legacy=context.query.editor==='legacy'||!v2Enabled;
  const initialKey=selectSequenceKey(emails.data.emails,context.query.email,legacy);
  if(!initialKey)return {notFound:true};
  const scope='sequence:'+landingSlug+':'+initialKey;
  const initial=legacy?null:await readInitialDesigner(scope);
  // Never silently open a different draft or the original if a V2 read fails.
  if(!legacy&&!initial)return {notFound:true};
  return { props: { landing: landing.data, sequence: emails.data, updatedAt: emails.updatedAt,
    initialKey,v2Enabled,v2:initial?{scope,initial}:null } };
};
