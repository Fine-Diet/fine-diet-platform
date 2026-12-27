import type { MediaAsset } from '@/lib/mediaAssetsTypes';

export function assetFolder(asset: MediaAsset) {
  return asset.path.split('/').slice(0, -1).join('/');
}

export function AssetFolderFilter({
  assets,
  value,
  onChange,
  suggested,
}: {
  assets: MediaAsset[];
  value: string;
  onChange: (folder: string) => void;
  suggested?: string;
}) {
  const folders = Array.from(
    new Set([suggested, value, ...assets.map(assetFolder)].filter(Boolean)),
  ).sort();
  return (
    <label className="block min-w-0 text-sm">
      Browse folder
      <select
        className="block w-full border rounded-md p-2 bg-white text-gray-900"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">All folders</option>
        {folders.map((folder) => (
          <option key={folder} value={folder}>
            {folder}
          </option>
        ))}
      </select>
    </label>
  );
}
