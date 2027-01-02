/**
 * The folder Save everything makes (src/lib/saveEverything.ts), and the page in it to start from.
 *
 * The page is written when the folder is made and again after each kind of data, so a save that a
 * full drive, a flat battery or a closed app cut short still says what it holds. That means
 * replacing a file, which the window can otherwise only do to one chosen in the Save dialog: here
 * only this one name, and only in a folder made here since the app was opened.
 */
const fs = require('fs');
const path = require('path');
import { makeNewFolder, replaceFile, UNFINISHED } from './newFile';

export const START_PAGE = 'Start here.html';

export class EverythingFolders {
  /** Each folder made, and the drive it's on. */
  private made = new Map<string, number>();

  /** A new folder called `name` in `parent`, or "name (2)" and so on when that's taken; its path. */
  make(parent: unknown, name: unknown): string {
    if (typeof parent !== 'string' || !parent) throw new Error('Choose a folder to save in.');
    const folder = makeNewFolder(parent, name);
    this.made.set(folder, driveOf(folder));
    return folder;
  }

  /** Write the page to start from in a folder make() made, in place of the one there; its path. */
  writePage(folder: unknown, html: unknown): string {
    if (typeof folder !== 'string' || !this.made.has(folder)) throw new Error("That folder wasn't made by this save.");
    // Where a drive or network folder was mounted there can still be a folder once it's gone, and what's
    // saved then goes on the computer's own drive, out of sight, as if nothing had happened
    if (driveOf(folder) !== this.made.get(folder)) throw new Error(UNFINISHED);
    const page = path.join(folder, START_PAGE);
    replaceFile(page, String(html ?? ''));
    return page;
  }
}

/** The drive a folder is on, as the system numbers them; -1 when the folder isn't there. */
function driveOf(folder: string): number {
  try {
    return fs.statSync(folder).dev;
  } catch {
    return -1;
  }
}
