import type { NextApiRequest, NextApiResponse } from 'next';
import { requireRoleFromApi } from '@/lib/authServer';
import { attestProductionChargeRuntime, readSigningProof } from '@/lib/admin/productionChargeAttestation';
import { isProductionChargeDeployment } from '@/lib/stripe/verifiedChargeLedger';

export const config = { api: { bodyParser: { sizeLimit: '1kb' } } };

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'private, no-store');
  const { VERCEL_DEPLOYMENT_ID, VERCEL_URL } = process.env;
  if (
    !isProductionChargeDeployment() ||
    !VERCEL_DEPLOYMENT_ID || !/^dpl_[A-Za-z0-9]+$/.test(VERCEL_DEPLOYMENT_ID) ||
    req.headers.host !== VERCEL_URL
  ) return res.status(404).end();

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end();
  }
  if (req.headers.origin !== `https://${VERCEL_URL}`) return res.status(403).end();

  try {
    if (!await requireRoleFromApi(req, res, ['admin'])) return;
    const proof = readSigningProof(req.body, VERCEL_DEPLOYMENT_ID);
    if (!proof) return res.status(400).json({ error: 'Invalid deployment proof' });
    return res.status(200).json(await attestProductionChargeRuntime(proof));
  } catch {
    return res.status(503).json({ error: 'Attestation unavailable' });
  }
}
