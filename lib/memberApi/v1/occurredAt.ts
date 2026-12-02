import { buildConsumedDayMetadata } from '@/lib/nds/dayIdentity';

const OFFSET_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i;
const LOCAL_WALL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;

export interface ResolvedOccurrence {
  instant: Date;
  timeZone: string;
  dateLocal: string;
}

function zoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const bag: Record<string, string> = {};
  for (const part of parts) bag[part.type] = part.value;
  const hour = Number(bag.hour) % 24;
  const asUtc = Date.UTC(
    Number(bag.year),
    Number(bag.month) - 1,
    Number(bag.day),
    hour,
    Number(bag.minute),
    Number(bag.second),
  );
  return asUtc - instant.getTime();
}

function wallKey(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const bag: Record<string, string> = {};
  for (const part of parts) bag[part.type] = part.value;
  const hour = String(Number(bag.hour) % 24).padStart(2, '0');
  return `${bag.year}-${bag.month}-${bag.day}T${hour}:${bag.minute}:${bag.second}`;
}

/**
 * Resolve an intake instant. An offset timestamp is absolute. A zone-less
 * wall time is resolved in `timeZone` and rejected when that wall time is
 * missing or repeated (DST).
 */
export function resolveOccurredInstant(occurredAt: string, timeZone: string): ResolvedOccurrence {
  const zoneProbe = buildConsumedDayMetadata(new Date('2026-01-15T12:00:00.000Z'), timeZone);
  if (!zoneProbe) {
    throw new Error('time_zone must be an IANA zone.');
  }

  let instant: Date;
  if (OFFSET_INSTANT.test(occurredAt)) {
    instant = new Date(occurredAt);
    if (Number.isNaN(instant.getTime())) throw new Error('occurred_at is not a valid instant.');
  } else {
    const match = LOCAL_WALL.exec(occurredAt);
    if (!match) throw new Error('occurred_at must be an ISO instant or a local date-time.');
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6] ?? '0');
    const wanted = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${String(second).padStart(2, '0')}`;
    const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
    const seen: number[] = [];
    const matches: number[] = [];
    const consider = (seed: number) => {
      const ms = utcGuess - zoneOffsetMs(new Date(seed), timeZone);
      if (seen.indexOf(ms) !== -1) return;
      seen.push(ms);
      if (wallKey(new Date(ms), timeZone) === wanted) matches.push(ms);
    };
    consider(utcGuess - 3600000);
    consider(utcGuess);
    consider(utcGuess + 3600000);
    for (let i = 0; i < seen.length && i < 8; i += 1) {
      consider(seen[i] - 3600000);
      consider(seen[i] + 3600000);
    }
    if (matches.length === 0) throw new Error('occurred_at does not exist in time_zone.');
    if (matches.length > 1) throw new Error('occurred_at is ambiguous in time_zone.');
    instant = new Date(matches[0]);
  }

  const day = buildConsumedDayMetadata(instant, timeZone);
  if (!day) throw new Error('time_zone must be an IANA zone.');
  return { instant, timeZone, dateLocal: day.date_local };
}
