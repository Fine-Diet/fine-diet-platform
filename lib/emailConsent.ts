import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';

export const EMAIL_CONSENT_VERSION = 'email-marketing-v1';
export const EMAIL_CONSENT_TTL_MS = 48 * 60 * 60 * 1000;

export interface EmailTopicPreferences {
  productUpdates: boolean;
  nutritionInsights: boolean;
  programOffers: boolean;
  earlyAccess: boolean;
}

export interface EmailConsentTokenPayload {
  personId: string;
  email: string;
  source: string;
  eventType: 'newsletter_signup' | 'fine_print_signup';
  preferences: EmailTopicPreferences;
  consentVersion: string;
  nonce: string;
  exp: number;
}

export type EmailConsentTokenResult =
  | { ok: true; payload: EmailConsentTokenPayload }
  | { ok: false; reason: 'malformed' | 'invalid' | 'expired' };

function getSecret(): string {
  const secret = process.env.EMAIL_MANAGEMENT_SECRET;
  if (!secret) throw new Error('EMAIL_MANAGEMENT_SECRET is not configured.');
  return secret;
}

function encode(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

function tokenSignature(encodedPayload: string): Buffer {
  return createHmac('sha256', getSecret()).update(encodedPayload).digest();
}

export function normalizeEmailTopicPreferences(value: Partial<EmailTopicPreferences>): EmailTopicPreferences {
  return {
    productUpdates: value.productUpdates === true,
    nutritionInsights: value.nutritionInsights === true,
    programOffers: value.programOffers === true,
    earlyAccess: value.earlyAccess === true,
  };
}

export function hasAnyEmailTopic(preferences: EmailTopicPreferences): boolean {
  return Object.values(preferences).some(Boolean);
}

export function createEmailConsentToken(
  args: Omit<EmailConsentTokenPayload, 'nonce' | 'exp' | 'consentVersion'> & {
    consentVersion?: string;
    now?: number;
  },
): string {
  const payload: EmailConsentTokenPayload = {
    ...args,
    email: args.email.trim().toLowerCase(),
    preferences: normalizeEmailTopicPreferences(args.preferences),
    consentVersion: args.consentVersion || EMAIL_CONSENT_VERSION,
    nonce: randomBytes(18).toString('base64url'),
    exp: (args.now ?? Date.now()) + EMAIL_CONSENT_TTL_MS,
  };
  const encodedPayload = encode(JSON.stringify(payload));
  const signature = tokenSignature(encodedPayload).toString('base64url');
  return `${signature}.${encodedPayload}`;
}

export function hashEmailConsentToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function verifyEmailConsentToken(token: string, now = Date.now()): EmailConsentTokenResult {
  if (!token || token.length > 4096) return { ok: false, reason: 'malformed' };
  const separator = token.indexOf('.');
  if (separator < 1 || separator === token.length - 1) return { ok: false, reason: 'malformed' };
  try {
    const signature = Buffer.from(token.slice(0, separator), 'base64url');
    const encodedPayload = token.slice(separator + 1);
    const expected = tokenSignature(encodedPayload);
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) {
      return { ok: false, reason: 'invalid' };
    }
    const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as EmailConsentTokenPayload;
    if (
      !payload.personId || !payload.email || !payload.source || !payload.nonce ||
      !Number.isFinite(payload.exp) || !payload.preferences || !payload.consentVersion ||
      !['newsletter_signup', 'fine_print_signup'].includes(payload.eventType)
    ) return { ok: false, reason: 'malformed' };
    if (payload.exp <= now) return { ok: false, reason: 'expired' };
    payload.email = payload.email.trim().toLowerCase();
    payload.preferences = normalizeEmailTopicPreferences(payload.preferences);
    if (!hasAnyEmailTopic(payload.preferences)) return { ok: false, reason: 'malformed' };
    return { ok: true, payload };
  } catch {
    return { ok: false, reason: 'malformed' };
  }
}

export function buildEmailConsentUrl(siteUrl: string, token: string): string {
  return `${siteUrl.replace(/\/$/, '')}/email/confirm#t=${encodeURIComponent(token)}`;
}

export function renderEmailConsentMessage(siteUrl: string, token: string): { text: string; html: string } {
  const url = buildEmailConsentUrl(siteUrl, token);
  return {
    text: `Please confirm that you want to receive Fine Diet email updates. Confirm your choices here: ${url}\n\nIf you did not request these emails, you can ignore this message.`,
    html: `<p>Please confirm that you want to receive Fine Diet email updates.</p><p><a href="${url}" rel="noreferrer">Confirm my email preferences</a></p><p>If you did not request these emails, you can ignore this message.</p>`,
  };
}

export const CANONICAL_EMAIL_ORIGIN = 'https://myfinediet.com';

const CONSENT_URL_PATTERN = /https?:\/\/[^\s<>"']+/gi;

/**
 * Derive a send-only HTML alternative from stored plaintext.
 * The stored text must be exactly the existing renderer output for the
 * canonical apex fragment URL. Signature, expiry, and the current pending
 * hash are checked before that HTML can be used. The stored text is returned
 * unchanged.
 */
export function deriveDirectConsentDelivery(
  storedText: string,
  pendingTokenHash: string,
  now = Date.now(),
): { ok: true; text: string; html: string } | { ok: false; reason: 'link_count' | 'origin' | 'malformed' | 'invalid' | 'expired' | 'hash' } {
  const links = storedText.match(CONSENT_URL_PATTERN) ?? [];
  if (links.length !== 1) return { ok: false, reason: 'link_count' };
  const raw = links[0];
  const prefix = `${CANONICAL_EMAIL_ORIGIN}/email/confirm#t=`;
  if (!raw.startsWith(prefix)) return { ok: false, reason: 'origin' };
  const token = raw.slice(prefix.length);
  const canonical = buildEmailConsentUrl(CANONICAL_EMAIL_ORIGIN, token);
  if (!token || raw !== canonical) return { ok: false, reason: 'malformed' };
  const expected = renderEmailConsentMessage(CANONICAL_EMAIL_ORIGIN, token);
  if (storedText !== expected.text) return { ok: false, reason: 'malformed' };
  const verified = verifyEmailConsentToken(token, now);
  if (!verified.ok) return { ok: false, reason: verified.reason };
  if (hashEmailConsentToken(token) !== pendingTokenHash) return { ok: false, reason: 'hash' };
  return { ok: true, text: storedText, html: expected.html };
}
