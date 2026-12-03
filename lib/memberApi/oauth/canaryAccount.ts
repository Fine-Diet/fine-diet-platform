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
