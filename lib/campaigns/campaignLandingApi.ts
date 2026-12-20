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

/**
 * Audit policy: a campaign draft mutation is successful only when the matching
 * content_audit_log row is written. Insert failures are returned to the caller
 * so the adapter can restore or delete the affected draft rows.
 */
async function writeAudit(params: {
  actorId: string | null;
  action: string;
  key: string;
  metadata?: Record<string, unknown>;
}): Promise<{ success: true } | { success: false; error: string }> {
  try {
    const { error } = await supabaseAdmin.from('content_audit_log').insert({
      actor_id: params.actorId,
      action: params.action,
      entity_type: 'site_content',
      entity_id: null,
      metadata: {
        key: params.key,
        ...(params.metadata ?? {}),
      },
    });
    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (auditErr) {
    const message = auditErr instanceof Error ? auditErr.message : 'Audit log write failed';
    return { success: false, error: message };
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

const CONFLICT_ERROR = 'This draft changed since it was loaded. Reload and try again.';
const AUDIT_ERROR = 'Draft write was rolled back because the audit log could not be recorded.';

type DraftWriteResult =
  | { success: true; updatedAt: string }
  | { success: false; error: string; conflict?: boolean };

function campaignDraftKeys(landingSlug: string): string[] {
  return [landingKey(landingSlug), compositionKey(landingSlug), emailsKey(landingSlug)];
}

async function insertDraft(params: {
  key: string;
  data: unknown;
}): Promise<DraftWriteResult> {
  const updatedAt = new Date().toISOString();
  const { error } = await supabaseAdmin.from('site_content').insert({
    key: params.key,
    status: 'draft',
    data: params.data,
    updated_at: updatedAt,
  });

  if (error) {
    const duplicate = /duplicate|unique|23505/i.test(error.message);
    return {
      success: false,
      conflict: duplicate,
      error: duplicate ? 'A draft campaign with this landing slug already exists' : error.message,
    };
  }
  return { success: true, updatedAt };
}

async function updateDraftAtomic(params: {
  key: string;
  data: unknown;
  expectedUpdatedAt?: string | null;
}): Promise<DraftWriteResult> {
  if (!params.expectedUpdatedAt) {
    return { success: false, conflict: true, error: CONFLICT_ERROR };
  }

  const updatedAt = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from('site_content')
    .update({
      data: params.data,
      updated_at: updatedAt,
    })
    .eq('key', params.key)
    .eq('status', 'draft')
    .eq('updated_at', params.expectedUpdatedAt)
    .select('key, updated_at');

  if (error) return { success: false, error: error.message };
  if (!data?.length) {
    return { success: false, conflict: true, error: CONFLICT_ERROR };
  }
  return { success: true, updatedAt: data[0].updated_at ?? updatedAt };
}

async function restoreDraft(params: {
  key: string;
  data: unknown;
  updatedAt: string | null;
}): Promise<void> {
  await supabaseAdmin
    .from('site_content')
    .update({
      data: params.data,
      updated_at: params.updatedAt,
    })
    .eq('key', params.key)
    .eq('status', 'draft');
}

async function deleteDraftKeys(keys: string[]): Promise<{ success: true } | { success: false; error: string }> {
  for (const key of keys) {
    const { error } = await supabaseAdmin.from('site_content').delete().eq('key', key).eq('status', 'draft');
    if (error) return { success: false, error: error.message };
  }
  return { success: true };
}

async function inspectCampaignDraftKeys(landingSlug: string): Promise<{
  present: string[];
  complete: boolean;
}> {
  const keys = campaignDraftKeys(landingSlug);
  const present: string[] = [];
  for (const key of keys) {
    const row = await readRow(key, 'draft');
    if (row) present.push(key);
  }
  return { present, complete: present.length === keys.length };
}

async function recoverIncompleteCampaignDraft(
  landingSlug: string,
): Promise<{ success: true; recovered: boolean } | { success: false; error: string }> {
  const inspection = await inspectCampaignDraftKeys(landingSlug);
  if (inspection.present.length === 0) return { success: true, recovered: false };
  if (inspection.complete) {
    return { success: false, error: 'A draft campaign with this landing slug already exists' };
  }

  const cleared = await deleteDraftKeys(inspection.present);
  if (!cleared.success) {
    return {
      success: false,
      error: `Incomplete campaign draft could not be recovered: ${cleared.error}`,
    };
  }
  return { success: true, recovered: true };
}

async function persistDraftWithAudit(params: {
  key: string;
  data: unknown;
  actorId: string | null;
  action: string;
  metadata?: Record<string, unknown>;
  expectedUpdatedAt?: string | null;
}): Promise<DraftWriteResult> {
  const existing = await readRow(params.key, 'draft');
  if (!existing) {
    if (params.expectedUpdatedAt) {
      return { success: false, conflict: true, error: CONFLICT_ERROR };
    }
    const inserted = await insertDraft({ key: params.key, data: params.data });
    if (!inserted.success) return inserted;
    const audit = await writeAudit({
      actorId: params.actorId,
      action: params.action,
      key: params.key,
      metadata: params.metadata,
    });
    if (!audit.success) {
      await deleteDraftKeys([params.key]);
      return { success: false, error: AUDIT_ERROR };
    }
    return inserted;
  }

  const previous = { data: existing.data, updatedAt: existing.updated_at ?? null };
  const updated = await updateDraftAtomic({
    key: params.key,
    data: params.data,
    expectedUpdatedAt: params.expectedUpdatedAt,
  });
  if (!updated.success) return updated;

  const audit = await writeAudit({
    actorId: params.actorId,
    action: params.action,
    key: params.key,
    metadata: params.metadata,
  });
  if (!audit.success) {
    await restoreDraft({ key: params.key, data: previous.data, updatedAt: previous.updatedAt });
    return { success: false, error: AUDIT_ERROR };
  }
  return updated;
}

async function writeNewCampaignBundle(params: {
  landingSlug: string;
  landing: CampaignLandingRecord;
  composition: unknown;
  emails: CampaignEmailSequence;
  actorId: string | null;
  createAction: 'campaign.create_draft' | 'campaign.clone_draft';
  createMetadata: Record<string, unknown>;
}): Promise<{ success: true } | { success: false; error: string }> {
  const recovery = await recoverIncompleteCampaignDraft(params.landingSlug);
  if (!recovery.success) return recovery;

  const landingSave = await persistDraftWithAudit({
    key: landingKey(params.landingSlug),
    data: params.landing,
    actorId: params.actorId,
    action: 'campaign.landing.save_draft',
    metadata: {
      landingSlug: params.landing.landingSlug,
      assessmentSlug: params.landing.assessmentSlug,
    },
  });
  if (!landingSave.success) return landingSave;

  const compositionSave = await persistDraftWithAudit({
    key: compositionKey(params.landingSlug),
    data: params.composition,
    actorId: params.actorId,
    action: 'campaign.composition.save_draft',
    metadata: {
      landingSlug: params.landingSlug,
      moduleCount: Array.isArray((params.composition as { modules?: unknown[] }).modules)
        ? (params.composition as { modules: unknown[] }).modules.length
        : 0,
    },
  });
  if (!compositionSave.success) {
    const rolledBack = await deleteDraftKeys(campaignDraftKeys(params.landingSlug));
    if (!rolledBack.success) {
      return {
        success: false,
        error: `${compositionSave.error} Partial campaign rows remain after rollback failure.`,
      };
    }
    return compositionSave;
  }

  const emailsSave = await persistDraftWithAudit({
    key: emailsKey(params.landingSlug),
    data: params.emails,
    actorId: params.actorId,
    action: 'campaign.emails.save_draft',
    metadata: {
      landingSlug: params.landingSlug,
      activation: 'disabled',
      emailCount: params.emails.emails.length,
    },
  });
  if (!emailsSave.success) {
    const rolledBack = await deleteDraftKeys(campaignDraftKeys(params.landingSlug));
    if (!rolledBack.success) {
      return {
        success: false,
        error: `${emailsSave.error} Partial campaign rows remain after rollback failure.`,
      };
    }
    return emailsSave;
  }

  const audit = await writeAudit({
    actorId: params.actorId,
    action: params.createAction,
    key: landingKey(params.landingSlug),
    metadata: params.createMetadata,
  });
  if (!audit.success) {
    const rolledBack = await deleteDraftKeys(campaignDraftKeys(params.landingSlug));
    if (!rolledBack.success) {
      return {
        success: false,
        error: `${AUDIT_ERROR} Partial campaign rows remain after rollback failure.`,
      };
    }
    return { success: false, error: AUDIT_ERROR };
  }

  return { success: true };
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

  return persistDraftWithAudit({
    key: landingKey(parsed.data.landingSlug),
    data: parsed.data,
    actorId: params.actorId,
    action: 'campaign.landing.save_draft',
    expectedUpdatedAt: params.expectedUpdatedAt,
    metadata: {
      landingSlug: parsed.data.landingSlug,
      assessmentSlug: parsed.data.assessmentSlug,
    },
  });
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

  return persistDraftWithAudit({
    key: compositionKey(slug),
    data: validated.data,
    actorId: params.actorId,
    action: 'campaign.composition.save_draft',
    expectedUpdatedAt: params.expectedUpdatedAt,
    metadata: { landingSlug: slug, moduleCount: validated.data.modules.length },
  });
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

  return persistDraftWithAudit({
    key: emailsKey(parsed.data.landingSlug),
    data: parsed.data,
    actorId: params.actorId,
    action: 'campaign.emails.save_draft',
    expectedUpdatedAt: params.expectedUpdatedAt,
    metadata: {
      landingSlug: parsed.data.landingSlug,
      activation: 'disabled',
      emailCount: parsed.data.emails.length,
    },
  });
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

  const parsedLanding = campaignLandingRecordSchema.safeParse(landing);
  if (!parsedLanding.success) return { success: false, error: parsedLanding.error.message };

  const composition = { key: compositionKey(landingSlug), version: 1, modules: [] };
  const validatedComposition = pageCompositionSchema.safeParse(composition);
  if (!validatedComposition.success) {
    return { success: false, error: `Validation failed: ${validatedComposition.error.message}` };
  }

  const emails = createEmptyEmailSequence(landingSlug, assessmentSlug);
  const parsedEmails = campaignEmailSequenceSchema.safeParse({
    ...emails,
    activation: 'disabled',
    deliveryStatus: 'not-configured',
    senderVerified: false,
  });
  if (!parsedEmails.success) return { success: false, error: parsedEmails.error.message };

  return writeNewCampaignBundle({
    landingSlug,
    landing: parsedLanding.data,
    composition: validatedComposition.data,
    emails: parsedEmails.data,
    actorId: params.actorId,
    createAction: 'campaign.create_draft',
    createMetadata: { landingSlug, assessmentSlug },
  });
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

  const landing: CampaignLandingRecord = {
    ...source.landing.data,
    landingSlug,
    title: params.title?.trim() || `${source.landing.data.title} copy`,
    status: 'draft',
    compositionKey: compositionKey(landingSlug),
    emailsKey: emailsKey(landingSlug),
    notes: `Cloned from ${source.landing.data.landingSlug}. Publishing is held.`,
  };
  const parsedLanding = campaignLandingRecordSchema.safeParse(landing);
  if (!parsedLanding.success) return { success: false, error: parsedLanding.error.message };

  const sourceComposition = source.composition?.data ?? {
    key: compositionKey(params.sourceLandingSlug),
    version: 1,
    modules: [],
  };
  const validatedComposition = pageCompositionSchema.safeParse({
    key: compositionKey(landingSlug),
    version: sourceComposition.version ?? 1,
    modules: sourceComposition.modules,
  });
  if (!validatedComposition.success) {
    return { success: false, error: `Validation failed: ${validatedComposition.error.message}` };
  }

  const sourceEmails =
    source.emails?.data ??
    createEmptyEmailSequence(landingSlug, source.landing.data.assessmentSlug);
  const parsedEmails = campaignEmailSequenceSchema.safeParse({
    ...sourceEmails,
    landingSlug,
    assessmentSlug: source.landing.data.assessmentSlug,
    activation: 'disabled',
    deliveryStatus: 'not-configured',
    senderVerified: false,
  });
  if (!parsedEmails.success) return { success: false, error: parsedEmails.error.message };

  return writeNewCampaignBundle({
    landingSlug,
    landing: parsedLanding.data,
    composition: validatedComposition.data,
    emails: parsedEmails.data,
    actorId: params.actorId,
    createAction: 'campaign.clone_draft',
    createMetadata: {
      sourceLandingSlug: params.sourceLandingSlug,
      landingSlug,
    },
  });
}
