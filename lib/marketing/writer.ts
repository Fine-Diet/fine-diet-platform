import 'server-only';

import { supabaseAdmin } from '@/lib/supabaseServerClient';

import type { CtaKey, MarketingChannel, MarketingSource, ReferrerCategory, RouteKey } from './taxonomy';

export type MarketingEventType = 'page_view' | 'cta_click' | 'assessment_link';

export interface MarketingEventRow {
  eventId: string;
  journeyId: string;
  sessionId: string;
  eventType: MarketingEventType;
  routeKey: RouteKey;
  landingKey: string | null;
  ctaKey: CtaKey | null;
  source: MarketingSource;
  channel: MarketingChannel;
  campaignKey: string | null;
  referrerCategory: ReferrerCategory;
  trafficClass: 'visitor' | 'probe';
  assessmentSessionId: string | null;
  /** True only for a journey id the server has just minted. */
  createJourney: boolean;
}

export type RecordStatus = 'stored' | 'duplicate' | 'unknown_journey' | 'journey_expired' | 'volume_limited' | 'invalid';

export interface RecordResult {
  status: RecordStatus;
  journeyStartedAt: string | null;
  /** The write created a journey and then removed it because the event id was already stored. */
  journeyDiscarded: boolean;
}

export type MarketingRpc = (
  fn: 'record_marketing_event' | 'record_marketing_checkout_link',
  args: Record<string, unknown>,
) => Promise<{ data: unknown; error: { message: string } | null }>;

export const serviceRoleRpc: MarketingRpc = async (fn, args) => {
  const { data, error } = await supabaseAdmin.rpc(fn, args);
  return { data, error: error ? { message: error.message } : null };
};

const STATUSES: RecordStatus[] = ['stored', 'duplicate', 'unknown_journey', 'journey_expired', 'volume_limited', 'invalid'];

export async function recordMarketingEvent(row: MarketingEventRow, rpc: MarketingRpc = serviceRoleRpc): Promise<RecordResult> {
  const { data, error } = await rpc('record_marketing_event', {
    p_event_id: row.eventId,
    p_journey_id: row.journeyId,
    p_session_id: row.sessionId,
    p_event_type: row.eventType,
    p_route_key: row.routeKey,
    p_landing_key: row.landingKey,
    p_cta_key: row.ctaKey,
    p_source: row.source,
    p_channel: row.channel,
    p_campaign_key: row.campaignKey,
    p_referrer_category: row.referrerCategory,
    p_traffic_class: row.trafficClass,
    p_assessment_session_id: row.assessmentSessionId,
    p_create_journey: row.createJourney,
  });
  if (error) throw new Error('marketing event write failed');
  const result = (data ?? {}) as { status?: string; journey_started_at?: string | null; journey_discarded?: boolean };
  if (!result.status || !STATUSES.includes(result.status as RecordStatus)) {
    throw new Error('marketing event write returned an unknown status');
  }
  return {
    status: result.status as RecordStatus,
    journeyStartedAt: result.journey_started_at ?? null,
    journeyDiscarded: result.journey_discarded === true,
  };
}

export type CheckoutLinkStatus = 'linked' | 'duplicate' | 'no_journey' | 'journey_expired' | 'invalid' | 'failed' | 'skipped';

/**
 * Best effort: a failure here must never block checkout. Returns a status for
 * tests and logs; callers ignore it otherwise.
 */
export async function linkCheckoutToJourney(
  journeyId: string | null,
  checkoutSessionId: string | null | undefined,
  rpc: MarketingRpc = serviceRoleRpc,
  timeoutMs = 1500,
): Promise<CheckoutLinkStatus> {
  if (!journeyId || !checkoutSessionId) return 'skipped';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<CheckoutLinkStatus>((resolve) => {
    timer = setTimeout(() => resolve('failed'), timeoutMs);
  });
  const attempt = (async (): Promise<CheckoutLinkStatus> => {
    const { data, error } = await rpc('record_marketing_checkout_link', {
      p_journey_id: journeyId,
      p_checkout_session_id: checkoutSessionId,
    });
    if (error) return 'failed';
    return ['linked', 'duplicate', 'no_journey', 'journey_expired', 'invalid'].includes(data as string)
      ? (data as CheckoutLinkStatus)
      : 'failed';
  })().catch((): CheckoutLinkStatus => 'failed');
  try {
    return await Promise.race([attempt, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
