/**
 * Journal `updated_at` is `timestamptz(6)`. A version built from a JavaScript
 * date keeps milliseconds only, so an exact match misses the microseconds
 * stored by `now()`. The lock covers that one millisecond and nothing after it.
 */
export function updatedAtMillisecondWindow(expected: string): { start: string; end: string } | null {
  const parsed = new Date(expected);
  if (Number.isNaN(parsed.getTime())) return null;
  return {
    start: parsed.toISOString(),
    end: new Date(parsed.getTime() + 1).toISOString(),
  };
}
