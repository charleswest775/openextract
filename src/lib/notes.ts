/**
 * How many notes there are, said the same everywhere. Notes in the iPhone's Recently Deleted folder
 * are left out of the number, as the Timeline and Year leave them out and as for voicemails, voice
 * memos and files; the Notes screen still lists them, tagged, and a save takes them and says so
 * (alsoSaved.ts). The main page said 26 notes where the Timeline said 25.
 */

import { formatDate } from './dates';

/** The overview numbers for Notes. */
export interface NotesOverview {
  /** Notes not in Recently Deleted (every note, from an engine that doesn't send the other number). */
  total_notes?: number;
  total_deleted_notes?: number;
}

/** Every note the screen lists and a save writes: those in Recently Deleted too. */
export function notesListed(o: NotesOverview | null | undefined): number {
  return (o?.total_notes ?? 0) + (o?.total_deleted_notes ?? 0);
}

/** The home tile's line, with how long the notes are on average. */
export function notesHomeLine(o: NotesOverview, averageChars: number): string {
  if (!o.total_notes && (o.total_deleted_notes ?? 0) > 0) return 'In Recently Deleted';
  return averageChars > 0 ? `About ${Math.max(1, Math.round(averageChars / 6))} words each` : 'Lists, plans and ideas';
}

/** "Created Apr 19, 2026 · Edited Jun 2, 2026", as a saved note says it; on the same day only when it was created. */
export function noteDates(note: { created: string; modified: string }): string {
  const created = formatDate(note.created), edited = formatDate(note.modified);
  return [created && `Created ${created}`, edited && edited !== created && `Edited ${edited}`].filter(Boolean).join(' · ');
}

/** What a save of several notes says it did: "In one file. 1 of them from Recently Deleted". */
export function notesSaveDetail(files: string, { count = 0, recently_deleted: deleted = 0 }: { count?: number; recently_deleted?: number }): string {
  // Every one from there: a search that found only those, which goes without saying
  return deleted > 0 && deleted < count ? `${files}. ${deleted.toLocaleString()} of them from Recently Deleted` : files;
}
