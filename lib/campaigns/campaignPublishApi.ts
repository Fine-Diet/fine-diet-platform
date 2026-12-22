/**
 * Campaign publish/unpublish adapter.
 *
 * Runtime activation stays held behind CAMPAIGN_PUBLISH_ENABLED, which is
 * default-off. Currently deployed environments omit that flag, so the live
 * admin publish route still returns 403. When a later Strategy gate enables
 * the flag, publish and unpublish go through the NO-APPLY SQL RPCs so landing
 * + composition + audit commit in one transaction.
 *
 * This adapter never writes campaign emails, never sends mail, and never
 * activates assessments, checkout, or entitlements.
 */

import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { inspectComposition } from '@/lib/modules/compositionValidation';
import { validateComposition } from '@/lib/programs/programsMarketingApi';
import type { PageComposition } from '@/lib/modules/types';
import {
  campaignLandingRecordSchema,
  compositionKey,
  isCampaignSlug,
  landingKey,
  sanitizeCampaignSlug,
  type CampaignLandingRecord,
} from './campaignLandingTypes';
import { campaignAllowlistError, findDisallowedCampaignModules } from './campaignModuleAllowlist';

export const PUBLISH_RPC = 'publish_campaign_landing';
export const UNPUBLISH_RPC = 'unpublish_campaign_landing';

const CONFLICT_ERROR = 'This campaign changed since it was loaded. Reload and try again.';
const PAIR_ERROR = 'Published campaign snapshot is missing, mismatched, or invalid.';

export interface PublishedCampaignSnapshot {
  landingSlug: string;
  publicationId: string;
  landing: CampaignLandingRecord;
  composition: PageComposition;
  landingUpdatedAt: string | null;
  compositionUpdatedAt: string | null;
}

type PublishResult =
  | {
      success: true;
      publicationId: string;
      publishedLandingUpdatedAt: string | null;
      publishedCompositionUpdatedAt: string | null;
    }
  | { success: false; error: string; conflict?: boolean; invalid?: boolean; notFound?: boolean };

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

function publicationIdOf(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || !('publicationId' in raw)) return null;
  const value = (raw as { publicationId?: unknown }).publicationId;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function rpcError(error: { message?: string; code?: string } | null): PublishResult {
  const message = error?.message ?? 'Campaign publish transaction failed';
  if (error?.code === '40001' || /version conflict|does not match the validated snapshot/i.test(message)) {
    return { success: false, conflict: true, error: CONFLICT_ERROR };
  }
  if (error?.code === 'P0002' || /not found/i.test(message)) {
    return { success: false, notFound: true, error: message };
  }
  if (/structural validation|invalid landing slug|approval metadata/i.test(message)) {
    return { success: false, invalid: true, error: message };
  }
  return { success: false, error: message };
}

async function readDraftPair(landingSlug: string) {
  const { data, error } = await supabaseAdmin
    .from('site_content')
    .select('id, key, status, data, updated_at')
    .in('key', [landingKey(landingSlug), compositionKey(landingSlug)])
    .eq('status', 'draft');

  if (error) throw new Error(error.message);
  const rows = data ?? [];
  return {
    landing: rows.find((row) => row.key === landingKey(landingSlug)) ?? null,
    composition: rows.find((row) => row.key === compositionKey(landingSlug)) ?? null,
  };
}

/**
 * One consistent read of the published landing + composition pair.
 * Sequential independent reads are not used.
 */
export async function getPublishedCampaignSnapshot(
  landingSlug: string,
): Promise<PublishedCampaignSnapshot | null> {
  const slug = sanitizeCampaignSlug(landingSlug);
  if (!isCampaignSlug(slug)) return null;

  const { data, error } = await supabaseAdmin
    .from('site_content')
    .select('id, key, status, data, updated_at')
    .in('key', [landingKey(slug), compositionKey(slug)])
    .eq('status', 'published');

  if (error) throw new Error(error.message);
  const rows = data ?? [];
  const landingRow = rows.find((row) => row.key === landingKey(slug));
  const compositionRow = rows.find((row) => row.key === compositionKey(slug));
  if (!landingRow?.data || !compositionRow?.data) return null;

  const landingPublicationId = publicationIdOf(landingRow.data);
  const compositionPublicationId = publicationIdOf(compositionRow.data);
  if (!landingPublicationId || landingPublicationId !== compositionPublicationId) return null;

  const landing = parseLanding(landingRow.data, slug);
  if (!landing || landing.landingSlug !== slug || landing.status !== 'published') return null;

  const inspected = inspectComposition(compositionRow.data);
  if (!inspected || !inspected.allValid || inspected.key !== compositionKey(slug)) return null;
  if (findDisallowedCampaignModules(inspected.modules).length > 0) return null;

  const composition = validateComposition(compositionRow.data);
  if (!composition || composition.modules.length !== inspected.modules.length) return null;
  if (findDisallowedCampaignModules(composition.modules).length > 0) return null;

  return {
    landingSlug: slug,
    publicationId: landingPublicationId,
    landing,
    composition,
    landingUpdatedAt: landingRow.updated_at ?? null,
    compositionUpdatedAt: compositionRow.updated_at ?? null,
  };
}

