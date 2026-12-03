import type { IncomingMessage } from 'http';
import { parse as parseQuery } from 'querystring';

import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTHORIZATION_CODE_TTL_SECONDS,
  EXTERNAL_SCOPES,
  REFRESH_TOKEN_TTL_SECONDS,
} from './constants';
import { hashingAdapter, type OauthStore } from './adapter';
import { canaryAccountAllowed } from './canaryAccount';
import { type PublicOauthClient } from './clients';
import { consentSubmission, partitionConsentScopes } from './consent';

export interface MemberOauthProviderOptions {
  issuer: string;
  resource: string;
  clients: PublicOauthClient[];
  cookieKeys: string[];
  jwks: { keys: Array<Record<string, unknown>> };
  store: OauthStore;
  ttl?: {
    accessToken?: number;
    refreshToken?: number;
    authorizationCode?: number;
  };
}

export interface OauthProvider {
  use(fn: (ctx: OauthContext, next: () => Promise<void>) => Promise<void>): void;
  listen(port: number, host?: string): import('http').Server;
  callback(): (req: IncomingMessage, res: import('http').ServerResponse) => void;
  interactionDetails(req: IncomingMessage, res: import('http').ServerResponse): Promise<OauthInteraction>;
  interactionFinished(
    req: IncomingMessage,
    res: import('http').ServerResponse,
    result: unknown,
    options?: { mergeWithLastSubmission?: boolean },
  ): Promise<void>;
  Grant: new (fields: { accountId: string; clientId: string }) => OauthGrant;
  AccessToken: {
    find(token: string): Promise<OauthAccessToken | undefined>;
  };
  proxy: boolean;
}

interface OauthContext {
  method: string;
  path: string;
  status: number;
  body: unknown;
  req: IncomingMessage & { body?: unknown };
  set(name: string, value: string): void;
}

interface OauthInteraction {
  uid: string;
  params: Record<string, string | undefined>;
  prompt: { name: string; reasons?: string[] };
}

interface OauthGrant {
  addResourceScope(resource: string, scope: string): void;
  rejectResourceScope(resource: string, scope: string): void;
  rejectOIDCScope(scope: string): void;
  save(): Promise<string>;
}

export interface OauthAccessToken {
  accountId?: string;
  clientId?: string;
  grantId?: string;
  scope?: string;
  aud?: string | string[];
  isExpired?: boolean;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function presentedResource(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string');
  if (typeof value === 'string' && value) return [value];
  return [];
}

/**
 * oidc-provider (panva) is the OAuth 2.1 authorization server. Supabase Auth
 * stays the login. This server mints opaque tokens for one resource and does
 * not sit on the Supabase access-token hook.
 */
export async function createMemberOauthProvider(options: MemberOauthProviderOptions): Promise<OauthProvider> {
  const oidc = await import('oidc-provider') as unknown as {
    Provider: new (issuer: string, config: Record<string, unknown>) => OauthProvider;
    errors: { InvalidTarget: new (description?: string) => Error };
  };
  const accessTtl = options.ttl?.accessToken ?? ACCESS_TOKEN_TTL_SECONDS;
  const refreshTtl = options.ttl?.refreshToken ?? REFRESH_TOKEN_TTL_SECONDS;
  const codeTtl = options.ttl?.authorizationCode ?? AUTHORIZATION_CODE_TTL_SECONDS;
  const resource = options.resource;
  const provider = new oidc.Provider(options.issuer, {
    adapter: hashingAdapter(options.store, options.cookieKeys[0]),
    clients: options.clients,
    cookies: {
      keys: options.cookieKeys,
      // Spread after oidc-provider's consent-page path, so the browser stores '/'.
      short: { path: '/' },
    },
    jwks: options.jwks,
    scopes: [],
    responseTypes: ['code'],
    pkce: { required: () => true },
    issueRefreshToken: () => true,
    expiresWithSession: () => false,
    rotateRefreshToken: () => true,
    ttl: {
      AccessToken: accessTtl,
      AuthorizationCode: codeTtl,
      RefreshToken: refreshTtl,
      Grant: refreshTtl,
      Interaction: 10 * 60,
      Session: 10 * 60,
    },
    features: {
      devInteractions: { enabled: false },
      dPoP: { enabled: false },
      registration: { enabled: false },
      revocation: { enabled: true },
      userinfo: { enabled: false },
      introspection: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      pushedAuthorizationRequests: { enabled: false },
      resourceIndicators: {
        enabled: true,
        async defaultResource() {
          throw new oidc.errors.InvalidTarget('resource indicator is required');
        },
        async getResourceServerInfo(_ctx: unknown, indicator: string) {
          if (indicator !== resource) throw new oidc.errors.InvalidTarget();
          return {
            scope: EXTERNAL_SCOPES.join(' '),
            audience: resource,
            accessTokenFormat: 'opaque',
            accessTokenTTL: accessTtl,
          };
        },
      },
    },
    async findAccount(_ctx: unknown, sub: string) {
      if (!canaryAccountAllowed(sub)) return undefined;
      return {
        accountId: sub,
        async claims() {
          return { sub };
        },
      };
    },
    interactions: {
      url(_ctx: unknown, interaction: { uid: string }) {
        return `/member/oauth/consent?uid=${encodeURIComponent(interaction.uid)}`;
      },
    },
  });

  provider.use(async (ctx, next) => {
    if (ctx.method === 'POST' && ctx.path === '/token') {
      const raw = await readBody(ctx.req);
      const parsed = parseQuery(raw);
      const values = presentedResource(parsed.resource);
      if (values.length !== 1 || values[0] !== resource) {
        ctx.status = 400;
        ctx.set('Cache-Control', 'no-store');
        ctx.body = { error: 'invalid_target', error_description: 'resource indicator is required' };
        return;
      }
      ctx.req.body = parsed;
    }
    await next();
  });

  return provider;
}

export async function applyMemberConsent(
  provider: OauthProvider,
  req: IncomingMessage,
  res: import('http').ServerResponse,
  input: { accountId: string; approvedScopes: string[]; resource: string },
): Promise<void> {
  const details = await provider.interactionDetails(req, res);
  if (!canaryAccountAllowed(input.accountId)) {
    await provider.interactionFinished(req, res, {
      error: 'access_denied',
      error_description: 'This account cannot connect an app.',
    }, { mergeWithLastSubmission: false });
    return;
  }
  const requested = String(details.params.scope ?? '').split(' ').filter(Boolean);
  let decision: { approved: string[]; rejected: string[] };
  try {
    decision = partitionConsentScopes(requested, input.approvedScopes);
  } catch (error) {
    await provider.interactionFinished(req, res, {
      error: 'access_denied',
      error_description: error instanceof Error ? error.message : 'Consent was refused.',
    }, { mergeWithLastSubmission: false });
    return;
  }
  const grant = new provider.Grant({
    accountId: input.accountId,
    clientId: String(details.params.client_id ?? ''),
  });
  grant.addResourceScope(input.resource, decision.approved.join(' '));
  if (decision.rejected.length > 0) {
    grant.rejectResourceScope(input.resource, decision.rejected.join(' '));
  }
  // Record a decision for the advertised openid scope so this interaction can
  // finish. The grant keeps only the approved resource scopes.
  if (requested.includes('openid')) grant.rejectOIDCScope('openid');
  const grantId = await grant.save();
  await provider.interactionFinished(
    req,
    res,
    consentSubmission(input.accountId, grantId),
    { mergeWithLastSubmission: false },
  );
}
