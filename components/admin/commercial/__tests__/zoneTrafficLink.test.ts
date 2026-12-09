import {
  CLOUDFLARE_ZONE_VISITORS_URL,
  ZONE_TRAFFIC_LABEL,
  ZONE_TRAFFIC_NOTE,
} from '@/components/admin/commercial/zoneTrafficLink';

describe('admin zone traffic link', () => {
  test('points at the verified Cloudflare zone analytics page', () => {
    expect(CLOUDFLARE_ZONE_VISITORS_URL).toBe(
      'https://dash.cloudflare.com/2688eab1e0c8a847fca8116ac64af01d/myfinediet.com/analytics/visitors',
    );
    expect(new URL(CLOUDFLARE_ZONE_VISITORS_URL).protocol).toBe('https:');
  });

  test('does not treat zone request counts as Fine Diet visitors or consented journeys', () => {
    expect(ZONE_TRAFFIC_LABEL).not.toMatch(/visitor/i);
    expect(ZONE_TRAFFIC_NOTE).toMatch(/Request counts are not visitors/);
    expect(ZONE_TRAFFIC_NOTE).toMatch(/not Fine Diet consented journeys/);
    expect(ZONE_TRAFFIC_NOTE).toMatch(/not unique people/);
  });
});
