import type { MemberContext } from '@/lib/memberApi/v1/foodLogService';

import { canaryAccountAllowed } from './canaryAccount';
import type { OauthAccessToken, OauthProvider } from './provider';
import { isExternalScope, type ExternalScope } from './constants';
import { looksLikeSupabaseCredential } from './containment';

export class MemberResourceError extends Error {
  constructor(readonly code: 'invalid_token' | 'not_authorized') {
    super(code);
  }
}

export interface PersonResolution {
  personId: string | null;
  error?: boolean;
}

export interface JournalResolution {
  allowed: boolean;
  failed?: boolean;
  grantSource?: MemberContext['grantSource'];
}

export function externalConnectionId(grantId: string): string {
  if (!grantId || grantId === 'web' || /\s/.test(grantId)) {
    throw new MemberResourceError('invalid_token');
  }
  return `oauth:${grantId}`;
}

function audienceMatches(aud: OauthAccessToken['aud'], resource: string): boolean {
  if (typeof aud === 'string') return aud === resource;
  return Array.isArray(aud) && aud.length === 1 && aud[0] === resource;
}

/**
 * Loads an opaque grant and resolves the person on the server. The profile
 * role is not an input. A client-supplied person id is not an input. The
 * connection id is this grant, never the first-party `web` connection.
 */
export async function memberContextFromAccessToken(
  token: OauthAccessToken | undefined,
  resource: string,
  resolvePerson: (authUserId: string) => Promise<PersonResolution>,
  resolveJournal: (personId: string) => Promise<JournalResolution>,
): Promise<MemberContext> {
  if (!token || token.isExpired) throw new MemberResourceError('invalid_token');
  if (!token.accountId || !token.clientId || !token.grantId) throw new MemberResourceError('invalid_token');
  if (!audienceMatches(token.aud, resource)) throw new MemberResourceError('invalid_token');
  const scopes = (token.scope ?? '').split(' ').filter(Boolean);
  if (scopes.length === 0 || scopes.some((scope) => !isExternalScope(scope))) {
    throw new MemberResourceError('invalid_token');
  }
  if (!canaryAccountAllowed(token.accountId)) throw new MemberResourceError('invalid_token');
  const connectionId = externalConnectionId(token.grantId);
  let person: PersonResolution;
  try {
    person = await resolvePerson(token.accountId);
  } catch {
    throw new MemberResourceError('not_authorized');
  }
  if (person.error || !person.personId) throw new MemberResourceError('not_authorized');
  let journal: JournalResolution;
  try {
    journal = await resolveJournal(person.personId);
  } catch {
    throw new MemberResourceError('not_authorized');
  }
  if (journal.failed || !journal.allowed) throw new MemberResourceError('not_authorized');
  return {
    authUserId: token.accountId,
    personId: person.personId,
    connectionId,
    scopes: scopes as ExternalScope[],
    grantSource: journal.grantSource === 'legacy_subscription_compat'
      ? 'legacy_subscription_compat'
      : 'entitlement',
  };
}

export async function authenticateOpaqueAccessToken(
  provider: OauthProvider,
  presented: string,
  resource: string,
  resolvePerson: (authUserId: string) => Promise<PersonResolution>,
  resolveJournal: (personId: string) => Promise<JournalResolution>,
): Promise<MemberContext> {
  if (!presented || looksLikeSupabaseCredential(presented)) {
    throw new MemberResourceError('invalid_token');
  }
  let token: OauthAccessToken | undefined;
  try {
    token = await provider.AccessToken.find(presented);
  } catch {
    throw new MemberResourceError('invalid_token');
  }
  return memberContextFromAccessToken(token, resource, resolvePerson, resolveJournal);
}
