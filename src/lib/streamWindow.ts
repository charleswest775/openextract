import type { TimelineEntry, TimelineEntryType } from '../types/timeline';
import { groupByDay } from './dayGroups';
import { streamDays, type StreamDay } from './eventStream';

/*
 * Which cards of a long stream are drawn, and how much empty space stands for the rest.
 *
 * Every card kept in the page costs about 200 KB, so a Timeline scrolled through 13,000 events
 * took 2.6 GB, and a phone with 100,000 could never be scrolled to its end. Only the cards near
 * the screen are drawn now (EventStream.tsx, useStreamWindow.ts), between empty blocks as tall as
 * the cards they stand for, so the scroll bar, Page Down, Home and End work on the whole stream.
 *
 * A card's height isn't known until it's drawn, but cards of one shape (a call, a message with
 * files) are all as tall as each other, so one of each is measured. It needn't be exact: the
 * browser keeps what's on screen in place when something above it turns out taller or shorter
 * (scroll anchoring), as it does when a card is opened out.
 */

/** Space under every card, and the overlap of one day on the last (EventStream's pb-1.5 and -mb-1.5). */
export const CARD_GAP = 6;

/**
 * The tallest the stream is made, in pixels. A page element can't pass 16.7 million on a sharp
 * screen (it's cut off there), and slow scrolling gets jerky long before. A longer stream has its
 * empty blocks shortened to fit; the cards themselves are always drawn full size.
 */
export const TALLEST = 6_000_000;

const KINDS: TimelineEntryType[] = ['message', 'whatsapp', 'call', 'photo', 'voicemail', 'note', 'browser'];

/** Cards of the same shape are the same height: the kind, and whether it has the part only some of its kind have. */
export function cardShape(e: TimelineEntry): number {
  const more = e.type === 'call' ? e.contactIdentifier
    : e.message?.attachments?.length || e.whatsapp?.attachments?.length || e.voicemail?.transcript || e.note?.bodyPreview;
  return KINDS.indexOf(e.type) * 2 + (more ? 1 : 0);
}

/** How tall a day's heading and each shape of card are. A shape no one has drawn yet isn't there. */
export interface StreamHeights {
  heading: number;
  cards: Partial<Record<number, number>>;
}

/** What a stream is made of: the Timeline's and People's cards, or a chat's messages. */
export interface StreamOf<T> {
  /** The attribute each drawn card has, with its id. */
  mark: string;
  id(item: T): string;
  days(items: T[]): StreamDay[];
  /** Items with the same number are as tall as each other, once one has been measured. */
  shape(item: T): number;
  /** How tall one is likely to be before its shape has been measured, in a pane this wide. */
  guess(item: T, width: number): number;
  /** Space under each card, and how far a day runs into the next. */
  gap: number;
  /** Each is a shape of its own, so what's drawn is measured again when it changes (a picture that has loaded). */
  each?: boolean;
  /** Older things come in above the first one, which then has to be held in place at the very top too. */
  growsUp?: boolean;
}

/** Before anything is measured. */
export const FIRST_HEIGHTS: StreamHeights = { heading: 45, cards: {} };
const A_CARD = 88;
const A_CARD_WITH_FILES = 168;

/** The Timeline's and People's events. */
export const EVENTS: StreamOf<TimelineEntry> = {
  mark: 'data-entry-id',
  id: e => e.id,
  days: streamDays,
  shape: cardShape,
  guess: e => ([1, 3].includes(cardShape(e)) ? A_CARD_WITH_FILES : A_CARD),
  gap: CARD_GAP,
};

/** As much of a chat's message as says how tall it is. */
interface Said {
  message_id: number;
  date?: string | null;
  text: string | null;
  attachments?: { mime_type?: string | null }[];
}

/**
 * A chat's messages. No two need be as tall as each other, so each is measured when it's drawn, and
 * until then its text says about how many lines it takes.
 */
export const MESSAGES: StreamOf<Said> = {
  mark: 'data-row',
  id: m => String(m.message_id),
  days: messages => {
    let start = 0;
    return groupByDay(messages).map(({ key, label, messages: { length } }) => ({ key, label, start, end: start += length }));
  },
  shape: m => m.message_id,
  guess: (m, width) => {
    // A bubble is at most 70% of the pane, less its padding; a letter is about 7 pixels wide, a line 20 high
    const letters = Math.max(10, ((width - 32) * 0.7 - 32) / 7);
    const lines = m.text ? m.text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / letters)), 0) : 0;
    const files = m.attachments?.reduce((n, a) => n + (/^(image|video)/.test(a.mime_type ?? '') ? 224 : 48), 0) ?? 0;
    return 42 + lines * 20 + files;
  },
  gap: 0,
  each: true,
  growsUp: true,
};

