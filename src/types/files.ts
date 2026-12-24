/**
 * What the engine's Files calls return (python/files_app.py, over ios-backup-core's
 * FilesExtractor): the files kept in the iPhone's Files app under On My iPhone.
 */

export interface PhoneFile {
  /** What get_file and export_files take as `file_id` / `file_ids`. */
  id: string;
  name: string;
  /** The folder it's in: "" for the top, "Trips/Lisbon" below it. In Recently Deleted, counted from there. */
  folder: string;
  /** Lower case, without the dot; null when the name has none. */
  extension: string | null;
  /** Bytes; null when the backup doesn't say. */
  size: number | null;
  modified: string | null;
  created: string | null;
  /** In the Files app's Recently Deleted. */
  is_deleted: boolean;
}

export interface FilesResult {
  files: PhoneFile[];
  empty_reason?: 'no_files';
  error?: string;
}

/** What export_files returns when it wrote something. */
export interface FilesExportResult {
  status: 'success';
  count: number;
  path: string;
  files: string[];
  /** Listed in the backup, but missing from its folder. */
  missing_from_folder: number;
  unreadable: number;
  /** Couldn't be written where they were going. */
  failed: number;
  /** How many of those saved were in Recently Deleted. */
  recently_deleted: number;
}
