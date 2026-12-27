import { useState } from 'react';
import type { MediaAsset } from '@/lib/mediaAssetsTypes';

export function EmailSliceUpload({
  folder,
  onUploaded,
  disabled,
}: {
  folder: string;
  onUploaded: (asset: MediaAsset) => void;
  disabled: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function upload(file: File) {
    setError('');
    setBusy(true);
    try {
      if (!/^image\/(png|jpeg|gif)$/.test(file.type) || !/\.(png|jpe?g|gif)$/i.test(file.name))
        throw new Error('Choose a JPG, PNG or GIF file.');
      if (file.size > 3 * 1024 * 1024)
        throw new Error('Optimize this slice to 3 MB or less before uploading.');
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Could not read the file.'));
        reader.onload = () => resolve(String(reader.result));
        reader.readAsDataURL(file);
      });
      const img = new Image();
      img.src = data;
      await img.decode();
      if ([img.naturalWidth, img.naturalHeight].some((n) => n < 2 || n > 30000))
        throw new Error('Each image dimension must be between 2 and 30,000 pixels.');
      const response = await fetch('/api/admin/assets/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder, file: data, filename: file.name }),
      });
      if (response.status === 413) throw new Error('File too large. Export a smaller slice.');
      const result = await response.json();
      if (!response.ok || !result.success || !result.asset)
        throw new Error(result.error || 'Upload failed.');
      onUploaded({ ...result.asset, width: img.naturalWidth, height: img.naturalHeight });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed. Try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-1 border-b p-4 text-sm">
      <label className="block font-medium">
        {busy ? 'Uploading…' : 'Upload new image'}
        <input
          type="file"
          className="block max-w-full py-2"
          disabled={disabled || busy}
          accept="image/jpeg,image/png,image/gif"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void upload(file);
          }}
        />
      </label>
      <p className="break-all">Upload to {folder} · JPG, PNG or GIF up to 3 MB</p>
      <p>Uploads have public URLs, even before saving the draft.</p>
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
