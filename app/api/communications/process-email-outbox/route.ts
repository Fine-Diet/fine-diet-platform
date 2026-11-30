import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { bearerMatches, isExactDispatchSecret } from '@/lib/canaryDispatchSecret';
import { z } from 'zod';
import {
  processPendingEmailConsentMessages,
  processPendingEmailConfirmationNotifications,
} from '@/lib/communications/communicationService';
import { readBoundedJson } from '@/lib/security/publicAcquisition';
import { dispatchReadyAssessmentResults } from '@/lib/assessmentResultsRunner';
import { supabaseAdmin } from '@/lib/supabaseServerClient';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const projectId = 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I';
const databaseOrigin = 'https://tssvlflebugqhtogqdfs.supabase.co';
const suppressionFixtureId = '262bc690-1764-4f76-8efd-32faf4cee0ab';
const canaryRequest = z.strictObject({ kind: z.enum(['doi', 'welcome']), id: z.uuid() });

function inProduction(): boolean {
  return process.env.VERCEL_ENV === 'production'
    && process.env.VERCEL_PROJECT_ID === projectId
    && process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, '') === databaseOrigin;
}

function authorized(request: NextRequest, secret: string | undefined): boolean {
  if (!secret || secret.length < 16) return false;
  const provided = Buffer.from(request.headers.get('authorization') ?? '');
  const expected = Buffer.from('Bearer ' + secret);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

async function readControl() {
  const { data, error } = await supabaseAdmin.from('fd_email_dispatch_control')
    .select('mode, canary_started_at, canary_expires_at').eq('singleton', true).single();
  if (error || !data) throw new Error('Email dispatch control unavailable');
  return data;
}

function reply(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });
}

function counts(result: { processed: number; sent: number; failed: number; errors: string[] }) {
  return { processed: result.processed, sent: result.sent, failed: result.failed, errors: result.errors.length };
}

export async function GET(request: NextRequest) {
  if (!inProduction()) return reply({ error: 'Not found' }, 404);
  if (!authorized(request, process.env.CRON_SECRET)) return reply({ error: 'Unauthorized' }, 401);
  try {
    if ((await readControl()).mode !== 'live') return reply({ status: 'paused' });
    const doi = counts(await processPendingEmailConsentMessages(1));
    if ((await readControl()).mode !== 'live') return reply({ status: 'paused', doi });
    const welcome = counts(await processPendingEmailConfirmationNotifications(1));
    let assessment;
    try {
      assessment = await dispatchReadyAssessmentResults();
    } catch {
      return reply({ doi, welcome, error: 'Assessment dispatch unavailable' }, 503);
    }
    if (assessment.inactive || assessment.wrongEnv) {
      return reply({ doi, welcome }, doi.errors || welcome.errors ? 503 : 200);
    }
    return reply(
      { doi, welcome, assessment: counts(assessment) },
      doi.errors || welcome.errors || assessment.errors ? 503 : 200,
    );
  } catch {
    return reply({ error: 'Email dispatch unavailable' }, 503);
  }
}

export async function POST(request: NextRequest) {
  if (!inProduction()) return reply({ error: 'Not found' }, 404);
  const dispatchSecret = process.env.EMAIL_CANARY_DISPATCH_SECRET;
  if (!isExactDispatchSecret(dispatchSecret) || !bearerMatches(request.headers.get('authorization'), dispatchSecret)) {
    return reply({ error: 'Unauthorized' }, 401);
  }
  const raw = await readBoundedJson(request, 512);
  const input = canaryRequest.safeParse(raw.ok ? raw.value : undefined);
  if (!input.success) return reply({ error: 'Invalid request' }, 400);
  try {
    const control = await readControl();
    const started = Date.parse(control.canary_started_at ?? '');
    const expires = Date.parse(control.canary_expires_at ?? '');
    const now = Date.now();
    const recipient = process.env.EMAIL_CANARY_RECIPIENT?.trim().toLowerCase();
    if (!recipient || control.mode !== 'canary' || !(started <= now && now < expires)) {
      return reply({ status: 'paused' }, 409);
    }
    const canary = {
      id: input.data.id,
      recipient,
      createdAtOrAfter: new Date(started).toISOString(),
      suppressionOnly: input.data.id === suppressionFixtureId,
    };
    if (canary.suppressionOnly && input.data.kind !== 'welcome') return reply({ error: 'Invalid request' }, 400);
    const result = input.data.kind === 'doi'
      ? await processPendingEmailConsentMessages(1, canary)
      : await processPendingEmailConfirmationNotifications(1, canary);
    return reply(counts(result), result.errors.length ? 503 : result.processed === 1 ? 200 : 409);
  } catch {
    return reply({ error: 'Email dispatch unavailable' }, 503);
  }
}
