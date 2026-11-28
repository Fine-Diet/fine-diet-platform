import { PAYMENTS_QA_BRANCH, PAYMENTS_QA_PROJECT_ID } from '@/lib/siteOrigin';
import { buildEmailConsentUrl } from '@/lib/emailConsent';
import { buildUnsubscribeUrl } from '@/lib/emailLinks';
import {
  EmailPublicOriginError,
  QA_EMAIL_ORIGIN,
  isQaEmailPreview,
  resolveEmailPublicOrigin,
} from '@/lib/emailPublicOrigin';
import { beginEmailConsent } from '@/lib/emailConsentService';
import { POST as confirmPost } from '@/app/api/people/email-consent/confirm/route';
import { NextRequest } from 'next/server';

jest.mock('@/lib/supabaseServerClient', () => ({
  supabaseAdmin: { rpc: jest.fn(), from: jest.fn() },
}));
jest.mock('@/lib/communications/communicationService', () => ({
  queueCommunicationMessage: jest.fn(),
}));

import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { queueCommunicationMessage } from '@/lib/communications/communicationService';

const QA_ENV = {
  VERCEL_PROJECT_ID: PAYMENTS_QA_PROJECT_ID,
  VERCEL_ENV: 'preview',
  VERCEL_GIT_COMMIT_REF: PAYMENTS_QA_BRANCH,
};

const tracked = [
  'VERCEL_PROJECT_ID',
  'VERCEL_ENV',
  'VERCEL_GIT_COMMIT_REF',
  'EMAIL_PUBLIC_ORIGIN',
  'NEXT_PUBLIC_SITE_URL',
  'EMAIL_MANAGEMENT_SECRET',
] as const;

function saveEnv(): Record<string, string | undefined> {
  return Object.fromEntries(tracked.map((key) => [key, process.env[key]]));
}

function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const key of tracked) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
}

function applyQa(origin?: string): void {
  Object.assign(process.env, QA_ENV);
  if (origin === undefined) delete process.env.EMAIL_PUBLIC_ORIGIN;
  else process.env.EMAIL_PUBLIC_ORIGIN = origin;
}

describe('QA email public origin', () => {
  let saved: Record<string, string | undefined>;

  beforeEach(() => {
    saved = saveEnv();
    jest.clearAllMocks();
  });
  afterEach(() => restoreEnv(saved));

  it('allows the exact QA email origin in QA Preview', () => {
    applyQa(QA_EMAIL_ORIGIN);
    expect(isQaEmailPreview()).toBe(true);
    expect(resolveEmailPublicOrigin()).toBe(QA_EMAIL_ORIGIN);
  });

  it.each([
    ['missing', undefined],
    ['wrong host', 'https://myfinediet.com'],
    ['path', 'https://qa-email.myfinediet.com/email'],
    ['query', 'https://qa-email.myfinediet.com?next=/'],
    ['userinfo', 'https://user:pass@qa-email.myfinediet.com'],
    ['port', 'https://qa-email.myfinediet.com:443'],
  ])('fails closed for %s before a QA send', (_label, origin) => {
    applyQa(origin);
    expect(() => resolveEmailPublicOrigin()).toThrow(EmailPublicOriginError);
  });

  it('preserves the production origin when the QA variable is absent or wrong', () => {
    process.env.VERCEL_ENV = 'production';
    process.env.VERCEL_PROJECT_ID = PAYMENTS_QA_PROJECT_ID;
    process.env.VERCEL_GIT_COMMIT_REF = PAYMENTS_QA_BRANCH;
    process.env.EMAIL_PUBLIC_ORIGIN = 'https://evil.example';
    process.env.NEXT_PUBLIC_SITE_URL = 'https://myfinediet.com';
    expect(isQaEmailPreview()).toBe(false);
    expect(resolveEmailPublicOrigin()).toBe('https://myfinediet.com');
    delete process.env.NEXT_PUBLIC_SITE_URL;
    expect(resolveEmailPublicOrigin()).toBe('https://myfinediet.com');
  });

  it('builds DOI and unsubscribe links on the QA host and not the production host', () => {
    applyQa(QA_EMAIL_ORIGIN);
    process.env.EMAIL_MANAGEMENT_SECRET = 'x'.repeat(32);
    const origin = resolveEmailPublicOrigin();
    const doi = buildEmailConsentUrl(origin, 'doi-token');
    const unsubscribe = buildUnsubscribeUrl(origin, 'person-1', 'person@example.com');
    expect(new URL(doi).host).toBe('qa-email.myfinediet.com');
    expect(new URL(unsubscribe).host).toBe('qa-email.myfinediet.com');
    expect(new URL(doi).host).not.toBe('myfinediet.com');
    expect(new URL(unsubscribe).host).not.toBe('myfinediet.com');
    expect(doi.startsWith(`${QA_EMAIL_ORIGIN}/email/confirm#t=`)).toBe(true);
    expect(unsubscribe.startsWith(`${QA_EMAIL_ORIGIN}/unsubscribe?t=`)).toBe(true);
  });

  it('does not persist or queue DOI when the QA origin is missing', async () => {
    applyQa(undefined);
    await expect(beginEmailConsent({
      personId: 'person-1',
      email: 'person@example.com',
      source: 'footer',
      eventType: 'newsletter_signup',
      preferences: {
        productUpdates: true,
        nutritionInsights: false,
        programOffers: false,
        earlyAccess: false,
      },
    })).rejects.toBeInstanceOf(EmailPublicOriginError);
    expect(supabaseAdmin.rpc).not.toHaveBeenCalled();
    expect(queueCommunicationMessage).not.toHaveBeenCalled();
  });

  it('does not confirm or build a welcome link when the QA origin is missing', async () => {
    applyQa(undefined);
    const response = await confirmPost(new NextRequest('https://qa-email.myfinediet.com/api/people/email-consent/confirm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'not-used' }),
    }));
    expect(response.status).toBe(503);
    expect(supabaseAdmin.rpc).not.toHaveBeenCalled();
    expect(supabaseAdmin.from).not.toHaveBeenCalled();
  });
});
