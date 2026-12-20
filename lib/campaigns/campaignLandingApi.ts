/**
 * Campaign landing CMS adapter.
 *
 * Reads and writes unpublished `site_content` drafts only. Publishing is a
 * separate release gate and is not performed by this adapter.
 */

import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { pageCompositionSchema } from '@/lib/modules/schema';
import { inspectComposition, type InspectedComposition } from '@/lib/modules/compositionValidation';
import { validateComposition } from '@/lib/programs/programsMarketingApi';
import type { PageComposition } from '@/lib/modules/types';
import {
  campaignEmailSequenceSchema,
  campaignLandingRecordSchema,
  compositionKey,
  createEmptyEmailSequence,
  emailsKey,
  isCampaignSlug,
  landingKey,
  sanitizeCampaignSlug,
  type CampaignEmailSequence,
  type CampaignLandingRecord,
} from './campaignLandingTypes';

export interface SiteContentDraftRow<T> {
  key: string;
  status: 'draft' | 'published';
  updatedAt: string | null;
  data: T;
}

export interface CampaignDraftBundle {
  landing: SiteContentDraftRow<CampaignLandingRecord>;
  composition: SiteContentDraftRow<InspectedComposition> | null;
  emails: SiteContentDraftRow<CampaignEmailSequence> | null;
}

function asStatus(value: unknown): 'draft' | 'published' {
  return value === 'published' ? 'published' : 'draft';
}

async function readRow(key: string, status: 'draft' | 'published' = 'draft') {
  const { data, error } = await supabaseAdmin
    .from('site_content')
    .select('key, status, data, updated_at')
    .eq('key', key)
    .eq('status', status)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return data;
}

async function writeAudit(params: {
  actorId: string | null;
  action: string;
  key: string;
  metadata?: Record<string, unknown>;
}) {
  try {
    await supabaseAdmin.from('content_audit_log').insert({
      actor_id: params.actorId,
      action: params.action,
      entity_type: 'site_content',
      entity_id: null,
      metadata: {
        key: params.key,
        ...(params.metadata ?? {}),
      },
    });
  } catch (auditErr) {
    console.warn('[campaignLandingApi] Audit log error (non-blocking):', auditErr);
  }
}

function parseLanding(raw: unknown, landingSlug: string): CampaignLandingRecord | null {
  const parsed = campaignLandingRecordSchema.safeParse({
    ...(typeof raw === 'object' && raw ? raw : {}),
    landingSlug:
      typeof raw === 'object' && raw && 'landingSlug' in raw
        ? (raw as { landingSlug?: unknown }).landingSlug
        : landingSlug,
  });
  return parsed.success ? parsed.data : null;
}

export async function listCampaignLandings(): Promise<CampaignLandingRecord[]> {
  const { data, error } = await supabaseAdmin
    .from('site_content')
    .select('key, status, data')
    .like('key', 'campaign:landing:%')
    .eq('status', 'draft')
    .order('key');

  if (error) throw new Error(error.message);

  const records: CampaignLandingRecord[] = [];
  for (const row of data ?? []) {
    const slug = String(row.key).replace(/^campaign:landing:/, '');
    const parsed = parseLanding(row.data, slug);
    if (parsed) records.push(parsed);
  }
  return records.sort((a, b) => a.landingSlug.localeCompare(b.landingSlug));
}

export async function getCampaignLandingDraft(
  landingSlug: string,
): Promise<SiteContentDraftRow<CampaignLandingRecord> | null> {
  const slug = sanitizeCampaignSlug(landingSlug);
  if (!isCampaignSlug(slug)) return null;

  const row = await readRow(landingKey(slug), 'draft');
  if (!row?.data) return null;
  const parsed = parseLanding(row.data, slug);
  if (!parsed) return null;

  return {
    key: row.key,
    status: asStatus(row.status),
    updatedAt: row.updated_at ?? null,
    data: parsed,
  };
}

export async function getCampaignCompositionForEditing(
  landingSlug: string,
): Promise<SiteContentDraftRow<InspectedComposition> | null> {
  const slug = sanitizeCampaignSlug(landingSlug);
  if (!isCampaignSlug(slug)) return null;

  const row = await readRow(compositionKey(slug), 'draft');
  if (!row?.data) return null;
  const inspected = inspectComposition(row.data);
  if (!inspected) return null;

  return {
    key: row.key,
    status: asStatus(row.status),
    updatedAt: row.updated_at ?? null,
    data: inspected,
  };
}

export async function getCampaignCompositionForPreview(
  landingSlug: string,
): Promise<PageComposition | null> {
  const slug = sanitizeCampaignSlug(landingSlug);
  if (!isCampaignSlug(slug)) return null;
  const row = await readRow(compositionKey(slug), 'draft');
  if (!row?.data) return null;
  return validateComposition(row.data);
}

