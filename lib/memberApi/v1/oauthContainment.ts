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
 * cookie-authenticated. A later external client needs a first-party
 * authorization server that mints opaque resource-bound tokens after the
 * existing session. Supabase OAuth tokens are full user-session credentials
 * and are not handed to clients. This file does not select or implement that
 * server. `mcpExternalExposureAllowed` stays false.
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
