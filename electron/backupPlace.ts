const fs = require('fs');
const path = require('path');
import { backupFolderState, FOLDER_CHECK_MS, type FolderState } from './recentBackups';

/**
 * Where Back up my iPhone saves unless another folder is chosen, and how much room there is.
 *
 * The screen used to start with no folder, so everyone's first step was a folder window, and most
 * people have no folder in mind. Now it starts on the folder the last backup went to: a second
 * backup beside the first only copies what changed (python/backup_incremental.py), while one in a
 * new place copies everything again. The first time it's "iPhone Backups" in the home folder,
 * rather than in Documents, which OneDrive and iCloud Drive often sync (electron/syncedFolder.ts).
 */

export const BACKUP_FOLDER_NAME = 'iPhone Backups';

export interface SuggestedFolder {
  folder: string;
  /** The last backup's folder when it can't be reached now, most often a drive that isn't plugged in. */
  away?: string;
}

// What the engine leaves in every backup OpenExtract makes (python/backup_status.py, MARKER_FILE).
const MARKER_FILE = 'openextract-backup.json';

type StateOf = (target: string) => Promise<FolderState>;

/**
 * The folder the last backup made here went to: the one remembered, or, for someone who last made
 * one with a version that didn't remember it, the folder around the newest backup on their list
 * that OpenExtract made. One made by Finder or Apple Devices doesn't count: its folder is Apple's.
 */
export async function lastBackupFolder(
  remembered: unknown,
  sessions: unknown,
  stateOf: StateOf = target => backupFolderState(target),
): Promise<string | null> {
  if (typeof remembered === 'string' && remembered) return remembered;
  const dirs = (Array.isArray(sessions) ? sessions : [])
    .map((s: any) => s?.backupDir)
    .filter((dir: unknown): dir is string => typeof dir === 'string' && dir !== '' && path.dirname(dir) !== dir);
  const made = await Promise.all(dirs.map(dir => stateOf(path.join(dir, MARKER_FILE))));
  const newest = dirs.find((_, i) => made[i] === 'here');
  return newest ? path.dirname(newest) : null;
}

export async function suggestedBackupFolder(
  last: string | null,
  home: string,
  stateOf: StateOf = dir => backupFolderState(dir),
): Promise<SuggestedFolder> {
  const usual = path.join(home, BACKUP_FOLDER_NAME);
  if (!last || last === usual) return { folder: usual };
  const state = await stateOf(last);
  if (state === 'here') return { folder: last };
  // 'gone' was deleted, so there's nothing to say; 'unknown' is a drive or network folder that's away.
  return state === 'unknown' ? { folder: usual, away: last } : { folder: usual };
}

/** Bytes free on the drive `folder` is or would be on, or null when it can't be told (or not soon). */
export async function freeBytesAt(folder: string, timeoutMs: number = FOLDER_CHECK_MS): Promise<number | null> {
  const look = async (): Promise<number | null> => {
    for (let at = folder; ;) {
      try {
        const { bavail, bsize } = await fs.promises.statfs(at);
        return bavail * bsize;
      } catch (e: any) {
        // Not made yet: the drive is that of the nearest folder above it.
        const above = path.dirname(at);
        if (e?.code !== 'ENOENT' || above === at) return null;
        at = above;
      }
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); });
  try {
    return await Promise.race([look(), late]);
  } finally {
    clearTimeout(timer);
  }
}
