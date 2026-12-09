import type { NextApiRequest, NextApiResponse } from 'next';
import handler from '@/pages/api/assessments/submission';

const getUser = jest.fn();
const single = jest.fn();

jest.mock('@/lib/authServer', () => ({
  getCurrentUserWithRoleFromApi: (...args: unknown[]) => getUser(...args),
}));

jest.mock('@/lib/supabaseServerClient', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        eq: () => ({
          single: () => single(),
        }),
      }),
    }),
  },
}));

const stored = {
  id: '11111111-1111-4111-8111-111111111111',
  primary_avatar: 'steady',
  secondary_avatar: null,
  score_map: { a: 1 },
  normalized_score_map: { a: 1 },
  confidence_score: 1,
  assessment_type: 'gut-check',
  assessment_version: 2,
  session_id: 'fd-same-browser',
  email: 'guest@example.com',
  user_id: 'owner-1',
  metadata: { resultsPackRef: { id: 'pack-1' }, claimToken: 'secret-token' },
};

function run(headers: Record<string, string> = {}) {
  const req = {
    method: 'GET',
    query: { submission_id: stored.id },
    headers,
  } as unknown as NextApiRequest;
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) { this.statusCode = code; return this; },
    json(body: unknown) { this.body = body; return this; },
  };
  return handler(req, res as unknown as NextApiResponse).then(() => res);
}

describe('GET /api/assessments/submission', () => {
  beforeEach(() => {
    getUser.mockReset();
    single.mockReset();
    single.mockResolvedValue({ data: stored, error: null });
  });

  it('denies an unrelated account and does not return the session or claim token', async () => {
    getUser.mockResolvedValue({ id: 'other-account', role: 'user' });
    const res = await run({ 'x-fd-assessment-session': 'fd-other-browser' });
    expect(res.statusCode).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('fd-same-browser');
    expect(JSON.stringify(res.body)).not.toContain('secret-token');
  });

  it('allows the same browser and omits the session id', async () => {
    getUser.mockResolvedValue(null);
    const res = await run({ 'x-fd-assessment-session': 'fd-same-browser' });
    expect(res.statusCode).toBe(200);
    const body = res.body as { success: boolean; data: { session_id?: string; metadata: Record<string, unknown> } };
    expect(body.success).toBe(true);
    expect(body.data.session_id).toBeUndefined();
    expect(body.data.metadata.claimToken).toBeUndefined();
    expect(body.data.metadata.resultsPackRef).toEqual({ id: 'pack-1' });
  });

  it('allows the owning account', async () => {
    getUser.mockResolvedValue({ id: 'owner-1', role: 'user' });
    const res = await run();
    expect(res.statusCode).toBe(200);
    const body = res.body as { data: { user_id: string; session_id: string } };
    expect(body.data.user_id).toBe('owner-1');
    expect(body.data.session_id).toBe('fd-same-browser');
  });
});
