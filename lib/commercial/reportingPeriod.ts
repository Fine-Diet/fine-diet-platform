import { REPORTING_ZONE } from '@/lib/commercial/acceptedStrategy';

export interface PeriodFilter {
  from?: string;
  to?: string;
}

/** Calendar day in America/Chicago, YYYY-MM-DD. */
export function chicagoDay(isoTimestamp: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: REPORTING_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(isoTimestamp));
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  if (!year || !month || !day) return '';
  return `${year}-${month}-${day}`;
}

export function inPeriod(isoTimestamp: string, period: PeriodFilter): boolean {
  const day = chicagoDay(isoTimestamp);
  if (!day) return false;
  if (period.from && day < period.from) return false;
  if (period.to && day > period.to) return false;
  return true;
}

export function isDayKey(value: string | undefined): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
}
