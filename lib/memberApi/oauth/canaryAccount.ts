/**
 * External Member OAuth and MCP allow one designated account. An empty or
 * mismatched id fails closed. This does not open a route or register a client.
 */
export function canaryAccountAllowed(accountId: string | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const designated = (env.MEMBER_CANARY_AUTH_USER_ID || '').trim();
  if (!designated || designated.length > 128 || /\s/.test(designated)) return false;
  if (!accountId || accountId !== designated) return false;
  return true;
}

/**
 * Journal confirmation stays on the writes flag for the website. With writes
 * unset, only the designated canary can open it. Anyone else, including a
 * signed-out visitor while OAuth is off, gets a closed route.
 */
export function canaryConfirmAccess(
  accountId: string | undefined | null,
  env: NodeJS.ProcessEnv = process.env,
): 'open' | 'login' | 'closed' {
  const writes = env.MEMBER_API_V1_WRITES_ENABLED === 'true';
  if (!accountId) {
    if (writes || env.MEMBER_OAUTH_ENABLED === 'true') return 'login';
    return 'closed';
  }
  if (writes || canaryAccountAllowed(accountId, env)) return 'open';
  return 'closed';
}
