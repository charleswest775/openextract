/**
 * "Show in folder" after a save. A saved file is shown picked out in its folder. A saved folder is
 * opened: the system's "show" picks a folder out in the one above it, so after a save of several
 * files it opened the folder above the one they were in (Charles, 2026-12-31, with voicemails).
 */
import * as fs from 'fs';

export interface ShowSavedShell {
  /** Resolves to '' once it's open, else to why not. */
  openPath(path: string): Promise<string>;
  showItemInFolder(path: string): void;
}

export async function showSaved(
  filePath: unknown,
  shell: ShowSavedShell,
  /** Whether opening the path would run something: on a Mac, "Name.app" is a folder. */
  runsCode: (path: string) => boolean,
): Promise<void> {
  if (typeof filePath !== 'string' || !filePath) return;
  let folder = false;
  try {
    folder = fs.statSync(filePath).isDirectory();
  } catch {
    // Moved or deleted since: the system shows what it can
  }
  if (folder && !runsCode(filePath) && (await shell.openPath(filePath)) === '') return;
  shell.showItemInFolder(filePath);
}