export async function getCampaignEmailsDraft(
  landingSlug: string,
): Promise<SiteContentDraftRow<CampaignEmailSequence> | null> {
  const slug = sanitizeCampaignSlug(landingSlug);
  if (!isCampaignSlug(slug)) return null;
  const row = await readRow(emailsKey(slug), 'draft');
  if (!row?.data) return null;
  const parsed = campaignEmailSequenceSchema.safeParse(row.data);
  if (!parsed.success) return null;

  return {
    key: row.key,
    status: asStatus(row.status),
    updatedAt: row.updated_at ?? null,
    data: {
      ...parsed.data,
      activation: 'disabled',
      deliveryStatus: 'not-configured',
      senderVerified: false,
    },
  };
}

export async function getCampaignDraftBundle(
  landingSlug: string,
): Promise<CampaignDraftBundle | null> {
  const landing = await getCampaignLandingDraft(landingSlug);
  if (!landing) return null;
  const [composition, emails] = await Promise.all([
    getCampaignCompositionForEditing(landingSlug),
    getCampaignEmailsDraft(landingSlug),
  ]);
  return { landing, composition, emails };
}

function concurrencyConflict(
  currentUpdatedAt: string | null | undefined,
  expectedUpdatedAt: string | null | undefined,
): boolean {
  if (!expectedUpdatedAt) return false;
  if (!currentUpdatedAt) return false;
  return currentUpdatedAt !== expectedUpdatedAt;
}

async function upsertDraft(params: {
  key: string;
  data: unknown;
  expectedUpdatedAt?: string | null;
}): Promise<{ success: true; updatedAt: string } | { success: false; error: string; conflict?: boolean }> {
  const existing = await readRow(params.key, 'draft');
  if (concurrencyConflict(existing?.updated_at, params.expectedUpdatedAt)) {
    return {
      success: false,
      conflict: true,
      error: 'This draft changed since it was loaded. Reload and try again.',
    };
  }

  const updatedAt = new Date().toISOString();
  const { error } = await supabaseAdmin.from('site_content').upsert(
    {
      key: params.key,
      status: 'draft',
      data: params.data,
      updated_at: updatedAt,
    },
    { onConflict: 'key,status' },
  );

  if (error) return { success: false, error: error.message };
  return { success: true, updatedAt };
}

export async function saveCampaignLandingDraft(params: {
  record: CampaignLandingRecord;
  actorId: string | null;
  expectedUpdatedAt?: string | null;
}): Promise<{ success: true; updatedAt: string } | { success: false; error: string; conflict?: boolean }> {
  const parsed = campaignLandingRecordSchema.safeParse({
    ...params.record,
    status: 'draft',
    compositionKey: compositionKey(params.record.landingSlug),
    emailsKey: emailsKey(params.record.landingSlug),
  });
  if (!parsed.success) return { success: false, error: parsed.error.message };

  const result = await upsertDraft({
    key: landingKey(parsed.data.landingSlug),
    data: parsed.data,
    expectedUpdatedAt: params.expectedUpdatedAt,
  });
  if (!result.success) return result;

  await writeAudit({
    actorId: params.actorId,
    action: 'campaign.landing.save_draft',
    key: landingKey(parsed.data.landingSlug),
    metadata: {
      landingSlug: parsed.data.landingSlug,
      assessmentSlug: parsed.data.assessmentSlug,
    },
  });
  return result;
}

export async function saveCampaignCompositionDraft(params: {
  landingSlug: string;
  composition: unknown;
  actorId: string | null;
  expectedUpdatedAt?: string | null;
}): Promise<{ success: true; updatedAt: string } | { success: false; error: string; conflict?: boolean }> {
  const slug = sanitizeCampaignSlug(params.landingSlug);
  if (!isCampaignSlug(slug)) return { success: false, error: 'Invalid landing slug' };

  const withKey = {
    ...(typeof params.composition === 'object' && params.composition ? params.composition : {}),
    key: compositionKey(slug),
  };
  const validated = pageCompositionSchema.safeParse(withKey);
  if (!validated.success) {
    return { success: false, error: `Validation failed: ${validated.error.message}` };
  }

  const result = await upsertDraft({
    key: compositionKey(slug),
    data: validated.data,
    expectedUpdatedAt: params.expectedUpdatedAt,
  });
  if (!result.success) return result;

  await writeAudit({
    actorId: params.actorId,
    action: 'campaign.composition.save_draft',
    key: compositionKey(slug),
    metadata: { landingSlug: slug, moduleCount: validated.data.modules.length },
  });
  return result;
}

