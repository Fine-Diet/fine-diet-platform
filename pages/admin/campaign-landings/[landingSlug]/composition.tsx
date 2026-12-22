import type { GetServerSideProps } from 'next';
import Head from 'next/head';
import Link from 'next/link';
import { useMemo, useState } from 'react';

import { ModuleContentPanel } from '@/components/admin/ModuleContentPanel';
import { ModuleChromePanel } from '@/components/admin/ModuleChromePanel';
import { isAuthRedirect, requireCampaignEditorFromSSR } from '@/lib/campaigns/campaignAdminAuth';
import { getCampaignCompositionForEditing, getCampaignLandingDraft } from '@/lib/campaigns/campaignLandingApi';
import type { CampaignLandingRecord } from '@/lib/campaigns/campaignLandingTypes';
import { compositionKey } from '@/lib/campaigns/campaignLandingTypes';
import type { ModuleChrome } from '@/lib/modules/sectionChrome';
import { inspectModules, type LooseModule, type ModuleValidity } from '@/lib/modules/compositionValidation';
import { MODULE_REGISTRY } from '@/lib/modules/registry';
import {
  CAMPAIGN_PUBLIC_MODULE_ALLOWLIST,
  findDisallowedCampaignModules,
  isCampaignPublicModuleType,
  uniqueCampaignModuleTypes,
} from '@/lib/campaigns/campaignModuleAllowlist';

interface EditorComposition {
  key: string;
  version?: number;
  modules: LooseModule[];
}

interface Props {
  landing: CampaignLandingRecord;
  composition: EditorComposition;
  updatedAt: string | null;
}

const ALL_MODULE_TYPES = CAMPAIGN_PUBLIC_MODULE_ALLOWLIST.filter((type) => type in MODULE_REGISTRY);

function moduleLabel(type: string) {
  const parts = type.split('.');
  const version = parts.pop();
  return `${parts.join(' — ').replace(/-/g, ' ')} (${version})`;
}

