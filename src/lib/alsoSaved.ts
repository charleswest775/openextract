/**
 * Why a save's number is bigger than the one on the backup's main page and on the kind's own screen.
 * Those leave out hidden photos, the holidays and calendars someone subscribed to, and what was
 * deleted on the iPhone; a save of everything has them. Three of five people in tests saw 205 photos
 * and then 210 and weren't sure which to trust, so the bigger number says what's in it.
 */

/** The kinds a save writes more of than the main page counts. The others have one number everywhere. */
export type AlsoKind = 'photos' | 'voicemail' | 'voice_memos' | 'calendar' | 'notes' | 'files';

const WHICH: Record<AlsoKind, string> = {
  photos: 'hidden', voicemail: 'deleted', voice_memos: 'from Recently Deleted', calendar: 'from subscribed calendars',
  notes: 'from Recently Deleted', files: 'from Recently Deleted',
};

/** After a count: ", with 5 hidden", or ", all from Recently Deleted" when that's all there is; '' with none. */
export function alsoWords(kind: string, also: number | undefined, count: number): string {
  const which = WHICH[kind as AlsoKind];
  if (!which || !also || also > count) return '';
  if (also === count) return count === 1 ? `, ${which}` : `, all ${which}`;
  return `, with ${also.toLocaleString()} ${which}`;
}
