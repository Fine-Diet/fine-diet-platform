import { timingSafeEqual } from 'node:crypto';

/** Independent manual dispatch credential. Cron authentication stays separate. */
export function isExactDispatchSecret(value: string | undefined): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

export function bearerMatches(header: string | null, secret: string): boolean {
  const provided = Buffer.from(header ?? '');
  const expected = Buffer.from(`Bearer ${secret}`);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}
