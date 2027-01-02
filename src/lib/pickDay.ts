/**
 * The calendar dates are picked in (DayPicker.tsx): its months, its days, and which of them can be
 * picked. Days are 'YYYY-MM-DD' and months 'YYYY-MM', worked out in UTC, where every day is 24
 * hours long, so daylight saving can't skip or repeat one.
 */

/** What the backup has anything from (python/backup_days.py). */
export interface BackupDays {
  /** The years with something in them, in order. */
  years: number[];
  first: string | null;
  last: string | null;
  /** False when something couldn't be read: a year may be missing. */
  complete: boolean;
}

/** The first and last day that can be picked, and the years between them that are offered. */
export interface PickLimits { years: number[]; first: string; last: string }

const DAY_MS = 86_400_000;
const two = (n: number) => String(n).padStart(2, '0');
const utc = (day: string) => Date.parse(`${day}T00:00:00Z`);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };

/** The first iPhone. */
const FIRST_IPHONE = 2007;

/**
 * What the calendar offers. Until the backup's years are known, or when some of it couldn't be read,
 * every year since the first iPhone is there too: a day with something on it is never kept from anyone.
 * `also`: days picked already, which are always in.
 */
export function pickLimits(days: BackupDays | null | undefined, also: string[] = [], now = today()): PickLimits {
  const known = days && days.years.length > 0 && days.first && days.last ? days : null;
  const years = new Set(known?.years ?? []);
  let [first, last] = known ? [known.first!, known.last!] : [`${FIRST_IPHONE}-01-01`, now];
  if (!known || !known.complete) {
    const end = Number((last > now ? last : now).slice(0, 4));
    for (let y = FIRST_IPHONE; y <= end; y++) years.add(y);
    if (first > `${FIRST_IPHONE}-01-01`) first = `${FIRST_IPHONE}-01-01`;
    if (last < now) last = now;
  }
  for (const day of also) {
    if (!day) continue;
    years.add(Number(day.slice(0, 4)));
    if (day < first) first = day;
    if (day > last) last = day;
  }
  return { years: [...years].sort((a, b) => a - b), first, last };
}

export const monthOf = (day: string): string => day.slice(0, 7);

/** A year's twelve months. */
export const monthsOf = (year: number): string[] => Array.from({ length: 12 }, (_, i) => `${String(year).padStart(4, '0')}-${two(i + 1)}`);

/** Whether any of a month's days can be picked. */
export const monthIn = (month: string, { years, first, last }: PickLimits): boolean =>
  years.includes(Number(month.slice(0, 4))) && month >= monthOf(first) && month <= monthOf(last);

export const dayIn = (day: string, limits: PickLimits): boolean => day >= limits.first && day <= limits.last;

/** The month before (-1) or after (1) that has days to pick, past years with nothing; null at the end. */
export function monthBeside(month: string, step: -1 | 1, limits: PickLimits): string | null {
  const months = limits.years.flatMap(monthsOf).filter(m => monthIn(m, limits));
  if (step === 1) return months.find(m => m > month) ?? null;
  return months.filter(m => m < month).pop() ?? null;
}

/** The years as the calendar lists them: newest first, as everywhere in the app, and only those with a month to pick. */
export const yearsListed = (limits: PickLimits): number[] =>
  [...limits.years].reverse().filter(y => monthsOf(y).some(m => monthIn(m, limits)));

/**
 * Where an arrow key goes from a month in that list, where a year's months run as they do in a year, six to a row: Left
 * and Right to the month before and after, so Left of January is December of the year before, which stands below. Up and
 * Down go to the row above or below. Past months that can't be picked; at either end it stays.
 */
export function monthFrom(month: string, key: string, limits: PickLimits): string {
  if (key === 'ArrowLeft' || key === 'ArrowRight') return monthBeside(month, key === 'ArrowLeft' ? -1 : 1, limits) ?? month;
  const by = { ArrowUp: -6, ArrowDown: 6 }[key];
  if (!by) return month;
  const all = yearsListed(limits).flatMap(monthsOf);
  let i = all.indexOf(month) + by;
  while (all[i] && !monthIn(all[i], limits)) i += Math.sign(by);
  return all[i] ?? month;
}

