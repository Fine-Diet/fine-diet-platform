import { createHash } from 'crypto';

/**
 * Process-local limiter for the measurement routes only. It has its own
 * bounded store so measurement traffic can never exhaust the signup limiter,
 * and when full it evicts the oldest bucket instead of refusing new keys.
 * It is defense in depth, not a distributed quota.
 */

const MAX_BUCKETS = 20_000;

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

function key(scope: string, identifier: string): string {
  return `${scope}:${createHash('sha256').update(identifier).digest('hex')}`;
}

export function consumeMarketingLimit(
  scope: string,
  identifier: string,
  limit: number,
  windowMs: number,
  now = Date.now(),
): boolean {
  const id = key(scope, identifier);
  const current = buckets.get(id);
  if (!current || current.resetAt <= now) {
    if (current) buckets.delete(id);
    while (buckets.size >= MAX_BUCKETS) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
    buckets.set(id, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (current.count >= limit) return false;
  current.count += 1;
  return true;
}

export function marketingLimitBucketCount(): number {
  return buckets.size;
}

export function resetMarketingLimitsForTests(): void {
  buckets.clear();
}
