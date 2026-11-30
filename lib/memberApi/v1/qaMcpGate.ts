import { EXTERNAL_SCOPES } from '@/lib/memberApi/oauth/constants';

/** Production project recorded in scripts/canary_dispatch_once.mjs. */
const PRODUCTION_PROJECT_ID = 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I';
/** Payments preview project. Member MCP does not open there. */
const PAYMENTS_QA_PROJECT_ID = 'prj_dhm3g8xGGRQaPbpcgQmQwnSe7qU2';
const PRODUCTION_SUPABASE_HOST = 'tssvlflebugqhtogqdfs.supabase.co';
const PAYMENTS_QA_SUPABASE_HOST = 'ikvkqpbwlpevqlshdkdz.supabase.co';
const PRODUCTION_SITE_HOSTS = new Set(['myfinediet.com', 'www.myfinediet.com']);

export interface QaMcpMetadata {
  resource: string;
  authorization_servers: [string];
  scopes_supported: readonly ['food.read', 'journal.read', 'journal.write'];
  bearer_methods_supported: ['header'];
}

export type QaMcpDecision =
  | { open: false }
  | {
      open: true;
      resource: string;
      issuer: string;
      metadataUrl: string;
      metadata: QaMcpMetadata;
    };

export function closedMcpHeader(): string {
  return 'Bearer realm="fine-diet-member", error="invalid_token"';
}

export function qaChallengeHeader(metadataUrl: string): string {
  return `${closedMcpHeader()}, resource_metadata="${metadataUrl}"`;
}

function httpsUrl(value: string | undefined): URL | null {
  if (!value || !value.trim()) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) {
    return null;
  }
  return url;
}

function productionSite(hostname: string): boolean {
  return PRODUCTION_SITE_HOSTS.has(hostname);
}

/**
 * Private preview transport. Production, the production database, the payments
 * QA project, and a missing preview identity stay closed. The metadata lists
 * only the existing external scopes.
 */
export function qaMemberMcpDecision(env: NodeJS.ProcessEnv): QaMcpDecision {
  const closed: QaMcpDecision = { open: false };
  if (env.MEMBER_MCP_QA_TRANSPORT !== 'true') return closed;
  if (env.MEMBER_OAUTH_ENABLED !== 'true') return closed;
  if (env.VERCEL_ENV !== 'preview') return closed;
  const projectId = (env.VERCEL_PROJECT_ID || '').trim();
  if (!projectId || projectId === PRODUCTION_PROJECT_ID || projectId === PAYMENTS_QA_PROJECT_ID) return closed;
  const supabase = httpsUrl(env.NEXT_PUBLIC_SUPABASE_URL);
  if (
    !supabase
    || supabase.hostname === PRODUCTION_SUPABASE_HOST
    || supabase.hostname === PAYMENTS_QA_SUPABASE_HOST
    || !supabase.hostname.endsWith('.supabase.co')
  ) return closed;
  const issuer = httpsUrl(env.MEMBER_OAUTH_ISSUER);
  const resource = httpsUrl(env.MEMBER_MCP_RESOURCE);
  if (!issuer || !resource) return closed;
  if (issuer.pathname.replace(/\/$/, '') !== '/api/member/oauth') return closed;
  if (resource.pathname !== '/api/mcp') return closed;
  if (issuer.host !== resource.host) return closed;
  if (productionSite(issuer.hostname) || productionSite(resource.hostname)) return closed;
  const site = httpsUrl(env.NEXT_PUBLIC_SITE_URL);
  if (env.NEXT_PUBLIC_SITE_URL && env.NEXT_PUBLIC_SITE_URL.trim()) {
    if (!site || site.host !== resource.host || productionSite(site.hostname)) return closed;
  }
  const issuerValue = `${issuer.origin}${issuer.pathname.replace(/\/$/, '')}`;
  const resourceValue = `${resource.origin}${resource.pathname}`;
  const metadataUrl = `${resource.origin}/.well-known/oauth-protected-resource/api/mcp`;
  return {
    open: true,
    resource: resourceValue,
    issuer: issuerValue,
    metadataUrl,
    metadata: {
      resource: resourceValue,
      authorization_servers: [issuerValue],
      scopes_supported: EXTERNAL_SCOPES,
      bearer_methods_supported: ['header'],
    },
  };
}
