/**
 * The dates picked on a chat screen (Messages, WhatsApp) under Filter: From and to, each a whole
 * day on this computer's clock, both included. The open chat, the chat list, search, the Media
 * view and every save are asked for the same ones, so a save writes what the screen shows
 * (OE-403: someone wanted two months of a chat and could only save all 11 GB of it).
 */
import { daysInOrder, daysWords, localDay } from './dates';
import { plural } from './saveData';

/** The engine's date filter: ISO times, both included. A side with no limit is left out. */
export interface DateFilter {
  date_from?: string;
  date_to?: string;
}

export interface ChatDates {
  /** Goes into an engine call as it is; {} with no dates, so a call without any is unchanged. */
  filter: DateFilter;
  /** The filter for what came after these dates, or null when they have no end. */
  later: DateFilter | null;
  /** "from Jan 1, 2026 to Mar 31, 2026", "on …", "from … on", "up to …"; "" with no dates. */
  words: string;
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

/** The Save dialog's line: how many messages it saves (null while they're being counted), and from which dates. */
export function saveWords(messages: number | null, dates: ChatDates): string {
  if (!dates.words) return `${messages === 1 ? '' : 'All '}${plural(messages ?? 0, 'message')}.`;
  return messages === null
    ? `Only the messages ${dates.words}, as shown.`
    : `${plural(messages, 'message')} ${dates.words}, as shown.`;
}
