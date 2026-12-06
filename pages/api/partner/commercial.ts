import type { NextApiRequest, NextApiResponse } from 'next';

import { getCurrentUserWithRoleFromApi } from '@/lib/authServer';
import { commercialPersistence, partnerDesk } from '@/lib/commercial/workspace';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const user = await getCurrentUserWithRoleFromApi(req, res);
  if (!user) return res.status(401).json({ error: 'Unauthorized' });

  const preview = typeof req.query.preview === 'string' ? req.query.preview : null;
  const desk = partnerDesk({
    role: user.role,
    authUserId: user.id,
    previewPartnerId: user.role === 'admin' ? preview : null,
  });
  const persistence = commercialPersistence();
  return res.status(200).json({
    persistence: persistence.durable ? 'local_file' : 'process_fixture',
    productionWrite: false,
    hostedDatabaseWrite: false,
    payoutExecution: 'not_in_this_workspace',
    desk,
  });
}
