/**
 * The Files screen's wording and small decisions, kept apart from the component
 * so they can be tested: which lists the sidebar has and what's in each, a file's
 * line, what to say when there's nothing to show, and what a save wrote.
 *
 * Recently Deleted holds files deleted on the iPhone that the backup still has;
 * every other list leaves them out, as the Files app does.
 */
import type { FilesExportResult, PhoneFile } from '../types/files';
import { formatDate } from './dates';
import { formatBytes } from './whatsapp';

export const ALL_FILES = 'all';
export const RECENTLY_DELETED = 'deleted';
export type FileListId = typeof ALL_FILES | typeof RECENTLY_DELETED | `folder:${string}`;

export const DELETED_NOTE = 'Deleted in the Files app, but still on the iPhone when this backup was made.';
/** Why something the person expects may not be listed. */
export const NOT_HERE_NOTE = "Files in iCloud Drive aren't kept in iPhone backups. "
  + "Folders that other apps add to On My iPhone aren't shown here yet.";

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export interface FileList {
  id: FileListId;
  label: string;
  /** How deep a folder is: 0 for one at the top. */
  depth: number;
  files: PhoneFile[];
}

export interface FileLists {
  all: FileList;
  folders: FileList[];
  deleted: FileList | null;
}

/** All files, each folder (with what's in the folders inside it), and Recently Deleted when there's anything in it. */
export function fileLists(files: PhoneFile[]): FileLists {
  const kept = files.filter(f => !f.is_deleted);
  const deleted = files.filter(f => f.is_deleted);
  const folders = new Map<string, PhoneFile[]>();
  for (const f of kept) {
    const parts = f.folder ? f.folder.split('/') : [];
    parts.forEach((_, i) => {
      const path = parts.slice(0, i + 1).join('/');
      const inside = folders.get(path);
      if (inside) inside.push(f);
      else folders.set(path, [f]);
    });
  }
  // Compared folder by folder, so what's inside a folder comes right after it
  const paths = [...folders.keys()].map(p => p.split('/')).sort((a, b) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const order = a[i].localeCompare(b[i], undefined, { numeric: true, sensitivity: 'base' }) || (a[i] < b[i] ? -1 : a[i] > b[i] ? 1 : 0);
      if (order) return order;
    }
    return a.length - b.length;
  });
  return {
    all: { id: ALL_FILES, label: 'All files', depth: 0, files: kept },
    folders: paths.map(parts => ({
      id: `folder:${parts.join('/')}`, label: parts[parts.length - 1], depth: parts.length - 1, files: folders.get(parts.join('/'))!,
    })),
    deleted: deleted.length > 0 ? { id: RECENTLY_DELETED, label: 'Recently Deleted', depth: 0, files: deleted } : null,
  };
}

/** "2.4 MB · Changed June 20, 2025 · Trips / Lisbon" */
export function fileLine(f: PhoneFile): string {
  return [
    f.size === 0 ? 'Empty' : formatBytes(f.size),
    f.modified ? `Changed ${formatDate(f.modified)}` : '',
    f.folder.split('/').join(' / '),
  ].filter(Boolean).join(' · ');
}

/** The sizes added up: "14 MB", or '' when none is known. */
export function totalSize(files: PhoneFile[]): string {
  return formatBytes(files.reduce((n, f) => n + (f.size ?? 0), 0));
}

/** What a save says under "Saved …": where the files are, and what couldn't be saved. */
export function filesSaveDetail(result: Partial<FilesExportResult>, one: boolean): string {
  const parts = one ? [] : ['In the same folders as on the iPhone'];
  const deleted = result.recently_deleted ?? 0;
  const gone = result.missing_from_folder ?? 0;
  const unreadable = result.unreadable ?? 0;
  const failed = result.failed ?? 0;
  if (deleted > 0 && deleted < (result.count ?? 0)) parts.push(`${deleted.toLocaleString()} of them from Recently Deleted`);
  if (gone > 0) parts.push(`${count(gone, 'file')} ${gone === 1 ? 'was' : 'were'} missing from the backup's folder`);
  if (unreadable > 0) parts.push(`${count(unreadable, 'file')} couldn't be read from the backup`);
  if (failed > 0) parts.push(`${count(failed, 'file')} couldn't be copied`);
  return parts.join('. ');
}

export function filesSaveProgress(done: number, total: number): string {
  return `Saving ${Math.min(done + 1, total).toLocaleString()} of ${count(total, 'file')}…`;
}

/** The overview numbers for Files; an older engine sends none of them. */
export interface FilesOverview {
  total_files?: number;
  total_deleted_files?: number;
  total_files_bytes?: number;
}

/** Every file the screen lists and a save writes: those in Recently Deleted too. */
export function filesListed(o: FilesOverview | null | undefined): number {
  return (o?.total_files ?? 0) + (o?.total_deleted_files ?? 0);
}

/** The home tile's line. */
export function filesHomeLine(o: FilesOverview): string {
  if (!o.total_files && (o.total_deleted_files ?? 0) > 0) return 'In Recently Deleted';
  const size = formatBytes(o.total_files_bytes);
  return size ? `${size} from On My iPhone` : 'From On My iPhone';
}
