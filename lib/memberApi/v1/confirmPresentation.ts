const PREVIEW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const ZONE_LABELS: Record<string, string> = {
  CST: 'CT',
  CDT: 'CT',
  EST: 'ET',
  EDT: 'ET',
  MST: 'MT',
  MDT: 'MT',
  PST: 'PT',
  PDT: 'PT',
};

export function confirmationPath(previewId: string): string {
  return `/app/log/confirm/${previewId}`;
}

/** Absolute confirm URL from the configured site origin. Hosts are never taken from tool arguments. */
export function confirmationUrlFor(previewId: string, siteUrl = process.env.NEXT_PUBLIC_SITE_URL): string | null {
  if (!PREVIEW_ID.test(previewId)) return null;
  const path = confirmationPath(previewId);
  const raw = siteUrl?.trim();
  if (!raw) return null;
  let origin: URL;
  try {
    origin = new URL(raw);
  } catch {
    return null;
  }
  if (origin.protocol !== 'https:' || origin.username || origin.password) return null;
  if (origin.pathname !== '/' && origin.pathname !== '') return null;
  return `https://${origin.host}${path}`;
}

export function confirmationSentence(action: string, url: string): string {
  if (action === 'correct_food_log') {
    return `Open this link to approve updating this journal entry: ${url}`;
  }
  if (action === 'undo_food_log') {
    return `Open this link to approve removing this journal entry: ${url}`;
  }
  if (action === 'commit_food_log') {
    return `Open this link to approve adding this to your journal: ${url}`;
  }
  return `Open this link to review this change: ${url}`;
}

export function formatMemberToolText(result: unknown): string {
  const json = JSON.stringify(result);
  if (!result || typeof result !== 'object') return json;
  const record = result as { action?: unknown; confirmation?: { url?: unknown } };
  const url = record.confirmation?.url;
  if (typeof url !== 'string' || !url.startsWith('https://')) return json;
  const action = typeof record.action === 'string' ? record.action : '';
  return `${confirmationSentence(action, url)}\n${json}`;
}

export function roundCalories(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return 'unknown';
  return String(Math.round(value));
}

export function roundMacro(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return 'unknown';
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function formatQuantity(quantity: number, unit: string): string {
  if (!Number.isFinite(quantity)) return unit;
  const whole = Object.is(quantity, Math.round(quantity));
  const shown = whole ? String(Math.round(quantity)) : String(quantity);
  return `${shown} ${unit}`;
}

export function formatNutrientLine(input: {
  quantity: number;
  unit: string;
  name: string;
  calories: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
}): string {
  const amount = formatQuantity(input.quantity, input.unit);
  return `${amount} ${input.name}. ${roundCalories(input.calories)} kcal, ${roundMacro(input.protein_g)} g protein, ${roundMacro(input.carbs_g)} g carbs, ${roundMacro(input.fat_g)} g fat, ${roundMacro(input.fiber_g)} g fiber.`;
}

function zoneLabel(name: string | undefined): string {
  if (!name) return '';
  return ZONE_LABELS[name] ?? name;
}

function partsInZone(instant: Date, timeZone: string, withTime: boolean): Intl.DateTimeFormatPart[] {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: withTime ? 'numeric' : undefined,
    minute: withTime ? '2-digit' : undefined,
    hour12: true,
    timeZone,
    timeZoneName: withTime ? 'short' : undefined,
  }).formatToParts(instant);
}

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((item) => item.type === type)?.value ?? '';
}

export function formatJournalWhen(iso: string | null, timeZone: string | null): string {
  if (!iso) return 'Time not available.';
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return 'Time not available.';
  if (!timeZone) {
    const day = new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(instant);
    return `${day}. The time zone is unknown.`;
  }
  try {
    const pieces = partsInZone(instant, timeZone, true);
    const clock = `${part(pieces, 'hour')}:${part(pieces, 'minute')} ${part(pieces, 'dayPeriod')} ${zoneLabel(part(pieces, 'timeZoneName'))}`.trim();
    return `${part(pieces, 'weekday')}, ${part(pieces, 'month')} ${part(pieces, 'day')}, ${part(pieces, 'year')} at ${clock}.`;
  } catch {
    const day = new Intl.DateTimeFormat('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(instant);
    return `${day}. The time zone is unknown.`;
  }
}

export function formatApproveBy(iso: string | null, timeZone: string | null): string {
  if (!iso) return 'Approve before this preview expires.';
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return 'Approve before this preview expires.';
  const zone = timeZone || 'UTC';
  try {
    const pieces = partsInZone(instant, zone, true);
    const clock = `${part(pieces, 'hour')}:${part(pieces, 'minute')} ${part(pieces, 'dayPeriod')} ${zoneLabel(part(pieces, 'timeZoneName'))}`.trim();
    return timeZone ? `Approve by ${clock}.` : `Approve by ${clock}. The time zone is unknown.`;
  } catch {
    return 'Approve before this preview expires. The time zone is unknown.';
  }
}
