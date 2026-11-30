import { parseClientAllowlist } from './clients';
import { OAUTH_MOUNT_PATH } from './constants';
import { memberOauthEnabled } from './flags';
import { createMemberOauthProvider, type OauthProvider } from './provider';
import type { OauthStore } from './adapter';

export interface MemberOauthRuntime {
  provider: OauthProvider;
  store: OauthStore;
  resource: string;
  issuer: string;
}

function configured(value: string | undefined): string {
  if (!value || !value.trim()) throw new Error('Member OAuth is not configured.');
  return value.trim();
}

function assertIssuerAndResource(issuer: string, resource: string): void {
  let issuerUrl: URL;
  let resourceUrl: URL;
  try {
    issuerUrl = new URL(issuer);
    resourceUrl = new URL(resource);
  } catch {
    throw new Error('Member OAuth is not configured.');
  }
  const loopback = (url: URL) => url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  for (const url of [issuerUrl, resourceUrl]) {
    if (url.protocol === 'https:') continue;
    if (url.protocol === 'http:' && loopback(url)) continue;
    throw new Error('Member OAuth is not configured.');
  }
  if (issuerUrl.pathname.replace(/\/$/, '') !== OAUTH_MOUNT_PATH) {
    throw new Error('Member OAuth is not configured.');
  }
  if (resourceUrl.pathname !== '/api/mcp' || resourceUrl.search || resourceUrl.hash) {
    throw new Error('Member OAuth is not configured.');
  }
}

function assertSeparateSigningMaterial(jwksRaw: string, cookieKeys: string[]): void {
  const forbidden = [
    process.env.SUPABASE_JWT_SECRET,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  ].filter((value): value is string => Boolean(value));
  for (const secret of forbidden) {
    if (cookieKeys.includes(secret) || jwksRaw.includes(secret)) {
      throw new Error('Member OAuth signing material must be separate from Supabase credentials.');
    }
  }
}

export interface MemberOauthSettings {
  issuer: string;
  resource: string;
  cookieKeys: string[];
  jwks: { keys: Array<Record<string, unknown>> };
  clientsRaw: string | undefined;
}

/** Validates operator configuration. It does not open a database connection. */
export function readMemberOauthSettings(): MemberOauthSettings {
  const issuer = configured(process.env.MEMBER_OAUTH_ISSUER);
  const resource = configured(process.env.MEMBER_MCP_RESOURCE);
  assertIssuerAndResource(issuer, resource);
  const cookieKeys = configured(process.env.MEMBER_OAUTH_COOKIE_KEYS)
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean);
  if (cookieKeys.length === 0) throw new Error('Member OAuth is not configured.');
  const jwksRaw = configured(process.env.MEMBER_OAUTH_JWKS);
  assertSeparateSigningMaterial(jwksRaw, cookieKeys);
  let jwks: { keys?: Array<Record<string, unknown>> };
  try {
    jwks = JSON.parse(jwksRaw) as { keys?: Array<Record<string, unknown>> };
  } catch {
    throw new Error('Member OAuth is not configured.');
  }
  if (!Array.isArray(jwks.keys) || jwks.keys.length === 0) {
    throw new Error('Member OAuth is not configured.');
  }
  return { issuer, resource, cookieKeys, jwks: { keys: jwks.keys }, clientsRaw: process.env.MEMBER_OAUTH_CLIENTS };
}

let pending: Promise<MemberOauthRuntime> | undefined;

export function getMemberOauthRuntime(): Promise<MemberOauthRuntime> {
  if (!memberOauthEnabled()) return Promise.reject(new Error('Member OAuth is disabled.'));
  if (!pending) {
    pending = buildRuntime().catch((error) => {
      pending = undefined;
      throw error;
    });
  }
  return pending;
}

async function buildRuntime(): Promise<MemberOauthRuntime> {
  const settings = readMemberOauthSettings();
  const { createSupabaseOauthStore } = await import('./supabaseStore');
  const store = createSupabaseOauthStore();
  const provider = await createMemberOauthProvider({
    issuer: settings.issuer,
    resource: settings.resource,
    clients: parseClientAllowlist(settings.clientsRaw),
    cookieKeys: settings.cookieKeys,
    jwks: settings.jwks,
    store,
  });
  provider.proxy = true;
  return { provider, store, resource: settings.resource, issuer: settings.issuer };
}
