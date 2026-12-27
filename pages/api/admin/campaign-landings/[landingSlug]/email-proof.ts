import type { NextApiRequest, NextApiResponse } from 'next';
import { z } from 'zod';
import { requireRoleFromApi } from '@/lib/authServer';
import { getCampaignEmailsDraft, getCampaignLandingDraft } from '@/lib/campaigns/campaignLandingApi';
import { deliverProof, proofContent, proofConfig, proofRecipientSchema } from '@/lib/campaigns/emailProof';
import { assetUrl } from '@/lib/campaigns/emailDesign';
import { supabaseAdmin } from '@/lib/supabaseServerClient';

const key = z.enum(['E1', 'E2', 'E3', 'A1', 'A2', 'C1', 'C2', 'C3']);
const command = z
  .object({ key, expectedUpdatedAt: z.string().min(1), confirm: z.literal(true), recipient: proofRecipientSchema })
  .strict();

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  const fail = (code: number, error: string) => res.status(code).json({ success: false, error });
  const config = proofConfig();
  if (!config) return fail(404, 'Test delivery unavailable');
  const actor = await requireRoleFromApi(req, res, ['admin', 'editor']);
  if (!actor) return;
  const slug = String(req.query.landingSlug ?? '');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return fail(404, 'Invalid campaign');
  const history = () => supabaseAdmin.from('campaign_email_proofs');
  if (req.method === 'GET') {
    const match = key.safeParse(req.query.key);
    if (!match.success) return fail(400, 'Invalid email');
    const { data, error } = await history()
      .select('created_at,status')
      .eq('landing_slug', slug)
      .eq('message_key', match.data)
      .order('created_at', { ascending: false })
      .limit(5);
    if (error) return fail(503, 'History unavailable');
    return res.status(200).json({ success: true, recipient: config.recipient, canChangeRecipient: actor.role === 'admin', history: data });
  }
  if (req.method !== 'POST') return fail(405, 'Method not allowed');
  if (
    !req.headers.host ||
    req.headers.origin !== 'https://' + req.headers.host ||
    req.headers['content-type']?.split(';')[0] !== 'application/json'
  )
    return fail(403, 'Use the staging editor');
  const input = command.safeParse(req.body);
  if (!input.success)
    return fail(400, 'Confirm a saved message and enter one valid email address. Content overrides are prohibited.');
  if (actor.role !== 'admin' && input.data.recipient !== config.recipient)
    return fail(403, 'Only an admin can change the test recipient.');
  const [landing, sequence] = await Promise.all([
    getCampaignLandingDraft(slug),
    getCampaignEmailsDraft(slug),
  ]);
  if (
    !landing ||
    !sequence ||
    sequence.data.landingSlug !== slug ||
    sequence.data.assessmentSlug !== landing.data.assessmentSlug
  )
    return fail(404, 'Draft unavailable');
  if (sequence.updatedAt !== input.data.expectedUpdatedAt)
    return fail(409, 'Draft changed. Reload before testing.');
  const email = sequence.data.emails.find((e) => e.key === input.data.key);
  const content = email && proofContent(email);
  if (!email?.design || !content) return fail(400, 'Save a complete image design first.');
  const paths = Array.from(
    new Set(email.design.modules.flatMap((m) => ('asset' in m && m.asset ? [m.asset.path] : []))),
  );
  if (paths.length) {
    const { data, error } = await supabaseAdmin
      .from('media_assets')
      .select('path,public_url,mime_type')
      .eq('bucket', 'assets')
      .in('path', paths);
    if (
      error ||
      !data ||
      !paths.every((path) =>
        data.some(
          (a) =>
            a.path === path &&
            a.public_url === assetUrl(path) &&
            /^image\/(jpeg|png|gif)$/.test(a.mime_type),
        ),
      )
    )
      return fail(409, 'A saved asset is unavailable. Select it again.');
  }
  const claim = await history()
    .insert({
      actor_id: actor.id,
      landing_slug: slug,
      message_key: email.key,
      draft_version: sequence.updatedAt,
    })
    .select('id')
    .single();
  if (claim.error?.code === '23505')
    return fail(429, 'A test was just requested. Wait until the next minute.');
  if (claim.error || !claim.data) return fail(503, 'Unable to record test. Nothing was sent.');
  const outcome = await deliverProof(claim.data.id, content, input.data.recipient);
  const recorded = await history().update(outcome).eq('id', claim.data.id).select('id').single();
  if (recorded.error || !recorded.data || outcome.status === 'unknown')
    return fail(502, 'Delivery uncertain. Check your inbox before retrying.');
  if (outcome.status !== 'accepted') return fail(502, 'The provider rejected the test.');
  return res.status(200).json({ success: true });
}
