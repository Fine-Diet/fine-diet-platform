import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyEmailToken } from '@/lib/emailLinks';
import { supabaseAdmin } from '@/lib/supabaseServerClient';
import { readBoundedJson } from '@/lib/security/publicAcquisition';

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

const unsubscribeSchema = z.object({
  token: z.string().min(1).max(4096),
  /**
   * 'all' — sets unsubscribe_all_at, disabling all sends for this person.
   * More granular scopes can be added here in the next pass (topic-level).
   */
  scope: z.enum(['all']).default('all'),
});

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

/**
 * POST /api/people/unsubscribe
 *
 * Accepts a signed email-management token and unsubscribes the person.
 *
 * Body: { token: string, scope?: 'all' }
 *
 * On success: updates email_preferences.unsubscribe_all_at and deactivates
 * all email_marketing subscriptions for the person.
 *
 * Used by the /unsubscribe page and can be called programmatically.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await readBoundedJson(request, 8 * 1024);
    if (!body.ok) {
      return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
    }
    const parsed = unsubscribeSchema.safeParse(body.value);

    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request', details: parsed.error.issues },
        { status: 400 },
      );
    }

    const { token } = parsed.data;

    // Verify the signed token
    const result = verifyEmailToken(token);
    if (!result.ok) {
      const status = result.reason === 'expired' ? 410 : 400;
      return NextResponse.json(
        { error: result.reason === 'expired' ? 'This link has expired.' : 'Invalid unsubscribe link.' },
        { status },
      );
    }

    const { personId, email } = result.payload;

    // Confirm the person still exists and the email matches (basic sanity guard)
    const { data: person, error: personError } = await supabaseAdmin
      .from('people')
      .select('id, email')
      .eq('id', personId)
      .maybeSingle();

    if (personError || !person) {
      return NextResponse.json({ error: 'Person not found.' }, { status: 404 });
    }

    if (person.email.toLowerCase() !== email.toLowerCase()) {
      return NextResponse.json({ error: 'Invalid unsubscribe link.' }, { status: 400 });
    }

    const now = new Date().toISOString();

    const { data: unsubscribed, error: unsubscribeError } = await supabaseAdmin.rpc('unsubscribe_person_email', {
      p_person_id: personId,
      p_email: person.email,
      p_unsubscribed_at: now,
    });
    if (unsubscribeError || unsubscribed !== true) {
      console.error('Atomic unsubscribe failed:', unsubscribeError?.message || 'person/email mismatch');
      return NextResponse.json({ error: 'Could not process unsubscribe. Please retry.' }, { status: 500 });
    }

    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (error) {
    console.error('Unsubscribe API error:', error);
    return NextResponse.json({ error: 'Server error' }, { status: 500 });
  }
}
