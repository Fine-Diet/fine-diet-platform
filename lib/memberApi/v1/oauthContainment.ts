/**
 * Resource-specific authorization decision for Member MCP.
 *
 * Checked against Supabase Auth OAuth server docs on 2026-11-29
 * (https://supabase.com/docs/guides/auth/oauth-server/oauth-flows):
 * supported scopes are openid, email, profile, and phone. Custom scopes are
 * not supported, and the default token identifies the user rather than a
 * Fine Diet food.read / journal.write grant. Those tokens are the same class
 * of user credential that can call Supabase Data API and existing web APIs.
 *
 * No synthetic project was available here to prove that an issued token is
 * rejected by the Data API, storage, RPC, and existing routes. Until that
 * containment is demonstrated, Member MCP stays fail-closed. A browser session
 * cookie or a normal Supabase user token is not an MCP token.
 */
export interface McpExposureDecision {
  exposed: false;
  reason: 'supabase_oauth_lacks_resource_scopes';
}

export function mcpExposureDecision(): McpExposureDecision {
  return {
    exposed: false,
    reason: 'supabase_oauth_lacks_resource_scopes',
  };
}

export function mcpExternalExposureAllowed(): boolean {
  return mcpExposureDecision().exposed;
}
