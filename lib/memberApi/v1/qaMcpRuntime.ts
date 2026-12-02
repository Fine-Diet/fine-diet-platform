import { resolveJournalGrant, resolvePersonIdForAuthUser } from '@/lib/access/effectiveAccess';
import { getMemberOauthRuntime } from '@/lib/memberApi/oauth/runtime';

import type { GatedMcpDependencies } from './gatedMcpTransport';
import { memberApiForRequest } from './runtime';

/** Real verifier and member service. A gate must already be open before this is called. */
export async function memberMcpDependencies(): Promise<GatedMcpDependencies> {
  const runtime = await getMemberOauthRuntime();
  return {
    api: memberApiForRequest(),
    provider: runtime.provider,
    resource: runtime.resource,
    resolvePerson: async (authUserId) => {
      const person = await resolvePersonIdForAuthUser(authUserId);
      return { personId: person.personId, error: Boolean(person.error) };
    },
    resolveJournal: async (personId) => {
      try {
        const grant = await resolveJournalGrant(personId);
        return {
          allowed: grant.allowed,
          grantSource: grant.grantSource === 'legacy_subscription_compat'
            ? 'legacy_subscription_compat' as const
            : 'entitlement' as const,
        };
      } catch {
        return { allowed: false, failed: true };
      }
    },
  };
}

export function qaMcpDependencies(): Promise<GatedMcpDependencies> {
  return memberMcpDependencies();
}
