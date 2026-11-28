import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { verifyEmailConsentToken } from '@/lib/emailConsent';
import { buildUnsubscribeUrl } from '@/lib/emailLinks';
import { EmailPublicOriginError, resolveEmailPublicOrigin } from '@/lib/emailPublicOrigin';
import { buildConsentConfirmedNotification } from '@/lib/serverOwnedEmail';
import { readBoundedJson } from '@/lib/security/publicAcquisition';

export async function POST(request: NextRequest) {
  let siteUrl: string;
  try {
    siteUrl = resolveEmailPublicOrigin();
  } catch (error) {
    if (error instanceof EmailPublicOriginError) {
      return NextResponse.json({ error: 'Secure confirmation is temporarily unavailable.' }, { status: 503 });
    }
    throw error;
  }
  const parsed = await readBoundedJson(request, 8 * 1024);
  const body = parsed.ok ? parsed.value as { token?: unknown } : null;
  if (!body || typeof body.token !== 'string' || body.token.length > 4096) {
    return NextResponse.json({ error: 'Invalid confirmation link.' }, { status: 400 });
  }
  const verified = verifyEmailConsentToken(body.token);
  if (!verified.ok) return NextResponse.json({ error: 'This confirmation link is invalid or expired.' }, { status: 400 });
  const consent = verified.payload;

  const { data: person, error: personError } = await supabaseAdmin.from('people')
    .select('id,email,status')
    .eq('id', consent.personId)
    .maybeSingle();
  if (personError) return NextResponse.json({ error: 'Could not confirm preferences. Please try again.' }, { status: 500 });
  if (!person || person.email.trim().toLowerCase() !== consent.email) {
    return NextResponse.json({ error: 'This confirmation link is invalid or expired.' }, { status: 400 });
  }
  const tokenHash = createHash('sha256').update(body.token).digest('hex');
  const now = new Date().toISOString();
  const confirmation = buildConsentConfirmedNotification({
    personId: person.id,
    email: person.email,
    unsubscribeUrl: buildUnsubscribeUrl(siteUrl, person.id, person.email),
  });
  const { data: outcome, error: confirmError } = await supabaseAdmin.rpc('confirm_email_consent', {
    p_person_id: person.id,
    p_email: person.email,
    p_token_hash: tokenHash,
    // The version is part of the signed consent token. The atomic confirmation
    // RPC stores this alongside the topic snapshot, where the database trigger
    // can bind a sequence to the exact confirmed version.
    p_preferences: { ...consent.preferences, consentVersion: consent.consentVersion },
    p_confirmed_at: now,
    p_notification_payload: confirmation.payload,
    p_webhook_url: confirmation.webhookUrl,
  });
  if (confirmError) {
    return NextResponse.json({ error: 'Could not confirm preferences. Please try again.' }, { status: 500 });
  }
  if (outcome === 'suppressed' || outcome === 'invalid') {
    return NextResponse.json({ error: 'This confirmation link is no longer valid.' }, { status: 409 });
  }
  if (outcome === 'already_confirmed') {
    return NextResponse.json({ ok: true, confirmed: true, replayed: true });
  }
  if (outcome !== 'confirmed') {
    return NextResponse.json({ error: 'Could not confirm preferences. Please try again.' }, { status: 500 });
  }

  return NextResponse.json({ ok: true, confirmed: true });
}
