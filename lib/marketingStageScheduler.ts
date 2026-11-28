import { randomUUID } from 'crypto';
import { supabaseAdmin } from './supabaseServerClient';
import { dispatchMarketingDelivery, supabaseMarketingLedger, type MarketingDispatchResult, type MarketingProvider } from './marketingDeliveryLedger';

export type MarketingStage = 'e1' | 'e2' | 'e3';
export type MarketingStageTopic = 'nutritionInsights' | 'earlyAccess' | 'productUpdates';
const MAX_MARKETING_STAGE_BATCH = 20;

export const MARKETING_STAGE_REGISTRY: Readonly<Record<MarketingStage, {
  readonly contentTopic: 'nutritionInsights' | 'productUpdates';
  readonly requiredTopics: readonly MarketingStageTopic[];
  readonly subscriptionType: 'email_marketing' | 'product_updates';
}>> = Object.freeze({
  e1: Object.freeze({ contentTopic: 'nutritionInsights', requiredTopics: Object.freeze(['nutritionInsights', 'earlyAccess'] as const), subscriptionType: 'email_marketing' }),
  e2: Object.freeze({ contentTopic: 'nutritionInsights', requiredTopics: Object.freeze(['nutritionInsights'] as const), subscriptionType: 'email_marketing' }),
  e3: Object.freeze({ contentTopic: 'productUpdates', requiredTopics: Object.freeze(['productUpdates'] as const), subscriptionType: 'product_updates' }),
});

export interface ApprovedMarketingContentRef {
  stage: MarketingStage;
  version: string;
  topic: string;
  sha256: string;
  approved: boolean;
  revoked: boolean;
}

export interface StageScheduleEntry {
  stage: MarketingStage;
  enabled: boolean;
  dueAfterSeconds: number | null;
  contentVersion: string | null;
  contentSha256: string | null;
}

export interface MarketingSequenceRef {
  sequenceId: string;
  startsAt: string;
  expiresAt: string | null;
  cancelled: boolean;
}

export interface CurrentMarketingEligibility {
  confirmed: boolean;
  globalUnsubscribe: boolean;
  hardSuppressed: boolean;
  activeMarketingSubscription: boolean;
  topics: Readonly<Record<MarketingStageTopic, boolean>>;
}

export interface DueMarketingStage {
  stage: MarketingStage;
  contentVersion: string;
  contentSha256: string;
  dueAt: string;
}

/** The application ships with no approved timing or content. */
export const PRODUCTION_MARKETING_SCHEDULE: Readonly<Record<MarketingStage, StageScheduleEntry>> = Object.freeze({
  e1: Object.freeze({ stage: 'e1', enabled: false, dueAfterSeconds: null, contentVersion: null, contentSha256: null }),
  e2: Object.freeze({ stage: 'e2', enabled: false, dueAfterSeconds: null, contentVersion: null, contentSha256: null }),
  e3: Object.freeze({ stage: 'e3', enabled: false, dueAfterSeconds: null, contentVersion: null, contentSha256: null }),
});

export function selectDueMarketingStages(args: {
  now: Date;
  sequence: MarketingSequenceRef;
  eligibility: CurrentMarketingEligibility;
  schedule: readonly StageScheduleEntry[];
  content: readonly ApprovedMarketingContentRef[];
}): DueMarketingStage[] {
  const { now, sequence, eligibility } = args;
  if (sequence.cancelled || !eligibility.confirmed || eligibility.globalUnsubscribe || eligibility.hardSuppressed) return [];
  if (!eligibility.activeMarketingSubscription) return [];
  const startsAt = Date.parse(sequence.startsAt);
  // Historical sequences without a policy-bound expiry are deliberately held.
  if (!sequence.expiresAt) return [];
  const expiresAt = Date.parse(sequence.expiresAt);
  if (!Number.isFinite(startsAt) || !Number.isFinite(expiresAt)
    || startsAt > now.getTime() || expiresAt <= now.getTime()) return [];

  const due: DueMarketingStage[] = [];
  for (const stage of ['e1', 'e2', 'e3'] as const) {
    const definition = MARKETING_STAGE_REGISTRY[stage];
    const config = args.schedule.find((entry) => entry.stage === stage);
    if (!config?.enabled || !Number.isInteger(config.dueAfterSeconds) || config.dueAfterSeconds! < 0 || !config.contentVersion || !config.contentSha256) continue;
    if (!definition.requiredTopics.every((topic) => eligibility.topics[topic])) continue;
    const expectedContent = args.content.find((item) => item.stage === stage && item.version === config.contentVersion);
    if (!expectedContent || !expectedContent.approved || expectedContent.revoked || expectedContent.topic !== definition.contentTopic) continue;
    if (!/^[a-f0-9]{64}$/.test(expectedContent.sha256) || expectedContent.sha256 !== config.contentSha256) continue;
    const dueAtMs = startsAt + config.dueAfterSeconds! * 1000;
    if (dueAtMs > now.getTime() || dueAtMs >= expiresAt) continue;
    due.push({ stage, contentVersion: config.contentVersion, contentSha256: config.contentSha256, dueAt: new Date(dueAtMs).toISOString() });
  }
  return due;
}

export interface MarketingSchedulerInput {
  owner?: string;
  enabled?: boolean;
  schedule?: Readonly<Record<MarketingStage, StageScheduleEntry>>;
  provider: MarketingProvider;
}

/** Private worker entry point. Nothing calls this from a public route. */
export async function runDueMarketingStages(input: MarketingSchedulerInput): Promise<MarketingDispatchResult[]> {
  const schedule = input.schedule ?? PRODUCTION_MARKETING_SCHEDULE;
  if (input.enabled !== true || Object.values(schedule).every((stage) => !stage.enabled)) return [];
  const owner = input.owner ?? randomUUID();
  const { data, error } = await supabaseAdmin.rpc('materialize_due_marketing_deliveries', { p_now: new Date().toISOString() });
  if (error) throw error;
  const deliveryIds: string[] = Array.isArray(data)
    ? data.map((row: { delivery_id?: unknown }) => row.delivery_id)
      .filter((id: unknown): id is string => typeof id === 'string')
      .slice(0, MAX_MARKETING_STAGE_BATCH)
    : [];
  const results: MarketingDispatchResult[] = [];
  for (const deliveryId of deliveryIds) {
    results.push(await dispatchMarketingDelivery(deliveryId, owner, supabaseMarketingLedger, input.provider));
  }
  return results;
}
