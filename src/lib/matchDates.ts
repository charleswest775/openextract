/**
 * When a chat's newest match was sent, for the chat list while searching (Messages, WhatsApp).
 * A row used to keep the date of the chat's last message beside "3 matches", and people took it
 * for the day they were looking for.
 */
import type { TimelineEntry } from '../types/timeline';
import { formatDate } from './dates';
import { plural } from './saveData';

/**
 * Each chat's newest match's date. `hitsByChat` has the ids of the messages that match, in the
 * order the chat reads, so the last is the newest; the dates are in the shared index (`entries`),
 * or for a message it couldn't hold, in what the engine found.
 */
export function newestMatchDates(
  hitsByChat: Map<number, number[]>,
  entries: TimelineEntry[],
  type: TimelineEntry['type'],
  found: { message_id: number; date: string | null }[] = [],
): Map<number, string> {
  const chatOf = new Map<number, number>();
  for (const [chatId, ids] of hitsByChat) if (ids.length > 0) chatOf.set(ids[ids.length - 1], chatId);
  const dates = new Map<number, string>();
  const see = (id: number, date: string | null | undefined) => {
    const chatId = chatOf.get(id);
    if (chatId === undefined || !date) return;
    dates.set(chatId, date);
    chatOf.delete(id);
  };
  for (const f of found) see(f.message_id, f.date);
  for (const e of entries) {
    if (chatOf.size === 0) break;
    if (e.type === type) see(Number(e.id.slice(type.length + 1)), e.timestamp);
  }
  return dates;
}

/** A message the search finds: its id, and when it was sent. */
export interface Match { id: number; date: string | null }

/** Every match in each chat (`hitsByChat`) with its date, which the Save window narrows by. Dates as in newestMatchDates. */
export function datedMatches(
  hitsByChat: Map<number, number[]>,
  entries: TimelineEntry[],
  type: TimelineEntry['type'],
  found: { message_id: number; date: string | null }[] = [],
): Map<number, Match[]> {
  const dates = new Map<number, string | null>();
  for (const e of entries) if (e.type === type) dates.set(Number(e.id.slice(type.length + 1)), e.timestamp);
  for (const f of found) dates.set(f.message_id, f.date);
  return new Map([...hitsByChat].map(([chatId, ids]) => [chatId, ids.map(id => ({ id, date: dates.get(id) ?? null }))]));
}

/** What a row says of its matches: "1 match, Mar 4, 2024", "12 matches, newest Mar 4, 2024". */
export function matchWords(count: number, newest: string | undefined): string {
  const matches = plural(count, 'match', 'matches');
  return newest ? `${matches}, ${count > 1 ? 'newest ' : ''}${formatDate(newest)}` : matches;
}
