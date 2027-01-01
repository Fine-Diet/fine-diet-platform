/**
 * API Route: List Media Assets
 * 
 * Returns a list of all media assets with optional filtering.
 * Requires admin or editor role.
 */

import type { NextApiRequest, NextApiResponse } from 'next';
import { requireRoleFromApi } from '@/lib/authServer';
import type { MediaAsset } from '@/lib/mediaAssetsTypes';

interface ListResponse {
  success: boolean;
  assets?: MediaAsset[];
  error?: string;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ListResponse>
) {
  // Require admin or editor role
  const user = await requireRoleFromApi(req, res, ['admin', 'editor']);
  if (!user) return;

  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  res.setHeader('Cache-Control','private, no-store');
  try {
    const { search, trash } = req.query;
    if(trash==='1'&&user.role!=='admin')return res.status(403).json({success:false,error:'Admin access required'});
    const searchTerm = typeof search === 'string' ? search.trim() : '';

    const { supabaseAdmin } = await import('@/lib/supabaseServerClient');

    let query = supabaseAdmin
      .from('media_assets')
      .select('*')
      .order('created_at', { ascending: false }).order('id',{ascending:true});

    query=trash==='1'?query.not('trashed_at','is',null):query.is('trashed_at',null);

    // Apply search filter if provided
    if (searchTerm) {
      query = query.ilike('filename', `%${searchTerm}%`);
    }

    const assets:MediaAsset[]=[];
    for(let offset=0;;offset+=500){
      const {data,error}=await query.range(offset,offset+499);
      if(error)return res.status(503).json({success:false,error:'Unable to load assets'});
      assets.push(...((data||[]) as MediaAsset[]));
      if(!data||data.length<500)break;
    }

    return res.status(200).json({
      success: true,
      assets: (assets || []) as MediaAsset[],
    });
  } catch (error) {
    console.error('List error:', error);
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Internal server error',
    });
  }
}

