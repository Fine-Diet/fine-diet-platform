/**
 * Server-side campaign publish activation gate.
 *
 * Publishing stays off unless CAMPAIGN_PUBLISH_ENABLED is exactly "true".
 * Currently deployed environments omit this variable, so the live admin
 * publish route continues to return HTTP 403.
 */

export function isCampaignPublishEnabled(): boolean {
  return process.env.CAMPAIGN_PUBLISH_ENABLED === 'true';
}
