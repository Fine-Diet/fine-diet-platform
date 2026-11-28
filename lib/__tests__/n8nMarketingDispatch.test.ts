import { emitN8nWebhook } from '../peopleService';
import { getFeatureFlags } from '../config/getConfig';

jest.mock('../supabaseServerClient', () => ({ supabaseAdmin: {} }));
jest.mock('../config/getConfig', () => ({ getFeatureFlags: jest.fn() }));

describe('n8n delivery-time marketing consent preflight', () => {
  const featureFlags = getFeatureFlags as jest.MockedFunction<typeof getFeatureFlags>;
  const originalEnabled = process.env.ENABLE_N8N_WEBHOOK;
  const originalUrl = process.env.N8N_PEOPLE_WEBHOOK_URL;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.ENABLE_N8N_WEBHOOK = 'true';
    process.env.N8N_PEOPLE_WEBHOOK_URL = 'https://n8n.example.invalid/hook';
    featureFlags.mockResolvedValue({ enableN8nWebhook: false } as Awaited<ReturnType<typeof getFeatureFlags>>);
  });

  afterAll(() => {
    if (originalEnabled === undefined) delete process.env.ENABLE_N8N_WEBHOOK;
    else process.env.ENABLE_N8N_WEBHOOK = originalEnabled;
    if (originalUrl === undefined) delete process.env.N8N_PEOPLE_WEBHOOK_URL;
    else process.env.N8N_PEOPLE_WEBHOOK_URL = originalUrl;
  });

  it('runs the latest consent check after configuration and immediately before sending', async () => {
    const order: string[] = [];
    featureFlags.mockImplementation(async () => {
      order.push('configuration');
      return { enableN8nWebhook: false } as Awaited<ReturnType<typeof getFeatureFlags>>;
    });
    const fetch = jest.spyOn(global, 'fetch').mockImplementation(async () => {
      order.push('send');
      return new Response(null, { status: 204 });
    });

    await expect(emitN8nWebhook({ kind: 'waitlist_join' }, {
      beforeSend: async () => { order.push('consent'); return true; },
    })).resolves.toBe(true);

    expect(order).toEqual(['configuration', 'consent', 'send']);
    fetch.mockRestore();
  });

  it('does not send when the delivery-time consent check fails', async () => {
    const fetch = jest.spyOn(global, 'fetch');
    const preflight = jest.fn().mockResolvedValue(false);

    await expect(emitN8nWebhook({ kind: 'waitlist_join' }, { beforeSend: preflight })).resolves.toBe(false);

    expect(preflight).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
});