/**
 * Where each card would start if all were drawn, and last where they'd end. A day's first card
 * starts at the day's heading.
 */
export function cardStarts<T>(items: T[], days: StreamDay[], heights: StreamHeights, of: StreamOf<T>, width = 800): Float64Array {
  const starts = new Float64Array(items.length + 1);
  let at = 0;
  for (const day of days) {
    for (let i = day.start; i < day.end; i++) {
      starts[i] = at;
      at += (i === day.start ? heights.heading - of.gap : 0) + (heights.cards[of.shape(items[i])] ?? of.guess(items[i], width)) + of.gap;
    }
  }
  starts[items.length] = at;
  return starts;
}

/** The card at `y` in the whole stream; the first or last one beyond its ends. */
export function cardAt(starts: Float64Array, y: number): number {
  let low = 0, high = Math.max(0, starts.length - 2);
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (starts[mid] <= y) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** Cards from the first up to, not including, the second. */
export type Run = [from: number, to: number];

/** The cards to draw with card `top` at the top of a pane this tall: those in it, and `ahead` pixels each way. */
export function cardsAround(starts: Float64Array, top: number, height: number, ahead: number): Run {
  const count = starts.length - 1;
  if (count <= 0) return [0, 0];
  const y = starts[Math.min(top, count - 1)];
  return [cardAt(starts, y - ahead), cardAt(starts, y + height + ahead) + 1];
}

/** The window's cards, and one more kept drawn wherever it is (-1 for none); `joined` draws all between them too. */
export function runsWith([from, to]: Run, kept: number, joined = false): Run[] {
  if (kept < 0 || (kept >= from && kept < to)) return [[from, to]];
  if (joined || kept === from - 1 || kept === to) return [[Math.min(from, kept), Math.max(to, kept + 1)]];
  return kept < from ? [[kept, kept + 1], [from, to]] : [[from, to], [kept, kept + 1]];
}

/** A day with cards drawn: the empty space before its heading, before each of its runs of cards, and after the last. */
export interface DrawnDay {
  day: StreamDay;
  before: number;
  runs: { before: number; from: number; to: number }[];
  after: number;
}

/** How much the empty space is shortened by, for a stream longer than TALLEST: 1 for not at all. */
export function spaceScale(starts: Float64Array, tallest = TALLEST): number {
  return Math.min(1, tallest / Math.max(1, starts[starts.length - 1]));
}

/** The days to draw for these runs of cards (in order, not overlapping), and the empty space after the last. */
export function drawnDays(
  days: StreamDay[], starts: Float64Array, runs: Run[], heading: number, scale = 1, gap = CARD_GAP,
): { days: DrawnDay[]; after: number } {
  const out: DrawnDay[] = [];
  // The space cards `from` to `to` take in their day, without its heading, which is always drawn
  const space = (day: StreamDay, from: number, to: number) =>
    (from >= to ? 0 : Math.max(0, starts[to] - starts[from] - (from === day.start ? heading - gap : 0)) * scale);
  let done = 0; // cards accounted for so far
  let d = 0;
  for (const [from, to] of runs) {
    while (d < days.length && days[d].end <= from) d++;
    for (; d < days.length && days[d].start < to; d++) {
      const day = days[d];
      const run = { from: Math.max(from, day.start), to: Math.min(to, day.end) };
      let last = out[out.length - 1];
      if (last?.day !== day) {
        if (last) last.after = space(last.day, done, last.day.end);
        const above = last ? last.day.end : 0;
        last = { day, before: (starts[day.start] - starts[above]) * scale, runs: [], after: 0 };
        out.push(last);
        done = day.start;
      }
      last.runs.push({ before: space(day, done, run.from), ...run });
      done = run.to;
      if (to < day.end) break; // the next run can start in this same day
    }
  }
  const last = out[out.length - 1];
  if (last) last.after = space(last.day, done, last.day.end);
  return { days: out, after: (starts[starts.length - 1] - (last ? starts[last.day.end] : 0)) * scale };
}
