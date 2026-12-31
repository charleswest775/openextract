/**
 * What the window keeps of the open backup between screens (pictures, a chat's list of files) is
 * filed under the iPhone and the file's number there. Another backup of the same iPhone can hold
 * something else under the same number, so all of it goes when another backup is opened.
 */
const forget = new Set<() => void>();
let open: string | null = null;

/** `clear` empties a cache of the open backup's. */
export function clearWithBackup(clear: () => void): void {
  forget.add(clear);
}

/** The backup in this folder was opened. The same one again keeps what was read, unless it was `made` again. */
export function backupOpened(folder: string, made?: string | null): void {
  const key = `${folder}\n${made ?? ''}`;
  if (key === open) return;
  open = key;
  forget.forEach(clear => clear());
}
