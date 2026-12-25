/**
 * What Back up my iPhone's three cards say (src/components/backup/SetupCards.tsx): the folder and
 * the room there, and what's still to do before a backup can start.
 */

/** window.openextract.backupPlace (electron/backupPlace.ts). */
export interface BackupPlace {
  folder: string;
  /** Bytes free on its drive; null when it can't be told. */
  freeBytes: number | null;
  /** The last backup's folder when it can't be reached now, so `folder` isn't it. */
  away?: string;
}

/** "248 GB": in the GB Finder and the iPhone's own Storage screen use (python/device_backup.py, _gb). */
export function gigabytes(bytes: number): string {
  const gb = bytes / 1e9;
  if (gb >= 1000) return `${(gb / 1000).toFixed(1).replace(/\.0$/, '')} TB`;
  return gb >= 10 ? `${Math.round(gb)} GB` : `${gb.toFixed(1).replace(/\.0$/, '')} GB`;
}

/** "iPhone Backups", the folder's own name; a whole drive ("E:\", "/") is its path. */
export function folderName(folder: string): string {
  return folder.split(/[\\/]+/).filter(Boolean).pop()?.replace(/^([A-Za-z]):$/, '$1:\\') ?? folder;
}

/**
 * Said when the iPhone holds more than the drive has free. "May": a backup leaves the apps
 * themselves out, and one beside an earlier backup only copies what changed, so it can still fit.
 */
export function roomWarning(freeBytes: number | null | undefined, usedBytes: number | null | undefined): string | null {
  if (freeBytes == null || !usedBytes || freeBytes >= usedBytes) return null;
  return `Your iPhone holds about ${gigabytes(usedBytes)}, and this drive has ${gigabytes(freeBytes)} free, so the backup may not fit. `
    + 'If you have an external drive, connect it and choose a folder on it.';
}

/** The folder shown instead of the last backup's, which is most often on a drive that isn't plugged in. */
export function awayNote(away: string | undefined): string | null {
  return away ? `Your last backup went to ${away}, which isn't there now. To use it again, connect that drive and choose the folder.` : null;
}

export interface SetupState {
  /** The iPhone picked, if it can be backed up now. */
  phoneReady: boolean;
  /** Several iPhones are plugged in and none is picked. */
  choosePhone: boolean;
  /** One is plugged in and waiting for Trust to be tapped on it. */
  waitingForTrust: boolean;
  folder: string;
  /** Encrypt backup is picked, the iPhone has no backup password yet, and none has been typed. */
  needsPassword: boolean;
}

/** What to do next, beside Start Backup; null when it can start. */
export function nextStep(s: SetupState): string | null {
  if (!s.phoneReady) {
    if (s.choosePhone) return 'Choose which iPhone to back up.';
    return s.waitingForTrust ? 'Tap Trust on your iPhone to go on.' : 'Connect your iPhone to go on.';
  }
  if (!s.folder) return 'Choose where to save the backup.';
  if (s.needsPassword) return 'Type a password for the backup.';
  return null;
}
