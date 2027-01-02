import type { NextApiRequest, NextApiResponse } from 'next';
import { z } from 'zod';
import { requireRoleFromApi } from '@/lib/authServer';
import { designerEnabled,sourceFor,readVersion } from '@/lib/campaigns/hybridServer';
import { isService,proofReady,designAssets } from '@/lib/campaigns/hybrid';
import { renderHybrid } from '@/lib/campaigns/renderHybrid';
import { deliverProof, proofConfig, proofRecipientSchema } from '@/lib/campaigns/emailProof';
import { assetUrl } from '@/lib/campaigns/emailDesign';
import { supabaseAdmin } from '@/lib/supabaseServerClient';

const key = z.literal('V2');
const command = z
  .object({ key, expectedUpdatedAt: z.string().min(1), confirm: z.literal(true), recipient: proofRecipientSchema })
  .strict();

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  const fail = (code: number, error: string) => res.status(code).json({ success: false, error });
  const config = proofConfig();
  if (!designerEnabled() || !config) return fail(404, 'Test delivery unavailable');
  const actor = await requireRoleFromApi(req, res, ['admin', 'editor']);
  if (!actor) return;
  const scope=String(req.query.scope||'');
  if(isService(scope)||!await sourceFor(scope))return fail(404,'Draft unavailable');
  // Namespaced slug uniquely identifies the V2 draft. The V1 proof ledger
  // requires a message slot even for a standalone campaign.
  const slug='v2:'+scope;
  const slot=scope.split(':')[2]||'E1';
  const history = () => supabaseAdmin.from('campaign_email_proofs');
  if (req.method === 'GET') {
    const match = key.safeParse(req.query.key);
    if (!match.success) return fail(400, 'Invalid email');
    const { data, error } = await history()
      .select('created_at,status')
      .eq('landing_slug', slug)
      .eq('message_key', slot)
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
    return fail(403, 'Use the campaign editor');
  const input = command.safeParse(req.body);
  if (!input.success)
    return fail(400, 'Confirm a saved message and enter one valid email address. Content overrides are prohibited.');
  if (actor.role !== 'admin' && input.data.recipient !== config.recipient)
    return fail(403, 'Only an admin can change the test recipient.');
  const saved=await readVersion(scope);
  if(!saved||saved.savedAt!==input.data.expectedUpdatedAt)return fail(409,'Save and reload before testing.');
  if(!proofReady(saved.design))return fail(400,'Add a subject and visible content before testing.');
  const {html,text}=renderHybrid(saved.design, false, '', {proofLinks:true});
  const content={html,text,subject:'[TEST] '+saved.design.subject,from:'Fine Diet Preview <preview@email.myfinediet.com>'};
  const paths=designAssets(saved.design);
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
      message_key: slot,
      draft_version: saved.savedAt,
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
