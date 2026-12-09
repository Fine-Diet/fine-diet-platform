/**
 * Admin-only link to Cloudflare zone analytics.
 * Zone HTTP traffic is not Fine Diet consented measurement.
 */
export const CLOUDFLARE_ZONE_VISITORS_URL =
  'https://dash.cloudflare.com/2688eab1e0c8a847fca8116ac64af01d/myfinediet.com/analytics/visitors';

export const ZONE_TRAFFIC_LABEL = 'Open Cloudflare zone analytics';

export const ZONE_TRAFFIC_NOTE =
  'Cloudflare zone traffic for myfinediet.com is the provider\'s HTTP analytics. Request counts are not visitors. Edge visits are not unique people and are not Fine Diet consented journeys.';
