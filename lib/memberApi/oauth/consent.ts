import { getSafeRedirectTarget } from '@/lib/redirectHelpers';

import { isExternalScope, type ExternalScope } from './constants';

const UID = /^[A-Za-z0-9_-]{8,256}$/;

export interface ConsentDecision {
  login: { accountId: string };
  consent: { grantId: string };
}

export function consentReturnPath(uid: string): string {
  if (!UID.test(uid)) return '/member/oauth/consent';
  return `/member/oauth/consent?uid=${encodeURIComponent(uid)}`;
}

/** Sends a signed-out member through the existing login, then back to consent. */
export function loginRedirectForConsent(uid: string): string {
  const target = getSafeRedirectTarget(consentReturnPath(uid), '/member/oauth/consent');
  return `/login?redirect=${encodeURIComponent(target)}`;
}

export function partitionConsentScopes(requested: string[], approved: string[]): {
  approved: ExternalScope[];
  rejected: ExternalScope[];
} {
  const requestedExternal = requested.filter(isExternalScope);
  const uniqueApproved: ExternalScope[] = [];
  for (const scope of approved) {
    if (!isExternalScope(scope) || !requestedExternal.includes(scope) || uniqueApproved.includes(scope)) {
      throw new Error('Approved scopes must be a subset of the requested Member API scopes.');
    }
    uniqueApproved.push(scope);
  }
  if (uniqueApproved.length === 0) {
    throw new Error('At least one Member API scope must be approved.');
  }
  const approvedSet = new Set(uniqueApproved);
  return {
    approved: uniqueApproved,
    rejected: requestedExternal.filter((scope) => !approvedSet.has(scope)),
  };
}

/**
 * The interaction result carries the auth user id only. It has no Supabase
 * access token, refresh token, or person id.
 */
export function consentSubmission(accountId: string, grantId: string): ConsentDecision {
  if (!accountId || accountId.split('.').length === 3) {
    throw new Error('Consent subject must be the auth user id.');
  }
  if (!grantId) throw new Error('Consent requires a grant.');
  return {
    login: { accountId },
    consent: { grantId },
  };
}
