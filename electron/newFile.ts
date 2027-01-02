/**
 * Files the main process writes into a folder the person chose: PDFs, and what the
 * window builds (the Timeline, Contacts). Only a file chosen in the Save dialog, which
 * asks first, is replaced (replaceFile).
 *
 * A file that can't be written whole is removed, never left cut short, and the save
 * says why in the engine's words (python/save_files.py), whichever side wrote it: a
 * full drive is "There isn't enough space to save here…", never "ENOSPC: no space left
 * on device, write" (OE-329).
 */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// python/save_files.py's words, kept the same (scripts/new-file.test.mjs checks)
export const NO_ROOM = "There isn't enough space to save here. Free up some space or choose another folder.";
export const NO_ROOM_FOR_PDF = "There isn't enough space on this computer to make the PDF. Free up some space and try again.";
export const NOT_ALLOWED = "OpenExtract can't save in that folder. Choose another folder.";
export const UNFINISHED = "The save couldn't finish. Check that the drive is still connected, or choose another folder.";

// Node gives Windows' ERROR_DISK_FULL and ERROR_HANDLE_DISK_FULL as ENOSPC too
const NO_ROOM_CODES = new Set(['ENOSPC', 'EDQUOT']);
const NOT_ALLOWED_CODES = new Set(['EACCES', 'EPERM', 'EROFS']);

/**
 * Why a file couldn't be written, in words for people (python/save_files.py write_error).
 * Only the system's own errors are put in other words: one with words for people already
 * ("Choose a folder to save the PDF in.") is passed on as it is.
 */
export function writeError(err: any, noRoom: string = NO_ROOM): any {
  if (typeof err?.code !== 'string' || typeof err?.syscall !== 'string') return err;
  console.warn(`[save] couldn't write a file: ${err.code} (${err.syscall})`);
  if (NO_ROOM_CODES.has(err.code)) return new Error(noRoom);
  if (NOT_ALLOWED_CODES.has(err.code)) return new Error(NOT_ALLOWED);
  return new Error(UNFINISHED);
}

/** Remove a file this save made and couldn't finish. */
function removeUnfinished(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
    // Nothing more to do; the save's own error is what the person sees.
  }
}

// What can't be in a file name: folders, characters Windows refuses, control characters
// and the marks that reverse the direction of text (python/record_document.py's rule).
// eslint-disable-next-line no-control-regex
const FILE_NAME_UNSAFE = /[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g;

/** A file's name from what the window sent: one file name, never a path, never empty. */
export function safeBaseName(name: unknown): string {
  const cleaned = String(name ?? '').replace(FILE_NAME_UNSAFE, ' ').replace(/\s+/g, ' ').trim()
    // A leading dot hides a file on a Mac; Windows drops trailing dots and spaces
    .replace(/^[.\s]+/, '').slice(0, 120).replace(/[.\s]+$/, '');
  if (!cleaned) return 'export';
  // Names Windows keeps for devices, with or without an extension ("CON.pdf")
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|\s|$)/i.test(cleaned) ? `_${cleaned}` : cleaned;
}

/** Whether something has this path, a link to nowhere included. */
function isThere(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * Write `data` to `target`, or to "Mom (2).pdf" and so on when that's taken, and return
 * the path written. The name is claimed as the file is created ('wx'), not looked up
 * beforehand: printing takes minutes, and another save or the person can take it meanwhile.
 */
export function writeNewFile(target: string, data: string | Buffer): string {
  const dir = path.dirname(target);
  const ext = path.extname(target);
  const base = path.basename(target, ext);
  for (let n = 1; ; n++) {
    const file = n === 1 ? target : path.join(dir, `${base} (${n})${ext}`);
    let fd: number;
    try {
      fd = fs.openSync(file, 'wx');
    } catch (err: any) {
      // Windows doesn't always say EEXIST, for a folder of that name for one
      if (err?.code === 'EEXIST' || isThere(file)) continue;
      throw writeError(err);
    }
    try {
      try {
        fs.writeFileSync(fd, data);
      } finally {
        fs.closeSync(fd);
      }
    } catch (err) {
      // No half-written file (a full disk): it's the one just created here, so it's ours
      removeUnfinished(file);
      throw writeError(err);
    }
    return file;
  }
}

/**
 * Make a new folder called `name` in `parent`, or "name (2)" and so on when that's taken, and
 * return its path. Claimed as it's made, as a new file's name is.
 */
export function makeNewFolder(parent: string, name: unknown): string {
  const base = safeBaseName(name);
  for (let n = 1; ; n++) {
    const folder = path.join(parent, n === 1 ? base : `${base} (${n})`);
    try {
      fs.mkdirSync(folder);
      return folder;
    } catch (err: any) {
      if (err?.code === 'EEXIST' || isThere(folder)) continue;
      throw writeError(err);
    }
  }
}

// How long a folder's files may be held by another program (a virus scan, OneDrive) before its
// rename is given up on, as the engine waits for a backup's (python/backup_beside.py). Read each time.
export const RENAME = { waitMs: 20_000, retryMs: 500 };

/**
 * Give the folder `from` its name, `to`, now that what it holds is whole, and return it. Never over
 * something else: that fails, as the PDF beside it already says the name.
 */
export async function nameNewFolder(from: string, to: string): Promise<string> {
  const deadline = Date.now() + RENAME.waitMs;
  for (;;) {
    try {
      // On a Mac and Linux a rename takes the place of an empty folder
      if (isThere(to)) throw new Error(UNFINISHED);
      fs.renameSync(from, to);
      return to;
    } catch (err: any) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(err?.code) || Date.now() >= deadline) throw writeError(err);
      await new Promise(resolve => setTimeout(resolve, RENAME.retryMs));
    }
  }
}

/**
 * Write `data` to `target`, replacing what's there: only for a file chosen in the Save
 * dialog, which asked first, or one this save wrote (everything.ts). It's written beside it and renamed once whole, so a full
 * drive leaves the file that was there as it was, and nothing cut short.
 */
export function replaceFile(target: string, data: string | Buffer): void {
  // A short name, so it fits wherever the file's own name would (python/save_files.py)
  const partial = path.join(path.dirname(target), `${crypto.randomBytes(4).toString('hex')}.partial`);
  try {
    fs.writeFileSync(partial, data, { flag: 'wx' });
    fs.renameSync(partial, target);
  } catch (err) {
    removeUnfinished(partial);
    throw writeError(err);
  }
}
