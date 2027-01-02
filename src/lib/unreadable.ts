/**
 * Kinds of data that are in the backup and couldn't be read, or only some of which could: their database is
 * damaged, or its file is missing from the backup's folder. "Not in this backup" is never said of them: someone
 * told that about their messages may throw the backup away.
 */

/** The overview's own list of them, as the screens are named (python/stats.py). */
export interface UnreadableOverview {
  unreadable?: string[];
}

/** 'all' when nothing of the kind could be read, so its `count` of 0 isn't a number to show, and 'some' beside what could. */
export function couldntRead(o: UnreadableOverview | null | undefined, kind: string, count: number): 'all' | 'some' | null {
  return !o?.unreadable?.includes(kind) ? null : count > 0 ? 'some' : 'all';
}

export const COULDNT_READ = "Couldn't be read: open it to see why";

/** Beside a number that isn't all of it. Photos are all there without their library, which has their dates and albums. */
export const someUnread = (kind: string): string => (kind === 'photos' ? "Dates and albums couldn't be read" : "Some couldn't be read");
