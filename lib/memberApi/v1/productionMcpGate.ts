import { EXTERNAL_SCOPES } from '@/lib/memberApi/oauth/constants';

/** Production Vercel project. Member MCP stays closed on every other project. */
export const PRODUCTION_PROJECT_ID = 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I';
/** Payments preview. A production flag cannot open Member MCP there. */
export const PAYMENTS_QA_PROJECT_ID = 'prj_dhm3g8xGGRQaPbpcgQmQwnSe7qU2';
export const PRODUCTION_SUPABASE_HOST = 'tssvlflebugqhtogqdfs.supabase.co';
export const PAYMENTS_QA_SUPABASE_HOST = 'ikvkqpbwlpevqlshdkdz.supabase.co';
export const PRODUCTION_SITE_ORIGIN = 'https://myfinediet.com';
export const PRODUCTION_ISSUER = 'https://myfinediet.com/api/member/oauth';
export const PRODUCTION_RESOURCE = 'https://myfinediet.com/api/mcp';

export interface ProductionMcpMetadata {
  resource: string;
  authorization_servers: [string];
  scopes_supported: readonly ['food.read', 'journal.read', 'journal.write'];
  bearer_methods_supported: ['header'];
}

export type ProductionMcpDecision =
  | { open: false }
  | {
      open: true;
      resource: string;
      issuer: string;
      metadataUrl: string;
      metadata: ProductionMcpMetadata;
    };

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

function originOnly(value: string | undefined): URL | null {
  const url = httpsUrl(value);
  if (!url || (url.pathname !== '/' && url.pathname !== '')) return null;
  return url;
}

/**
 * Production transport. Default closed. Opens only when the flag is the
 * string `true` and the project, database host, site, and resource identity
 * are the production values. The QA transport flag is not read here.
 */
export function productionMemberMcpDecision(env: NodeJS.ProcessEnv): ProductionMcpDecision {
  const closed: ProductionMcpDecision = { open: false };
  if (env.MEMBER_MCP_PRODUCTION_TRANSPORT !== 'true') return closed;
  if (env.MEMBER_OAUTH_ENABLED !== 'true') return closed;
  if (env.VERCEL_ENV !== 'production') return closed;
  const projectId = (env.VERCEL_PROJECT_ID || '').trim();
  if (projectId !== PRODUCTION_PROJECT_ID || projectId === PAYMENTS_QA_PROJECT_ID) return closed;
  const supabase = originOnly(env.NEXT_PUBLIC_SUPABASE_URL);
  if (
    !supabase
    || supabase.hostname !== PRODUCTION_SUPABASE_HOST
    || supabase.hostname === PAYMENTS_QA_SUPABASE_HOST
  ) return closed;
  const site = originOnly(env.NEXT_PUBLIC_SITE_URL);
  if (!site || site.origin !== PRODUCTION_SITE_ORIGIN) return closed;
  const issuer = httpsUrl(env.MEMBER_OAUTH_ISSUER);
  const resource = httpsUrl(env.MEMBER_MCP_RESOURCE);
  if (!issuer || !resource) return closed;
  const issuerValue = `${issuer.origin}${issuer.pathname.replace(/\/$/, '')}`;
  const resourceValue = `${resource.origin}${resource.pathname}`;
  if (issuerValue !== PRODUCTION_ISSUER || resourceValue !== PRODUCTION_RESOURCE) return closed;
  if (issuer.host !== resource.host || resource.host !== site.host) return closed;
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
