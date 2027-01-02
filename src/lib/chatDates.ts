/**
 * The dates picked on a chat screen (Messages, WhatsApp) under Filter: From and to, each a whole
 * day on this computer's clock, both included. The open chat, the chat list, search, the Media
 * view and every save are asked for the same ones, so a save writes what the screen shows
 * (OE-403: someone wanted two months of a chat and could only save all 11 GB of it).
 *
 * The Save window (ChatSaveDialog) has From and To of its own, which start as Filter's. Five of six
 * people in tests who wanted some dates pressed Save first and looked for them there.
 */
import { daysInOrder, daysSpan, daysWords, localDay } from './dates';
import { pictureWords } from './chatMedia';
import { plural } from './saveData';

/** The engine's date filter: ISO times, both included. A side with no limit is left out. */
export interface DateFilter {
  date_from?: string;
  date_to?: string;
}

/** Which of a chat's messages a save takes, as the engine is asked for them; {} for all of them. */
export interface ChatFilter extends DateFilter {
  /** Only these, which the search on screen found (matchDates.ts), and what was searched for: the saved file says it. */
  message_ids?: number[];
  query?: string;
}

export interface ChatDates {
  /** Goes into an engine call as it is; {} with no dates, so a call without any is unchanged. */
  filter: DateFilter;
  /** The filter for what came after these dates, or null when they have no end. */
  later: DateFilter | null;
  /** "from Jan 1, 2026 to Mar 31, 2026", "on …", "from … on", "up to …"; "" with no dates. */
  words: string;
  /** "Jan 1 to Mar 31, 2026", "Jan 1, 2026", "from Jan 1, 2026 on", "up to Mar 31, 2026": after a count; "" with no dates. */
  span: string;
  /** The same for the same dates, for telling whether they changed. */
  key: string;
}

// While a year is typed, a date field holds 0002, 0020 and 0202 on the way to 2026. Each is a day,
// but no message is that old: the date counts once its year is typed.
const FIRST_YEAR = '1970';
const typed = (day: string) => (day >= FIRST_YEAR ? day : '');

const iso = (d: Date) => d.toISOString().replace('Z', '+00:00');

/** What From and to ('YYYY-MM-DD', or '' for no limit) keep, whichever way round they were picked. */
export function chatDates(from: string, to: string): ChatDates {
  const [first, last] = daysInOrder(typed(from), typed(to));
  const start = localDay(first);
  const next = localDay(last, 1);
  const filter: DateFilter = {};
  if (start) filter.date_from = iso(start);
  // The engine keeps a message at date_to itself, so it's the last microsecond of the day: the
  // next day's first message isn't in
  if (next) filter.date_to = iso(new Date(next.getTime() - 1)).replace('.999', '.999999');
  return {
    filter,
    later: next ? { date_from: iso(next) } : null,
    words: daysWords(first, last),
    span: daysSpan(first, last),
    key: `${first}..${last}`,
  };
}

export const ANY_DATE = chatDates('', '');

/** Whether a message's date is in the filter, as the engine decides it. One with no date is in only when there is no filter. */
export function inDates(date: string | null | undefined, { date_from, date_to }: DateFilter): boolean {
  if (!date_from && !date_to) return true;
  const t = date ? Date.parse(date) : NaN;
  return Number.isFinite(t) && (!date_from || t >= Date.parse(date_from)) && (!date_to || t <= Date.parse(date_to));
}

/** How many the Save window will save, as far as it's known. */
export interface SaveCount {
  /** Messages, or photos and videos; null while they're being counted, or when they couldn't be. */
  count: number | null;
  /** Photos and videos only: how many more were sent that the backup doesn't have. */
  notInBackup?: number;
  /** And how many of them all are videos. */
  videos?: number;
  /** Said when only some of the chats picked have any: "in 2 conversations". */
  inChats?: string;
  /** The messages are the ones a search found, out of this many in those chats. */
  of?: number;
}

/**
 * The Save window's line under From and To: exactly what Save will write, or that there's nothing.
 *   "All 285 messages", "12 messages, Jan 1 to Mar 31, 2026", "No messages from these dates, so nothing to save",
 *   "All 40 photos in 8 conversations"
 * Of a search's matches, out of how many: "10 of 1,324 messages".
 */
export function saveWords({ count, notInBackup = 0, videos, inChats, of }: SaveCount, dates: ChatDates, pictures = false): string {
  const [one, many] = pictures ? pictureWords(videos, (count ?? 0) + notInBackup) : ['message', 'messages'];
  const some = !!dates.words || of !== undefined;
  // "them": the messages the window's title names
  const inThem = pictures && of !== undefined;
  if (count === null) return inThem ? `Only the ${many} in them` : dates.words ? `Only the ${many} ${dates.words}` : `All the ${many}`;
  if (count === 0 && (some || pictures)) {
    if (notInBackup > 0) return notInBackup === 1 ? `This ${one} isn't in this backup` : `None of these ${plural(notInBackup, one, many)} are in this backup`;
    if (inThem) return 'No photos or videos in them, so nothing to save';
    return `No ${pictures ? 'photos or videos' : of === undefined ? many : 'matches'}${dates.words && ' from these dates'}, so nothing to save`;
  }
  const number = of !== undefined && !pictures ? `${count.toLocaleString()} of ${plural(of, one, many)}` : plural(count, one, many);
  return `${!some && count > 1 ? 'All ' : ''}${number}${inChats ? ` ${inChats}` : ''}${dates.span && `, ${dates.span}`}`;
}

/** The same line for calls and page visits: "All 166 calls", "84 calls, Jan 1 to Dec 31, 2025". `whole`: nothing on screen left any out. */
export function listSaveWords(count: number, noun: string, dates: ChatDates, whole: boolean): string {
  if (count === 0) return `No ${noun}s from these dates, so nothing to save`;
  return `${whole && !dates.words && count > 1 ? 'All ' : ''}${plural(count, noun)}${dates.span && `, ${dates.span}`}`;
}

/** "that match “http”", after what a search found: in the Save window's title and once it's saved. */
export function thatMatch(query: string): string {
  const words = Array.from(query.trim());
  return `that match “${words.length > 40 ? `${words.slice(0, 40).join('').trimEnd()}…` : words.join('')}”`;
}
