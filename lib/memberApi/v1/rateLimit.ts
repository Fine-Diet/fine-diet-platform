export type RateBucket = 'read' | 'write';

export interface RateDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

/** `member_api_v1_take_rate` returns `retry_after_seconds`, not a camelCase field. */
export function rateDecisionFromDatabase(data: unknown): RateDecision {
  const row = data && typeof data === 'object' ? data as { allowed?: boolean; retry_after_seconds?: number } : {};
  return {
    allowed: row.allowed === true,
    retryAfterSeconds: Number(row.retry_after_seconds ?? 1),
  };
}

export interface RateLimiter {
  take(personId: string, bucket: RateBucket, nowMs: number): Promise<RateDecision>;
}

const WINDOW_MS = 60_000;

/**
 * Per-process limiter used by unit tests. Production uses the SQL function
 * so two instances share one counter. Limits match the A1 guardrail:
 * 60 reads and 10 writes per member per minute.
 */
export class MemoryRateLimiter implements RateLimiter {
  private readonly counts = new Map<string, number>();

  constructor(private readonly limits: Record<RateBucket, number> = { read: 60, write: 10 }) {}

  async take(personId: string, bucket: RateBucket, nowMs: number): Promise<RateDecision> {
    const start = Math.floor(nowMs / WINDOW_MS) * WINDOW_MS;
    const key = `${personId}\n${bucket}\n${start}`;
    const count = this.counts.get(key) ?? 0;
    if (count >= this.limits[bucket]) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((start + WINDOW_MS - nowMs) / 1000)),
      };
    }
    this.counts.set(key, count + 1);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}
