import { byName, displayName } from './people';

/**
 * What a call is called, the same on every screen: only a call that came in can be missed. One you made that
 * nobody answered is "Outgoing, not answered", as the saves say it (python/calls.py, python/person_export.py),
 * and a search for "outgoing" finds it (search.ts callWords). It was "Missed" in the list of calls, as if the
 * other person had rung, and "Outgoing" in a saved history.
 */
type CallRecord = { direction: string; status: string };

/** Whether it came in and wasn't answered: shown in the error colour. */
export function isMissed(c: CallRecord): boolean {
  return c.status === 'missed' && c.direction !== 'outgoing';
}

/** Whether you made it and it wasn't answered. */
export function isUnanswered(c: CallRecord): boolean {
  return c.status === 'missed' && c.direction === 'outgoing';
}

/** "Missed", "Incoming", "Outgoing" or "Outgoing, not answered". */
export function callKind(c: CallRecord): string {
  if (isMissed(c)) return 'Missed';
  if (c.direction === 'outgoing') return isUnanswered(c) ? 'Outgoing, not answered' : 'Outgoing';
  return c.direction === 'incoming' ? 'Incoming' : 'Unknown';
}

/** What the list of calls can be sorted by: its columns. */
export type CallColumn = 'who' | 'when' | 'long' | 'call' | 'app';
export interface CallSort { by: CallColumn; /** From Z, the newest or the longest. */ down: boolean }

/** As the engine lists them. */
export const NEWEST_FIRST: CallSort = { by: 'when', down: true };

/** A click on a column's heading: the other way when it's sorted by it, and else from A, the newest or the longest. */
export function sortedBy(by: CallColumn, now: CallSort): CallSort {
  return { by, down: by === now.by ? !now.down : by === 'when' || by === 'long' };
}

interface ListedCall extends CallRecord { contact_name: string; address: string; date: string; duration: number; app: string }

/** The calls in that order; those that are the same in it stay as they are, newest first. */
export function sortCalls<T extends ListedCall>(calls: T[], { by, down }: CallSort): T[] {
  if (by === 'when' && down) return calls;
  const compare: Record<CallColumn, (a: T, b: T) => number> = {
    who: (a, b) => byName(displayName(a.contact_name, a.address), displayName(b.contact_name, b.address)),
    when: (a, b) => (a.date ?? '').localeCompare(b.date ?? ''),
    long: (a, b) => a.duration - b.duration,
    call: (a, b) => callKind(a).localeCompare(callKind(b)),
    app: (a, b) => callApp(a).localeCompare(callApp(b)),
  };
  return [...calls].sort((a, b) => (down ? -1 : 1) * compare[by](a, b));
}

/** The app it was made with: the phone itself when the record names none. */
export const callApp = (c: { app: string }): string => c.app || 'Phone';

/** How it went, beside "Incoming" or "Outgoing": "Answered", "Missed" or "Not answered"; '' when the record doesn't say. */
export function callOutcome(c: CallRecord): string {
  return isMissed(c) ? 'Missed' : isUnanswered(c) ? 'Not answered' : c.status === 'answered' ? 'Answered' : '';
}
