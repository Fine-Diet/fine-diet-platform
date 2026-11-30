/**
 * External Member API scopes. These are not copied from the first-party
 * cookie session. `food.write` stays on that cookie session only.
 */
export const EXTERNAL_SCOPES = ['food.read', 'journal.read', 'journal.write'] as const;

export type ExternalScope = (typeof EXTERNAL_SCOPES)[number];

/** Access tokens last minutes. Ten minutes is the implemented default. */
export const ACCESS_TOKEN_TTL_SECONDS = 10 * 60;

/** Refresh tokens rotate on use and can be revoked before this lifetime. */
export const REFRESH_TOKEN_TTL_SECONDS = 14 * 24 * 60 * 60;

export const AUTHORIZATION_CODE_TTL_SECONDS = 60;

export const OAUTH_MOUNT_PATH = '/api/member/oauth';

export function isExternalScope(value: string): value is ExternalScope {
  return (EXTERNAL_SCOPES as readonly string[]).includes(value);
}
