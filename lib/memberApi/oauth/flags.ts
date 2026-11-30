/**
 * The authorization server is off unless a deployment explicitly enables it.
 * Public Member MCP is not this switch and stays closed.
 */
export function memberOauthEnabled(): boolean {
  return process.env.MEMBER_OAUTH_ENABLED === 'true';
}
