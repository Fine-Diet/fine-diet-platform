import type { NextApiRequest, NextApiResponse } from 'next';

import type { AuthenticatedUser } from '@/lib/authServer';
import handler from '@/pages/api/admin/commercial/ad-spend';

const mockRole = jest.fn();
const mockEnabled = jest.fn();
const mockPreview = jest.fn();
const mockStore = jest.fn();

jest.mock('@/lib/authServer', () => ({ requireRoleFromApi: (...args: unknown[]) => mockRole(...args) }));
jest.mock('@/lib/commercial/adSpendStore', () => ({
  adSpendEnabled: () => mockEnabled(),
  previewAdSpend: (...args: unknown[]) => mockPreview(...args),
  storeAdSpend: (...args: unknown[]) => mockStore(...args),
}));

const admin: AuthenticatedUser = { id: 'admin-user', email: null, role: 'admin' };
const preview = { reviewKey: 'a'.repeat(64) };
const rows = [{ campaignId: '456' }];
const body = {
  mode: 'preview',
  platform: 'google',
  accountId: '1234567890',
  exportedAt: '2026-12-09T14:00:00.000Z',
  csv: 'test validated separately',
};

function response() {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn(), setHeader: jest.fn() };
  return res as unknown as NextApiResponse;
}

function request(overrides?: Record<string, unknown>, headers?: Record<string, string>): NextApiRequest {
  return {
    method: 'POST',
    headers: { host: 'myfinediet.com', origin: 'https://myfinediet.com', 'sec-fetch-site': 'same-origin', 'content-type': 'application/json', ...headers },
    body: { ...body, ...overrides },
  } as unknown as NextApiRequest;
}

beforeEach(() => {
  jest.resetAllMocks();
  mockRole.mockResolvedValue(admin);
  mockEnabled.mockReturnValue(true);
  mockPreview.mockReturnValue({ preview, rows });
  mockStore.mockResolvedValue({ duplicate: false, applied: 1, skipped: 0 });
});

test('uses the admin gate before CSV processing', async () => {
  mockRole.mockResolvedValue(null);
  const req = request();
  const res = response();
  await handler(req, res);
  expect(mockRole).toHaveBeenCalledWith(req, res, ['admin']);
  expect(mockPreview).not.toHaveBeenCalled();
  expect(mockStore).not.toHaveBeenCalled();
});

test('cross-origin and disabled imports cannot write', async () => {
  const crossOrigin = response();
  await handler(request(undefined, { origin: 'https://example.test' }), crossOrigin);
  expect(crossOrigin.status).toHaveBeenCalledWith(403);
  mockEnabled.mockReturnValue(false);
  const disabled = response();
  await handler(request(), disabled);
  expect(disabled.status).toHaveBeenCalledWith(503);
  expect(mockStore).not.toHaveBeenCalled();
});

test('previews without writing and revalidates the reviewed data on import', async () => {
  const previewResponse = response();
  await handler(request(), previewResponse);
  expect(previewResponse.json).toHaveBeenCalledWith({ preview });
  expect(mockStore).not.toHaveBeenCalled();
  const mismatch = response();
  await handler(request({ mode: 'import', reviewKey: 'b'.repeat(64) }), mismatch);
  expect(mismatch.status).toHaveBeenCalledWith(409);
  expect(mockStore).not.toHaveBeenCalled();
  const imported = response();
  await handler(request({ mode: 'import', reviewKey: preview.reviewKey }), imported);
  expect(mockStore).toHaveBeenCalledWith(preview, rows, admin.id);
  expect(imported.json).toHaveBeenCalledWith({ preview, result: { duplicate: false, applied: 1, skipped: 0 } });
});