export function addDays(day: string, n: number): string {
  return new Date(utc(day) + n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * A month as the calendar draws it: six weeks of seven, null where the month hasn't begun or is over.
 * Always six, so nothing under it moves from one month to the next. `weekStart`: 0 for Sunday.
 */
export function monthGrid(month: string, weekStart = 0): (string | null)[] {
  const first = `${month}-01`;
  const before = (new Date(utc(first)).getUTCDay() - weekStart + 7) % 7;
  return Array.from({ length: 42 }, (_, i) => {
    const day = addDays(first, i - before);
    return monthOf(day) === month ? day : null;
  });
}

/** The day to start on in a month: one picked in it, or else its first that can be picked. */
export function startingDay(month: string, limits: PickLimits, picked?: string): string | null {
  if (picked && monthOf(picked) === month && dayIn(picked, limits)) return picked;
  return monthGrid(month).find(d => d !== null && dayIn(d, limits)) ?? null;
}

/** Where an arrow key goes from a day: to the nearest day that can be picked that way, or it stays. */
export function dayFrom(day: string, key: string, limits: PickLimits): string {
  const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[key];
  if (by !== undefined) {
    const to = addDays(day, by);
    if (!dayIn(to, limits)) return day;
    if (monthIn(monthOf(to), limits)) return to;
    // Past the years with nothing
    const month = monthBeside(monthOf(to), by > 0 ? 1 : -1, limits);
    const there = month && monthGrid(month).filter((d): d is string => d !== null && dayIn(d, limits));
    return there ? there[by > 0 ? 0 : there.length - 1] : day;
  }
  if (key === 'PageUp' || key === 'PageDown') {
    const month = monthBeside(monthOf(day), key === 'PageUp' ? -1 : 1, limits);
    if (!month) return day;
    const there = monthGrid(month).filter((d): d is string => d !== null && dayIn(d, limits));
    return there.filter(d => d.slice(8) <= day.slice(8)).pop() ?? there[0];
  }
  return day;
}

/** What a picked day makes of the two: a start after the end leaves the end to be picked again. */
export function pickedDates(side: 'from' | 'to', day: string, now: { from: string; to: string }): { from: string; to: string } {
  if (side === 'to') return { from: now.from && day && now.from > day ? '' : now.from, to: day };
  return { from: day, to: now.to && day > now.to ? '' : now.to };
}

/** A whole month ('2026-03') or year ('2026'), from its first day to its last. */
export function wholeOf(period: string): { from: string; to: string } {
  const last = period.length === 4 ? `${period}-12` : period;
  return { from: period.length === 4 ? `${period}-01-01` : `${period}-01`, to: monthGrid(last).filter((d): d is string => d !== null).pop()! };
}

/** The day a week starts on where this computer is: 0 for Sunday. */
export function firstWeekday(language: string = navigator.language): number {
  try {
    const locale = new Intl.Locale(language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 7) % 7;
  } catch {
    return 0;
  }
}

const say = (day: string, how: Intl.DateTimeFormatOptions) => new Date(utc(day)).toLocaleDateString(undefined, { ...how, timeZone: 'UTC' });

/** "March 2026" */
export const monthName = (month: string): string => say(`${month}-01`, { month: 'long', year: 'numeric' });
/** "Mar" */
export const shortMonth = (month: string): string => say(`${month}-01`, { month: 'short' });
/** "Tuesday, March 3, 2026" */
export const dayName = (day: string): string => say(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
/** The seven days' letters, from the first: "Su", "Mo"... */
export function weekdayLetters(weekStart = 0): { short: string; long: string }[] {
  // January 1, 2023 was a Sunday
  return Array.from({ length: 7 }, (_, i) => addDays('2023-01-01', i + weekStart))
    .map(d => ({ short: say(d, { weekday: 'short' }).slice(0, 2), long: say(d, { weekday: 'long' }) }));
}