export async function publishCampaignLanding(params: {
  landingSlug: string;
  actorId: string;
  confirmed: boolean;
  approvalNote?: string | null;
  expectedLandingUpdatedAt?: string | null;
  expectedCompositionUpdatedAt?: string | null;
}): Promise<PublishResult> {
  const slug = sanitizeCampaignSlug(params.landingSlug);
  if (!isCampaignSlug(slug)) return { success: false, invalid: true, error: 'Invalid landing slug' };
  if (!params.confirmed) {
    return { success: false, invalid: true, error: 'Explicit admin confirmation is required' };
  }
  if (!params.expectedLandingUpdatedAt || !params.expectedCompositionUpdatedAt) {
    return { success: false, conflict: true, error: CONFLICT_ERROR };
  }

  const drafts = await readDraftPair(slug);
  if (!drafts.landing?.data) return { success: false, notFound: true, error: 'Draft landing not found' };
  if (!drafts.composition?.data) {
    return { success: false, notFound: true, error: 'Draft composition not found' };
  }

  const landing = parseLanding(drafts.landing.data, slug);
  if (!landing || landing.landingSlug !== slug) {
    return { success: false, invalid: true, error: 'Draft landing failed validation' };
  }

  const inspected = inspectComposition(drafts.composition.data);
  if (!inspected) {
    return { success: false, invalid: true, error: 'Draft composition failed validation' };
  }
  const allowlistError = campaignAllowlistError(inspected.modules);
  if (allowlistError) {
    return { success: false, invalid: true, error: allowlistError };
  }
  if (!inspected.allValid) {
    return {
      success: false,
      invalid: true,
      error: `Cannot publish: ${inspected.invalidCount} module${
        inspected.invalidCount === 1 ? '' : 's'
      } have invalid content.`,
    };
  }

  const approvedAt = new Date().toISOString();
  const { data, error } = await supabaseAdmin.rpc(PUBLISH_RPC, {
    p_landing_slug: slug,
    p_expected_landing_updated_at: params.expectedLandingUpdatedAt,
    p_expected_composition_updated_at: params.expectedCompositionUpdatedAt,
    p_expected_landing: drafts.landing.data,
    p_expected_composition: drafts.composition.data,
    p_actor_id: params.actorId,
    p_approval_note: params.approvalNote ?? null,
    p_approved_at: approvedAt,
  });

  if (error) return rpcError(error);
  const publicationId =
    data && typeof data === 'object' && 'publicationId' in data
      ? String((data as { publicationId: unknown }).publicationId)
      : null;
  if (!publicationId) {
    return { success: false, error: 'Publish transaction did not return a publication id' };
  }

  return {
    success: true,
    publicationId,
    publishedLandingUpdatedAt:
      data && typeof data === 'object' && 'publishedLandingUpdatedAt' in data
        ? String((data as { publishedLandingUpdatedAt: unknown }).publishedLandingUpdatedAt)
        : null,
    publishedCompositionUpdatedAt:
      data && typeof data === 'object' && 'publishedCompositionUpdatedAt' in data
        ? String((data as { publishedCompositionUpdatedAt: unknown }).publishedCompositionUpdatedAt)
        : null,
  };
}

export async function unpublishCampaignLanding(params: {
  landingSlug: string;
  actorId: string;
  confirmed: boolean;
  expectedPublishedLandingUpdatedAt?: string | null;
  expectedPublishedCompositionUpdatedAt?: string | null;
}): Promise<PublishResult> {
  const slug = sanitizeCampaignSlug(params.landingSlug);
  if (!isCampaignSlug(slug)) return { success: false, invalid: true, error: 'Invalid landing slug' };
  if (!params.confirmed) {
    return { success: false, invalid: true, error: 'Explicit admin confirmation is required' };
  }
  if (!params.expectedPublishedLandingUpdatedAt || !params.expectedPublishedCompositionUpdatedAt) {
    return { success: false, conflict: true, error: CONFLICT_ERROR };
  }

  const { data, error } = await supabaseAdmin.rpc(UNPUBLISH_RPC, {
    p_landing_slug: slug,
    p_expected_published_landing_updated_at: params.expectedPublishedLandingUpdatedAt,
    p_expected_published_composition_updated_at: params.expectedPublishedCompositionUpdatedAt,
    p_actor_id: params.actorId,
  });

  if (error) return rpcError(error);
  const publicationId =
    data && typeof data === 'object' && 'publicationId' in data
      ? String((data as { publicationId: unknown }).publicationId)
      : 'unpublished';

  return {
    success: true,
    publicationId,
    publishedLandingUpdatedAt: null,
    publishedCompositionUpdatedAt: null,
  };
}

export function publishedPairError(): string {
  return PAIR_ERROR;
}
