/**
 * Admin Page: Media Assets Library
 * 
 * Upload, browse, and manage media assets (images) stored in Supabase Storage.
 * Requires admin or editor role.
 */

import { GetServerSideProps } from 'next';
import Head from 'next/head';
import Link from 'next/link';
import { useState, useEffect, useRef } from 'react';
import { getCurrentUserWithRoleFromSSR, AuthenticatedUser } from '@/lib/authServer';
import type { MediaAsset } from '@/lib/mediaAssetsTypes';

import { AssetFolderFilter, assetFolder } from '@/components/admin/AssetFolderFilter';

interface AssetsPageProps {
  user: AuthenticatedUser;
}

export default function AssetsPage({ user }: AssetsPageProps) {
  const [trash,setTrash]=useState(false);
  const [working,setWorking]=useState(false);
  const [notice,setNotice]=useState('');
  const requestId=useRef(0);
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [folderFilter, setFolderFilter] = useState('');
  const visibleAssets = assets.filter(asset => !folderFilter || assetFolder(asset) === folderFilter);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedAsset, setSelectedAsset] = useState<MediaAsset | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [altText, setAltText] = useState('');
  const [savingAltText, setSavingAltText] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = useState(false);

  // Fetch assets
  const fetchAssets = async (search: string = '') => {
    const request=++requestId.current;
    try {
      setLoading(true);
      setError(null);
      const query='?'+new URLSearchParams({search,...(trash?{trash:'1'}:{})}).toString();
      const response = await fetch(`/api/admin/assets${query}`);
      const data = await response.json();

      if(request!==requestId.current)return;
      if (data.success && data.assets) {
        setAssets(data.assets);
      } else {
        setError(data.error || 'Failed to load assets');
      }
    } catch (err) {
      if(request===requestId.current)setError(err instanceof Error ? err.message : 'Failed to load assets');
    } finally {
      if(request===requestId.current)setLoading(false);
    }
  };

  useEffect(() => {
    fetchAssets(searchTerm);
  }, [searchTerm,trash]);

  // Handle file upload
  const handleFileUpload = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      setUploadError('Only image files are supported');
      return;
    }

    setUploading(true);
    setUploadError(null);

    try {
      // Convert file to base64
      const reader = new FileReader();
      reader.onloadend = async () => {
        try {
          const base64Data = reader.result as string;
          
          // Keep new uploads in the selected library folder.
          const folder = folderFilter || 'misc';

          const response = await fetch('/api/admin/assets/upload', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              file: base64Data,
              filename: file.name,
              folder,
            }),
          });

          const data = await response.json();

          if (data.success && data.asset) {
            // Refresh asset list
            await fetchAssets(searchTerm);
            setUploadError(null);
          } else {
            setUploadError(data.error || 'Upload failed');
          }
        } catch (err) {
          setUploadError(err instanceof Error ? err.message : 'Upload failed');
        } finally {
          setUploading(false);
        }
      };
      reader.onerror = () => {
        setUploadError('Failed to read file');
        setUploading(false);
      };
      reader.readAsDataURL(file);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed');
      setUploading(false);
    }
  };

  // Handle file input change
  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      handleFileUpload(file);
    }
    // Reset input
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  // Handle drag and drop
  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleFileUpload(file);
    }
  };

  // Handle asset selection
  const handleAssetClick = async (asset: MediaAsset) => {
    setSelectedAsset(asset);
    setAltText(asset.alt_text || '');
  };

  // Handle close preview
  const handleClosePreview = () => {
    setSelectedAsset(null);
    setAltText('');
  };

  // Copy URL to clipboard
  const handleCopyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      // Could show a toast notification here
    } catch (err) {
      console.error('Failed to copy URL:', err);
    }
  };

  // Save alt text
  const handleSaveAltText = async () => {
    if (!selectedAsset) return;

    setSavingAltText(true);
    try {
      const response = await fetch(`/api/admin/assets/${selectedAsset.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          alt_text: altText || null,
        }),
      });

      const data = await response.json();

      if (data.success && data.asset) {
        setSelectedAsset(data.asset);
        // Refresh asset list
        await fetchAssets(searchTerm);
      }
    } catch (err) {
      console.error('Failed to save alt text:', err);
    } finally {
      setSavingAltText(false);
    }
  };

  async function changeAsset(action:'trash'|'restore'|'purge'){
    if(!selectedAsset||user.role!=='admin'||working)return;
    if(action==='trash'&&!confirm('Move this image to Trash for 30 days? Existing uses keep working.'))return;
    if(action==='purge'&&!confirm('Permanently delete this image? This cannot be undone. Previously delivered emails or external links could break.'))return;
    setWorking(true);setNotice('');setError(null);
    try{
      const r=await fetch('/api/admin/assets/'+selectedAsset.id,action==='trash'?{method:'DELETE'}:{
        method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,confirm:true})});
      const data=await r.json();
      if(!r.ok||!data.success)throw new Error(data.error||'Unable to update image');
      handleClosePreview();
      await fetchAssets(searchTerm);
      setNotice(action==='trash'?'Image moved to Trash.':action==='restore'?'Image restored.':'Image permanently deleted.');
    }catch(err){setError(err instanceof Error?err.message:'Unable to update image')}
    finally{setWorking(false)}
  }
  async function emptyTrash(){
    if(working||user.role!=='admin')return;
    setWorking(true);setNotice('');setError(null);
    try{
      const r=await fetch('/api/admin/assets?trash=1',{cache:'no-store'});
      const result=await r.json();
      if(!r.ok||!result.success)throw new Error('Unable to load Trash');
      const all=result.assets as MediaAsset[];
      if(!all.length){setNotice('Trash is empty.');return}
      if(!confirm('Permanently delete '+all.length+' image(s) from all Trash folders? Saved content references are protected. External links and old inbox images may break. This cannot be undone.'))return;
      let deleted=0,retained=0;
      for(const asset of all){
        try{
          const response=await fetch('/api/admin/assets/'+asset.id,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'purge',confirm:true})});
          if(response.ok&&(await response.json()).success)deleted++;else retained++;
        }catch{retained++}
        setNotice('Deleted '+deleted+' · retained '+retained+' · '+(all.length-deleted-retained)+' remaining');
      }
      await fetchAssets(searchTerm);
      setNotice(deleted+' permanently deleted. '+retained+' retained because they are in use or deletion could not be confirmed.');
    }catch(err){setError(err instanceof Error?err.message:'Could not empty Trash')}
    finally{setWorking(false)}
  }

  // Format file size
  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <>
      <Head>
        <title>Media Assets • Fine Diet Admin</title>
      </Head>
      <div className="bg-gray-100 pb-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
          {/* Header */}
          <div className="mb-8">
            <Link
              href="/admin"
              className="text-sm text-gray-600 hover:text-gray-900 mb-4 inline-block"
            >
              ← Back to Admin Dashboard
            </Link>
            <div className="flex items-center justify-between">
              <div>
                <h1 className="text-4xl font-bold text-gray-900 mb-2">Media Assets</h1>
                <p className="text-lg text-gray-600">
                  Upload and manage images for use across the site
                </p>
              </div>
            </div>
          </div>

          {user.role==='admin'&&<div className="mb-6 flex flex-wrap items-center gap-3">
            {['Library','Trash'].map((label,i)=><button key={label} disabled={working||uploading} aria-pressed={trash===!!i}
              className={'rounded-lg border px-4 py-2 '+(trash===!!i?'bg-gray-900 text-white':'bg-white text-gray-700')}
              onClick={()=>{if(trash===!!i)return;requestId.current++;setAssets([]);setFolderFilter('');setSearchTerm('');setNotice('');setSelectedAsset(null);setTrash(!!i)}}>{label}</button>)}
            {trash&&<button disabled={working||loading} onClick={emptyTrash} className="ml-auto rounded-lg border border-red-200 bg-white px-4 py-2 text-red-700 disabled:opacity-50">{working?'Working…':'Empty Trash'}</button>}
          </div>}
          {trash&&<p className="mb-5 text-sm text-gray-700">Images stay in Trash for 30 days. Restore them anytime before permanent deletion begins. Images referenced by saved content or revision history are retained. Existing URLs remain public until deleted.</p>}
          {notice&&<p role="status" className="mb-4 rounded-lg bg-green-50 p-3 text-sm text-green-900">{notice}</p>}
          {/* Error Message */}
          {error && (
            <div className="mb-4 p-4 bg-red-50 border border-red-200 rounded-lg">
              <p className="text-sm text-red-800">{error}</p>
            </div>
          )}

          <div className="mb-4 max-w-lg">
            <AssetFolderFilter assets={assets} value={folderFilter} onChange={setFolderFilter} />
            {!trash&&<p className="mt-1 text-sm break-all">Upload to {folderFilter || 'misc'} · public URLs</p>}
          </div>
          {/* Upload Area */}
          {!trash&&<div
            className={`mb-6 border-2 border-dashed rounded-lg p-8 text-center transition-colors ${
              dragActive
                ? 'border-blue-500 bg-blue-50'
                : 'border-gray-300 bg-white hover:border-gray-400'
            }`}
            onDragEnter={handleDrag}
            onDragLeave={handleDrag}
            onDragOver={handleDrag}
            onDrop={handleDrop}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileInputChange}
              className="hidden"
              disabled={uploading}
            />
            {uploading ? (
              <div>
                <p className="text-gray-600">Uploading...</p>
              </div>
            ) : (
              <div>
                <p className="text-gray-600 mb-2">
                  Drag and drop an image here, or{' '}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="text-blue-600 hover:text-blue-800 underline"
                  >
                    browse files
                  </button>
                </p>
                <p className="text-xs text-gray-500">PNG, JPG, GIF up to 10MB</p>
              </div>
            )}
            {uploadError && (
              <div className="mt-4 p-3 bg-red-50 border border-red-200 rounded">
                <p className="text-sm text-red-800">{uploadError}</p>
              </div>
            )}
          </div>}

          {/* Search */}
          <div className="mb-6">
            <input
              type="text"
              placeholder="Search by filename..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full max-w-md px-4 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {/* Assets Grid */}
          {loading ? (
            <div className="text-center py-12">
              <p className="text-gray-600">Loading assets...</p>
            </div>
          ) : visibleAssets.length === 0 ? (
            <div className="text-center py-12 bg-white rounded-lg border border-gray-200">
              <p className="text-gray-600">{trash?'No matching images in Trash.':'No assets found. Upload an image to get started.'}</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
              {visibleAssets.map((asset) => (
                <button
                  key={asset.id}
                  onClick={() => handleAssetClick(asset)}
                  className="group relative aspect-square bg-gray-200 rounded-lg overflow-hidden hover:ring-2 hover:ring-blue-500 transition-all"
                >
                  <img
                    src={asset.public_url}
                    alt={asset.alt_text || asset.filename}
                    className="w-full h-full object-cover"
                  />
                  {trash&&asset.trashed_at&&<span className="absolute bottom-1 left-1 rounded bg-white/90 px-1.5 py-1 text-xs">{asset.purge_started_at?'Deletion pending':Math.max(0,Math.ceil((Date.parse(asset.trashed_at)+30*86400000-Date.now())/86400000))+' days left'}</span>}
                  <div className="absolute inset-0 bg-black bg-opacity-0 group-hover:bg-opacity-30 transition-opacity flex items-center justify-center">
                    <p className="text-white text-xs opacity-0 group-hover:opacity-100 px-2 text-center truncate w-full">
                      {asset.filename}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          )}

          {/* Preview Panel */}
          {selectedAsset && (
            <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
              <div className="bg-white rounded-lg max-w-4xl w-full max-h-[90vh] overflow-auto">
                <div className="p-6">
                  {/* Header */}
                  <div className="flex items-center justify-between mb-4">
                    <h2 className="text-2xl font-bold text-gray-900">Asset Preview</h2>
                    <button
                      onClick={handleClosePreview}
                      className="text-gray-400 hover:text-gray-600"
                    >
                      <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>

                  {/* Preview Image */}
                  <div className="mb-6 flex justify-center bg-gray-100 rounded-lg p-4">
                    <img
                      src={selectedAsset.public_url}
                      alt={selectedAsset.alt_text || selectedAsset.filename}
                      className="max-w-full max-h-96 object-contain"
                    />
                  </div>

                  {/* Metadata */}
                  <div className="space-y-4">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Filename
                      </label>
                      <p className="text-sm text-gray-900">{selectedAsset.filename}</p>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          Dimensions
                        </label>
                        <p className="text-sm text-gray-900">
                          {selectedAsset.width && selectedAsset.height
                            ? `${selectedAsset.width} × ${selectedAsset.height}`
                            : 'Unknown'}
                        </p>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">
                          File Size
                        </label>
                        <p className="text-sm text-gray-900">{formatFileSize(selectedAsset.size_bytes)}</p>
                      </div>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Public URL
                      </label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={selectedAsset.public_url}
                          readOnly
                          className="flex-1 px-3 py-2 border border-gray-300 rounded-md bg-gray-50 text-gray-900 text-sm"
                        />
                        <button
                          onClick={() => handleCopyUrl(selectedAsset.public_url)}
                          className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 text-sm"
                        >
                          Copy URL
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block text-sm font-medium text-gray-700 mb-1">
                        Alt Text
                      </label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={altText}
                          onChange={(e) => setAltText(e.target.value)}
                          placeholder="Describe the image for accessibility..."
                          className="flex-1 px-3 py-2 border border-gray-300 rounded-md bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                        <button
                          onClick={handleSaveAltText}
                          disabled={savingAltText||working||!!selectedAsset.trashed_at}
                          className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:opacity-50 text-sm"
                        >
                          {savingAltText ? 'Saving...' : 'Save'}
                        </button>
                      </div>
                    </div>

                    {error&&<p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
                    {selectedAsset.trashed_at&&<p className="text-sm">Eligible for deletion on {new Date(Date.parse(selectedAsset.trashed_at)+30*86400000).toLocaleDateString()}. {selectedAsset.purge_started_at?'Permanent deletion started. Restore is unavailable.':''}</p>}
                    {/* Trash controls */}
                    {user.role === 'admin' && (
                      <div className="pt-4 border-t border-gray-200">
                        {selectedAsset.trashed_at?<div className="flex flex-wrap gap-3">
                          <button disabled={working||!!selectedAsset.purge_started_at} onClick={()=>changeAsset('restore')} className="rounded-md bg-gray-900 px-4 py-2 text-sm text-white disabled:opacity-50">Restore</button>
                          <button disabled={working} onClick={()=>changeAsset('purge')} className="rounded-md border border-red-200 px-4 py-2 text-sm text-red-700 disabled:opacity-50">Delete permanently</button>
                        </div>:<button disabled={working} onClick={()=>changeAsset('trash')} className="rounded-md border border-red-200 px-4 py-2 text-sm text-red-700 disabled:opacity-50">Move to Trash</button>}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export const getServerSideProps: GetServerSideProps<AssetsPageProps> = async (context) => {
  const user = await getCurrentUserWithRoleFromSSR(context);

  if (!user) {
    return {
      redirect: {
        destination: '/login?redirect=/admin/assets',
        permanent: false,
      },
    };
  }

  if (user.role !== 'admin' && user.role !== 'editor') {
    return {
      redirect: {
        destination: '/admin/unauthorized',
        permanent: false,
      },
    };
  }

  return {
    props: {
      user,
    },
  };
};

