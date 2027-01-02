import { createHash } from 'crypto';
import { z } from 'zod';
import type { CampaignEmailDraft } from './campaignLandingTypes';
import { renderEmailDesign } from './renderEmailDesign';

// No fallback to RESEND_API_KEY or the campaign sender. Keep the approved default
// recipient independently pinned; only an authorized admin may choose another inbox.
export const proofRecipientSchema = z.string().trim().max(254).email().refine(
  value => !/[\s,;<>]/.test(value), 'Enter one email address',
);
export function proofConfig() {
  const recipient = process.env.CAMPAIGN_PROOF_RECIPIENT;
  const token = process.env.CAMPAIGN_PROOF_RESEND_KEY;
  const staging =
    process.env.VERCEL_ENV === 'preview' &&
    process.env.VERCEL_PROJECT_ID === 'prj_rMGC2Hzptg0LiY6uQkTFFJqrIXBt' &&
    process.env.NEXT_PUBLIC_SUPABASE_URL === 'https://kifelefcrypszqmelokc.supabase.co' &&
    process.env.CAMPAIGN_PUBLISH_ENABLED === 'false' &&
    process.env.CAMPAIGN_PUBLIC_LANDING_ENABLED === 'false';
  const held = (value: string | undefined) => value === undefined || value === 'false';
  const production =
    process.env.VERCEL_ENV === 'production' &&
    process.env.VERCEL_PROJECT_ID === 'prj_vYpQqPixU3IFA2ko9uR0HmVJI84I' &&
    process.env.NEXT_PUBLIC_SUPABASE_URL === 'https://tssvlflebugqhtogqdfs.supabase.co' &&
    process.env.CAMPAIGN_PROOF_PRODUCTION_ENABLED === 'true' &&
    held(process.env.CAMPAIGN_PUBLISH_ENABLED) &&
    held(process.env.CAMPAIGN_PUBLIC_LANDING_ENABLED);
  if (
    !(staging || production) ||
    !token ||
    !recipient ||
    createHash('sha256').update(recipient).digest('hex') !==
      '002d715bd2875a8c9c7bd299efe4b4438625eefcc003a14a70da77b1d6263f91'
  )
    return null;
  return { recipient, token };
}

export function proofContent(email: CampaignEmailDraft) {
  if (
    !email.design?.modules.length ||
    email.category === 'transactional' ||
    !/^[EAC][123]$/.test(email.key) ||
    !email.subject.trim() ||
    /[\r\n]/.test(email.subject)
  )
    return null;
  const { html, text } = renderEmailDesign(email, false, true);
  return {
    from: 'Fine Diet Preview <preview@email.myfinediet.com>',
    subject: '[TEST] ' + email.subject.trim(),
    html,
    text,
  };
}

export async function deliverProof(
  id: string,
  content: NonNullable<ReturnType<typeof proofContent>>,
  recipient: string,
) {
  const config = proofConfig();
  if (!config) throw new Error('Proof delivery disabled');
  const destination = proofRecipientSchema.safeParse(recipient);
  if (!destination.success) return { status: 'rejected', provider_id: null };
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: {
        Authorization: 'Bearer ' + config.token,
        'Content-Type': 'application/json',
        'Idempotency-Key': 'campaign-proof/' + id,
      },
      body: JSON.stringify({
        from: content.from,
        to: [destination.data],
        subject: content.subject,
        html: content.html,
        text: content.text,
      }),
    });
    if (!response.ok)
      return { status: response.status >= 500 ? 'unknown' : 'rejected', provider_id: null };
    const receipt = await response.json();
    if (typeof receipt.id === 'string' && receipt.id)
      return { status: 'accepted', provider_id: receipt.id };
  } catch {
    /* A timeout can follow acceptance. Never retry automatically. */
  }
  return { status: 'unknown', provider_id: null };
}
