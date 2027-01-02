/**
 * What the window keeps of the open backup between screens (pictures, a chat's list of files) is
 * filed under the iPhone and the file's number there. Another backup of the same iPhone can hold
 * something else under the same number, so all of it goes when another backup is opened.
 */
const forget = new Set<() => void>();
let open: string | null = null;
/** Each iPhone's backup the engine has open: another one of the same iPhone takes its place there. */
const openOf = new Map<string, string>();

/** `clear` empties a cache of the open backup's. */
export function clearWithBackup(clear: () => void): void {
  forget.add(clear);
}

/** The backup in this folder was opened. The same one again keeps what was read, unless it was `made` again. */
export function backupOpened(folder: string, made?: string | null, udid?: string): void {
  const key = `${folder}\n${made ?? ''}`;
  if (udid) openOf.set(udid, key);
  if (key === open) return;
  open = key;
  forget.forEach(clear => clear());
}

/** Which backup of this iPhone is open, to tell whether it's still the one a long save began with. */
export function openBackupOf(udid: string): string | undefined {
  return openOf.get(udid);
}
