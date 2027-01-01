import type { CalendarEvent } from '../types/calendar';
import type { TimelineEntry, TimelineEntryType } from '../types/timeline';
import type { Haystack } from './search';

// What the search over everything lists, and in which order, while the backup is still being read: on a big phone that
// goes on for 15 seconds and more. Whatever is on the screen stays where it is, so a click lands on the row it was
// meant for, and what's found later comes in below.

/** A calendar entry among the results. The Timeline hasn't got them. */
export interface EventResult {
  id: string;
  type: 'calendar';
  event: CalendarEvent;
  /** What a search looks through. */
  hay: Haystack;
}
export type Result = TimelineEntry | EventResult;
export type ResultType = Result['type'];

// A kind missing here would be left out of the results
export const ORDER: ResultType[] = ['note', 'calendar', 'message', 'whatsapp', 'voicemail', 'call', 'photo', 'browser'];
/** The kinds a big phone has too much of to read at once. The others come within moments of each other. */
const SLOW: ResultType[] = ['message', 'whatsapp', 'photo'];
/** How many of each kind are listed, before "Show all". */
export const PER_GROUP = 5;
/** How many are listed of one kind on its own. */
const MOST = 100;

export interface ResultGroup {
  type: ResultType;
  /** How many match. */
  count: number;
  /** The first hundred to list, in the order they were found in, but what was found later is below what was there. */
  rows: Result[];
}

/** Whether every kind that takes only a moment is in. They're shown together: one by one, each would push the rest down. */
export function quickKindsIn(loading: Set<TimelineEntryType>): boolean {
  return [...loading].every(type => SLOW.includes(type));
}

/**
 * The groups to list, top to bottom. `found`: everything that matches, each kind in the order to list it. `loading`: the kinds still being
 * read. `before`: the groups on the screen now, which keep their places and their rows.
 */
export function steadyResults(found: Result[], loading: ReadonlySet<ResultType>, before: ResultGroup[] = []): ResultGroup[] {
  const matching = new Map<ResultType, Result[]>();
  for (const e of found) {
    if (!matching.has(e.type)) matching.set(e.type, []);
    matching.get(e.type)!.push(e);
  }
  // Its list isn't full and more of it may come, which would push down whatever is below: that waits
  const growing = (type: ResultType) => loading.has(type) && matching.get(type)!.length <= PER_GROUP;
  const there = before.map(g => g.type).filter(type => matching.has(type));
  const more = ORDER.filter(type => matching.has(type) && !there.includes(type));
  const order = [...there, ...more.filter(type => !growing(type)), ...more.filter(growing)];
  const last = order.findIndex(growing);

  return (last === -1 ? order : order.slice(0, last + 1)).map(type => {
    const all = matching.get(type)!;
    const were = before.find(g => g.type === type)?.rows ?? [];
    const ids = new Set(were.map(e => e.id));
    const still = new Map((were.length > 0 ? all : []).filter(e => ids.has(e.id)).map(e => [e.id, e]));
    const rows = were.flatMap(e => still.get(e.id) ?? []);
    for (const e of all) {
      if (rows.length >= MOST) break;
      if (!ids.has(e.id)) rows.push(e);
    }
    return { type, count: all.length, rows };
  });
}
