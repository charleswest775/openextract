/**
 * The calendar over an open chat (GoToDate.tsx), in Messages and WhatsApp: which days it offers, and
 * which message the chat opens at when there are none from the dates picked.
 *
 * The engine finds them, from the dates alone: nothing between here and there is read. It counts
 * what a chat has from a day on, so that day's first message is the oldest of those, which is the
 * last page of them, however long the chat is.
 */
import { chatDates, type DateFilter } from './chatDates';
import { dayKey } from './dayGroups';
import { addDays, type BackupDays } from './pickDay';

/** As much of a message as says whether it's on screen, and on which day. */
export interface Dated {
  message_id: number;
  date?: string | null;
  is_reaction?: boolean;
}

/** A page of the open chat, as the engine gives it: `offset` counts back from the newest from `dates`; oldest first. */
export type ReadPage = (offset: number, limit: number, dates: DateFilter) => Promise<{ messages: Dated[]; total: number }>;

/** A day's first message, and the day ('YYYY-MM-DD'). */
export interface DayFound { messageId: number; day: string }

/** How many are read at each end. Reactions are read too but not shown, so one may not do. */
const LOOK = 50;

// A reaction is on the message it's for, and a message with no date is on no day
const shown = (messages: Dated[]) => messages.filter(m => !m.is_reaction && dayKey(m.date) !== null);

/** The oldest messages on screen from these dates, a few at most; none when there are none. */
async function oldest(read: ReadPage, dates: DateFilter): Promise<Dated[]> {
  const { total } = await read(0, 0, dates);
  for (let end = total; end > 0; end -= LOOK) {
    const start = Math.max(0, end - LOOK);
    const some = shown((await read(start, end - start, dates)).messages);
    if (some.length > 0) return some;
  }
  return [];
}

/** The newest, the same way. */
async function newest(read: ReadPage, dates: DateFilter): Promise<Dated[]> {
  for (let start = 0, total = 1; start < total; start += LOOK) {
    const page = await read(start, LOOK, dates);
    total = page.total;
    const some = shown(page.messages);
    if (some.length > 0) return some;
  }
  return [];
}

const daysOf = (messages: Dated[]) => messages.map(m => dayKey(m.date)!).sort();

/** The days the calendar offers: from the chat's first message to its last. Null with none. */
export async function chatDays(read: ReadPage): Promise<BackupDays | null> {
  const [start, end] = await Promise.all([oldest(read, {}), newest(read, {})]);
  // WhatsApp's are in the order they arrived, which isn't always the order of their dates
  const [first, last] = [daysOf(start)[0], daysOf(end).pop()];
  if (!first || !last) return null;
  const years: number[] = [];
  for (let y = Number(first.slice(0, 4)); y <= Number(last.slice(0, 4)); y++) years.push(y);
  return { years, first, last, complete: true };
}

const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b));

/**
 * For dates a chat has nothing from: the nearest day that has something, before them or after, by its
 * first message. Null only for a chat with nothing at all.
 */
export async function nearestTo({ from, to }: { from: string; to: string }, read: ReadPage): Promise<DayFound | null> {
  const first = async (dates: DateFilter): Promise<DayFound | null> => {
    const [m] = await oldest(read, dates);
    return m ? { messageId: m.message_id, day: dayKey(m.date)! } : null;
  };
  const { later } = chatDates(from, to);
  const after = later && await first(later);
  const before = from && daysOf(await newest(read, chatDates('', addDays(from, -1)).filter)).pop();
  if (after && (!before || daysApart(after.day, to) <= daysApart(before, from))) return after;
  return before ? first(chatDates(before, before).filter) : null;
}
