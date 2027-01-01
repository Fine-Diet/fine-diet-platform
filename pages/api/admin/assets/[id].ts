/**
 * API Route: Get, Update, or Delete Media Asset
 * 
 * Handles GET (single asset), PATCH (update metadata), and DELETE operations.
 * Requires admin or editor role (admin only for DELETE).
 */

import type { NextApiRequest, NextApiResponse } from 'next';
import { requireRoleFromApi } from '@/lib/authServer';
import { permanentlyDelete } from '@/lib/assets/trash';
import type { MediaAsset, MediaAssetUpdate } from '@/lib/mediaAssetsTypes';

interface AssetResponse {
  success: boolean;
  asset?: MediaAsset;
  error?: string;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<AssetResponse>
) {
  // Require admin or editor role
  const user = await requireRoleFromApi(req, res, ['admin', 'editor']);
  if (!user) return;

  res.setHeader('Cache-Control','private, no-store');
  const { id } = req.query;
  const assetId = typeof id === 'string' ? id : null;

  if (!assetId) {
    return res.status(400).json({
      success: false,
      error: 'Asset ID is required',
    });
  }

    const { supabaseAdmin } = await import('@/lib/supabaseServerClient');

  try {
    // GET: Fetch single asset
    if (req.method === 'GET') {
      const { data: asset, error } = await supabaseAdmin
        .from('media_assets')
        .select('*')
        .eq('id', assetId)
        .single();

      if (error) {
        if (error.code === 'PGRST116') {
          return res.status(404).json({
            success: false,
            error: 'Asset not found',
          });
        }
        return res.status(500).json({
          success: false,
          error: `Database error: ${error.message}`,
        });
      }

      return res.status(200).json({
        success: true,
        asset: asset as MediaAsset,
      });
    }

    if(req.method==='PATCH'&&['restore','purge'].includes(req.body?.action)){
      if(user.role!=='admin')return res.status(403).json({success:false,error:'Admin access required'});
      if(req.body.action==='restore'){
        const {data,error}=await supabaseAdmin.from('media_assets')
          .update({trashed_at:null,trashed_by:null,purge_checked_at:null})
          .eq('id',assetId).not('trashed_at','is',null).is('purge_started_at',null).select('*').maybeSingle();
        if(error||!data)return res.status(409).json({success:false,error:'Cannot restore this item. A permanent deletion may be underway.'});
        return res.status(200).json({success:true,asset:data as MediaAsset});
      }
      if(req.body.confirm!==true)return res.status(400).json({success:false,error:'Confirm permanent deletion'});
      const result=await permanentlyDelete(assetId,true);
      if(result==='deleted')return res.status(200).json({success:true});
      return res.status(result==='failed'?503:409).json({success:false,error:result==='referenced'
        ?'Image is still referenced by saved content or its history. It will remain in Trash.'
        :result==='failed'?'Deletion could not be confirmed. The item remains in Trash for retry.'
        :'Item is unavailable or another deletion is underway.'});
    }
    // PATCH: Update asset metadata
    if (req.method === 'PATCH') {
      const updates: MediaAssetUpdate = {};
      
      if (req.body.alt_text !== undefined) {
        updates.alt_text = req.body.alt_text || null;
      }
      if (req.body.tags !== undefined) {
        updates.tags = req.body.tags || [];
      }

      const { data: asset, error } = await supabaseAdmin
        .from('media_assets')
        .update(updates)
        .eq('id', assetId)
        .is('trashed_at',null)
        .select()
        .single();

      if (error) {
        return res.status(500).json({
          success: false,
          error: `Database error: ${error.message}`,
        });
      }

      return res.status(200).json({
        success: true,
        asset: asset as MediaAsset,
      });
    }

    // DELETE: Remove asset (admin only)
    if (req.method === 'DELETE') {
      // Require admin role for deletion
      if (user.role !== 'admin') {
        return res.status(403).json({
          success: false,
          error: 'Admin access required for deletion',
        });
      }

      const {data,error}=await supabaseAdmin.from('media_assets')
        .update({trashed_at:new Date().toISOString(),trashed_by:user.id})
        .eq('id',assetId).is('trashed_at',null).select('id').maybeSingle();
      if(error||!data)return res.status(409).json({success:false,error:'Unable to move image to Trash. Reload to check its status.'});
      return res.status(200).json({success:true});
    }

    return res.status(405).json({
      success: false,
      error: 'Method not allowed',
    });
  } catch (error) {
    console.error('Asset operation error:', error);
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Internal server error',
    });
  }
}

