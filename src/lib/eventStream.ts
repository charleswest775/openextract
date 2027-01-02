import type { TimelineEntry } from '../types/timeline';
import { formatDate } from './dates';
import { dayKey, UNKNOWN_DAY } from './dayGroups';

/**
 * The Timeline's and People's stream of events, split into days for the
 * sticky date headings. Every day is listed, drawn or not (streamWindow.ts
 * says which cards are drawn), so a heading's count is always the whole day's.
 */
export interface StreamDay {
  /** Unique within the stream: the local calendar day (YYYY-MM-DD), or 'unknown'. */
  key: string;
  /** What the heading says: "Nov 17, 2026", or "Unknown date". */
  label: string;
  /** The day's events: entries[start] up to, not including, entries[end]. */
  start: number;
  end: number;
}

/** The days of a newest-first stream. */
export function streamDays(entries: TimelineEntry[]): StreamDay[] {
  const days: StreamDay[] = [];
  const used = new Map<string, number>();
  let current: StreamDay | null = null;
  let currentDay = '';
  entries.forEach((e, i) => {
    const day = dayKey(e.timestamp) ?? UNKNOWN_DAY;
    if (current && day === currentDay) {
      current.end = i + 1;
      return;
    }
    // A day seen before further up (an out-of-order date) still needs a key of its own
    const n = used.get(day) ?? 0;
    used.set(day, n + 1);
    currentDay = day;
    current = {
      key: n === 0 ? day : `${day}#${n}`,
      label: day === UNKNOWN_DAY ? 'Unknown date' : formatDate(e.timestamp) || 'Unknown date',
      start: i,
      end: i + 1,
    };
    days.push(current);
  });
  return days;
}