export default function CampaignCompositionEditor({ landing, composition: initial, updatedAt: initialUpdatedAt }: Props) {
  const [modules, setModules] = useState<LooseModule[]>(initial.modules);
  const [updatedAt, setUpdatedAt] = useState(initialUpdatedAt);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [addType, setAddType] = useState<string>(ALL_MODULE_TYPES[0] ?? '');
  const validity = useMemo<ModuleValidity[]>(() => inspectModules(modules), [modules]);
  const invalidCount = validity.filter((v) => !v.valid).length;
  const disallowedModules = useMemo(() => findDisallowedCampaignModules(modules), [modules]);

  function markDirty() {
    setSaved(false);
  }

  function move(index: number, direction: 'up' | 'down') {
    const next = [...modules];
    const swap = direction === 'up' ? index - 1 : index + 1;
    if (swap < 0 || swap >= next.length) return;
    [next[index], next[swap]] = [next[swap], next[index]];
    setModules(next);
    markDirty();
    if (editingIndex === index) setEditingIndex(swap);
    else if (editingIndex === swap) setEditingIndex(index);
  }

  function remove(index: number) {
    if (!window.confirm('Remove this module?')) return;
    setModules((prev) => prev.filter((_, i) => i !== index));
    if (editingIndex === index) setEditingIndex(null);
    markDirty();
  }

  function cloneModule(index: number) {
    const source = modules[index];
    const copy: LooseModule = {
      ...source,
      id: `${source.type}-${Date.now()}`,
      content: JSON.parse(JSON.stringify(source.content)),
    };
    const next = [...modules];
    next.splice(index + 1, 0, copy);
    setModules(next);
    setEditingIndex(index + 1);
    markDirty();
  }

  function addModule() {
    if (!addType) return;
    const stub: LooseModule = { id: `${addType}-${Date.now()}`, type: addType, content: {} };
    setModules((prev) => [...prev, stub]);
    setEditingIndex(modules.length);
    markDirty();
  }

  async function handleSaveDraft() {
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const res = await fetch(`/api/admin/campaign-landings/${landing.landingSlug}/composition`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          composition: { key: initial.key, version: initial.version, modules },
          expectedUpdatedAt: updatedAt,
        }),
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

  return (
    <>
      <Head>
        <title>{`Modules — ${landing.title} · Admin`}</title>
        <meta name="robots" content="noindex,nofollow" />
      </Head>
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10 text-gray-900">
        <div className="mb-6 text-sm text-gray-500">
          <Link href="/admin/campaign-landings" className="hover:text-gray-700">Campaign landings</Link>
          {' / '}
          <Link href={`/admin/campaign-landings/${landing.landingSlug}`} className="hover:text-gray-700 font-mono">{landing.landingSlug}</Link>
          {' / '}
          <span className="text-gray-700">Modules</span>
        </div>
        <div className="mb-6 flex items-center justify-between flex-wrap gap-3">
          <h1 className="text-2xl font-bold text-gray-900">Campaign modules</h1>
          <div className="flex items-center gap-3">
            <a href={`/admin/campaign-landings/${landing.landingSlug}/preview`} target="_blank" rel="noreferrer" className="text-sm text-gray-500 hover:text-gray-700">Preview ↗</a>
            <button type="button" onClick={handleSaveDraft} disabled={saving} className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-700 disabled:opacity-40">
              {saving ? 'Saving…' : 'Save draft'}
            </button>
          </div>
        </div>
        {error && <div className="mb-5 rounded-md bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">{error}</div>}
        {invalidCount > 0 && (
          <div className="mb-5 rounded-md bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
            {invalidCount} module{invalidCount === 1 ? '' : 's'} need attention. Invalid modules stay editable here and are dropped from preview render.
          </div>
        )}
        {disallowedModules.length > 0 && (
          <div className="mb-5 rounded-md bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
            {disallowedModules.length} module{disallowedModules.length === 1 ? '' : 's'} cannot publish or render on a campaign landing: {uniqueCampaignModuleTypes(disallowedModules).join(', ')}. Preview omits them.
          </div>
        )}
        {saved && <div className="mb-5 rounded-md bg-blue-50 border border-blue-200 px-4 py-3 text-sm text-blue-700">Draft saved. Publishing remains held.</div>}

        <div className="bg-white rounded-lg shadow-sm border border-gray-200 mb-4 overflow-hidden">
          {modules.length === 0 ? (
            <div className="px-6 py-10 text-center text-sm text-gray-400">No modules yet. Add one below.</div>
          ) : (
            <ul className="divide-y divide-gray-100">
              {modules.map((mod, i) => {
                const moduleValidity = validity[i];
                const isInvalid = moduleValidity ? !moduleValidity.valid : false;
                return (
                  <li key={mod.id} className={isInvalid ? 'bg-amber-50/60' : undefined}>
                    <div className="flex items-center gap-3 px-5 py-3">
                      <div className="flex flex-col gap-0.5 flex-shrink-0">
                        <button type="button" onClick={() => move(i, 'up')} disabled={i === 0} className="text-gray-400 hover:text-gray-600 disabled:opacity-20 text-xs leading-none" aria-label="Move up">▲</button>
                        <button type="button" onClick={() => move(i, 'down')} disabled={i === modules.length - 1} className="text-gray-400 hover:text-gray-600 disabled:opacity-20 text-xs leading-none" aria-label="Move down">▼</button>
                      </div>
                      <span className="w-6 text-center text-xs font-mono text-gray-400">{i + 1}</span>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium text-gray-900 truncate">
                          {moduleLabel(mod.type)}
                          {!isCampaignPublicModuleType(mod.type) ? ' · held from campaign publish' : ''}
                        </div>
                        <div className="font-mono text-xs text-gray-400 truncate">{mod.id}</div>
                      </div>
                      <button type="button" onClick={() => setEditingIndex(editingIndex === i ? null : i)} className="text-xs font-medium text-blue-600 hover:text-blue-800">{editingIndex === i ? 'Close' : 'Edit fields'}</button>
                      <button type="button" onClick={() => cloneModule(i)} className="text-xs font-medium text-gray-600 hover:text-gray-800">Clone</button>
                      <button type="button" onClick={() => remove(i)} className="text-xs text-red-400 hover:text-red-600 font-medium">Remove</button>
                    </div>
                    {editingIndex === i && (
                      <div className="px-5 pb-4 space-y-3">
                        <ModuleContentPanel
                          moduleType={mod.type}
                          moduleId={mod.id}
                          initialContent={mod.content}
                          validationIssues={moduleValidity?.issues ?? []}
                          onSave={(updatedContent) => {
                            setModules((prev) => prev.map((item, idx) => (idx === i ? { ...item, content: updatedContent } : item)));
                            markDirty();
                          }}
                          onClose={() => setEditingIndex(null)}
                        />
                        <ModuleChromePanel
                          chrome={mod.chrome}
                          onChange={(chrome: ModuleChrome | undefined) => {
                            setModules((prev) => prev.map((item, idx) => {
                              if (idx !== i) return item;
                              const next = { ...item };
                              if (chrome) next.chrome = chrome;
                              else delete next.chrome;
                              return next;
                            }));
                            markDirty();
                          }}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-5">
          <h2 className="text-sm font-semibold text-gray-700 mb-3">Add module</h2>
          <div className="flex items-center gap-3">
            <select value={addType} onChange={(e) => setAddType(e.target.value)} className="flex-1 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900">
              {ALL_MODULE_TYPES.map((t) => (
                <option key={t} value={t}>{moduleLabel(t)}</option>
              ))}
            </select>
            <button type="button" onClick={addModule} className="px-4 py-2 bg-gray-800 text-white text-sm font-medium rounded-md hover:bg-gray-700">Add</button>
          </div>
        </div>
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
  const composition = await getCampaignCompositionForEditing(landingSlug);
  return {
    props: {
      landing: landing.data,
      composition: composition
        ? { key: composition.data.key, version: composition.data.version, modules: composition.data.modules }
        : { key: compositionKey(landingSlug), version: 1, modules: [] },
      updatedAt: composition?.updatedAt ?? null,
    },
  };
};
