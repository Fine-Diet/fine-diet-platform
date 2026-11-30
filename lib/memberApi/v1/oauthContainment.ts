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
 * External Member MCP stays closed. The authorization review (2026-11-29)
 * keeps Supabase Auth as the only login and keeps these first-party routes
 * cookie-authenticated. The first-party authorization server in
 * lib/memberApi/oauth mints opaque resource-bound tokens after that session.
 * It is not mounted on /api/mcp. Supabase OAuth tokens are full user-session
 * credentials and are not handed to clients. `mcpExternalExposureAllowed`
 * stays false, and this route does not publish resource_metadata.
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