export async function saveCampaignEmailsDraft(params: {
  sequence: CampaignEmailSequence;
  actorId: string | null;
  expectedUpdatedAt?: string | null;
}): Promise<{ success: true; updatedAt: string } | { success: false; error: string; conflict?: boolean }> {
  const parsed = campaignEmailSequenceSchema.safeParse({
    ...params.sequence,
    activation: 'disabled',
    deliveryStatus: 'not-configured',
    senderVerified: false,
  });
  if (!parsed.success) return { success: false, error: parsed.error.message };

  const result = await upsertDraft({
    key: emailsKey(parsed.data.landingSlug),
    data: parsed.data,
    expectedUpdatedAt: params.expectedUpdatedAt,
  });
  if (!result.success) return result;

  await writeAudit({
    actorId: params.actorId,
    action: 'campaign.emails.save_draft',
    key: emailsKey(parsed.data.landingSlug),
    metadata: {
      landingSlug: parsed.data.landingSlug,
      activation: 'disabled',
      emailCount: parsed.data.emails.length,
    },
  });
  return result;
}

export async function createCampaignDraft(params: {
  landingSlug: string;
  assessmentSlug: string;
  title: string;
  actorId: string | null;
}): Promise<{ success: true } | { success: false; error: string }> {
  const landingSlug = sanitizeCampaignSlug(params.landingSlug);
  const assessmentSlug = sanitizeCampaignSlug(params.assessmentSlug);
  if (!isCampaignSlug(landingSlug) || !isCampaignSlug(assessmentSlug)) {
    return { success: false, error: 'landingSlug and assessmentSlug must be lowercase hyphenated slugs' };
  }

  const existing = await getCampaignLandingDraft(landingSlug);
  if (existing) return { success: false, error: 'A draft campaign with this landing slug already exists' };

  const landing: CampaignLandingRecord = {
    landingSlug,
    assessmentSlug,
    title: params.title.trim() || landingSlug,
    status: 'draft',
    version: 1,
    compositionKey: compositionKey(landingSlug),
    emailsKey: emailsKey(landingSlug),
    destinationMode: 'first-question',
    releaseGate: 'assessment-internal-review-only',
    notes: 'Draft campaign created in the native CMS editor. Publishing is held.',
  };

  const landingSave = await saveCampaignLandingDraft({ record: landing, actorId: params.actorId });
  if (!landingSave.success) return landingSave;

  const compositionSave = await saveCampaignCompositionDraft({
    landingSlug,
    composition: { key: compositionKey(landingSlug), version: 1, modules: [] },
    actorId: params.actorId,
  });
  if (!compositionSave.success) return compositionSave;

  const emailsSave = await saveCampaignEmailsDraft({
    sequence: createEmptyEmailSequence(landingSlug, assessmentSlug),
    actorId: params.actorId,
  });
  if (!emailsSave.success) return emailsSave;

  await writeAudit({
    actorId: params.actorId,
    action: 'campaign.create_draft',
    key: landingKey(landingSlug),
    metadata: { landingSlug, assessmentSlug },
  });
  return { success: true };
}

export async function cloneCampaignDraft(params: {
  sourceLandingSlug: string;
  landingSlug: string;
  title?: string;
  actorId: string | null;
}): Promise<{ success: true } | { success: false; error: string }> {
  const source = await getCampaignDraftBundle(params.sourceLandingSlug);
  if (!source) return { success: false, error: 'Source campaign draft not found' };

  const landingSlug = sanitizeCampaignSlug(params.landingSlug);
  if (!isCampaignSlug(landingSlug)) {
    return { success: false, error: 'landingSlug must be a lowercase hyphenated slug' };
  }
  if (await getCampaignLandingDraft(landingSlug)) {
    return { success: false, error: 'A draft campaign with this landing slug already exists' };
  }

  const landing: CampaignLandingRecord = {
    ...source.landing.data,
    landingSlug,
    title: params.title?.trim() || `${source.landing.data.title} copy`,
    status: 'draft',
    compositionKey: compositionKey(landingSlug),
    emailsKey: emailsKey(landingSlug),
    notes: `Cloned from ${source.landing.data.landingSlug}. Publishing is held.`,
  };

  const landingSave = await saveCampaignLandingDraft({ record: landing, actorId: params.actorId });
  if (!landingSave.success) return landingSave;

  const sourceComposition = source.composition?.data ?? {
    key: compositionKey(params.sourceLandingSlug),
    version: 1,
    modules: [],
  };
  const compositionSave = await saveCampaignCompositionDraft({
    landingSlug,
    composition: {
      key: compositionKey(landingSlug),
      version: sourceComposition.version ?? 1,
      modules: sourceComposition.modules,
    },
    actorId: params.actorId,
  });
  if (!compositionSave.success) return compositionSave;

  const sourceEmails =
    source.emails?.data ??
    createEmptyEmailSequence(landingSlug, source.landing.data.assessmentSlug);
  const emailsSave = await saveCampaignEmailsDraft({
    sequence: {
      ...sourceEmails,
      landingSlug,
      assessmentSlug: source.landing.data.assessmentSlug,
    },
    actorId: params.actorId,
  });
  if (!emailsSave.success) return emailsSave;

  await writeAudit({
    actorId: params.actorId,
    action: 'campaign.clone_draft',
    key: landingKey(landingSlug),
    metadata: {
      sourceLandingSlug: params.sourceLandingSlug,
      landingSlug,
    },
  });
  return { success: true };
}
