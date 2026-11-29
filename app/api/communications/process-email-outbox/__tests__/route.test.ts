import { NextRequest } from 'next/server';
import { GET, POST } from '../route';
import { processPendingEmailConfirmationNotifications, processPendingEmailConsentMessages } from '@/lib/communications/communicationService';
import { dispatchReadyAssessmentResults } from '@/lib/assessmentResultsRunner';
import { supabaseAdmin } from '@/lib/supabaseServerClient';

jest.mock('@/lib/communications/communicationService', () => ({
  processPendingEmailConsentMessages: jest.fn(),
  processPendingEmailConfirmationNotifications: jest.fn(),
}));
jest.mock('@/lib/assessmentResultsRunner', () => ({
  dispatchReadyAssessmentResults: jest.fn(),
}));
jest.mock('@/lib/supabaseServerClient', () => ({
  supabaseAdmin: { from: jest.fn() },
}));

const doi = processPendingEmailConsentMessages as jest.Mock;
const welcome = processPendingEmailConfirmationNotifications as jest.Mock;
const assessment = dispatchReadyAssessmentResults as jest.Mock;

function productionEnv() {
  process.env.VERCEL_ENV = 'production';
  process.env.VERCEL_PROJECT_ID = 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://tssvlflebugqhtogqdfs.supabase.co';
  process.env.CRON_SECRET = 'cron-secret-value';
}

function request(url = 'https://myfinediet.com/api/communications/process-email-outbox') {
  return new NextRequest(url, { headers: { authorization: 'Bearer cron-secret-value' } });
}

describe('email outbox scheduler boundaries', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    productionEnv();
    (supabaseAdmin.from as jest.Mock).mockReturnValue({
      select: () => ({ eq: () => ({ single: async () => ({ data: { mode: 'live', canary_started_at: null, canary_expires_at: null }, error: null }) }) }),
    });
    doi.mockResolvedValue({ processed: 1, sent: 1, failed: 0, errors: [] });
    welcome.mockResolvedValue({ processed: 1, sent: 1, failed: 0, errors: [] });
    assessment.mockResolvedValue({ inactive: true, wrongEnv: false, processed: 0, sent: 0, failed: 0, errors: [] });
  });

  it('does not run DOI, welcome, or assessment dispatch outside production', async () => {
    process.env.VERCEL_ENV = 'preview';
    const response = await GET(request());
    expect(response.status).toBe(404);
    expect(doi).not.toHaveBeenCalled();
    expect(welcome).not.toHaveBeenCalled();
    expect(assessment).not.toHaveBeenCalled();
  });

  it('keeps DOI and welcome ahead of an inactive assessment pass and preserves their response', async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      doi: { processed: 1, sent: 1, failed: 0, errors: 0 },
      welcome: { processed: 1, sent: 1, failed: 0, errors: 0 },
    });
    expect(doi.mock.invocationCallOrder[0]).toBeLessThan(welcome.mock.invocationCallOrder[0]);
    expect(welcome.mock.invocationCallOrder[0]).toBeLessThan(assessment.mock.invocationCallOrder[0]);
  });

  it('reports assessment failure without dropping the DOI and welcome counts', async () => {
    assessment.mockRejectedValue(new Error('control missing'));
    const response = await GET(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      doi: { processed: 1, sent: 1, failed: 0, errors: 0 },
      welcome: { processed: 1, sent: 1, failed: 0, errors: 0 },
      error: 'Assessment dispatch unavailable',
    });
  });

  it('leaves the canary POST limited to DOI and welcome', async () => {
    const response = await POST(new NextRequest('https://myfinediet.com/api/communications/process-email-outbox', {
      method: 'POST',
      headers: { authorization: 'Bearer cron-secret-value', 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'assessment', id: '33333333-3333-4333-8333-333333333333' }),
    }));
    expect(response.status).toBe(401);
    expect(doi).not.toHaveBeenCalled();
    expect(welcome).not.toHaveBeenCalled();
    expect(assessment).not.toHaveBeenCalled();
  });
});
