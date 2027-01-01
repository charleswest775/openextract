import { LIBRARY_FOLDERS, type LibraryFolders } from '../../lib/photoFolder';

/** "Put them in", in the Save window of the whole library: one folder, one for each album, or by year and month. */
export default function PhotoFolders({ value, onChange, albums }: {
  value: LibraryFolders;
  onChange: (folders: LibraryFolders) => void;
  /** Whether the backup has albums with photos in them. */
  albums: boolean;
}) {
  const offered = (Object.keys(LIBRARY_FOLDERS) as LibraryFolders[]).filter(f => f !== 'album' || albums);
  return (
    <label className="flex items-center gap-3 text-sm text-text-primary">
      Put them in
      <select
        value={value}
        onChange={e => onChange(e.target.value as LibraryFolders)}
        className="h-9 text-sm bg-surface border border-rule rounded-full px-4"
      >
        {offered.map(f => <option key={f} value={f}>{LIBRARY_FOLDERS[f]}</option>)}
      </select>
    </label>
  );
}
