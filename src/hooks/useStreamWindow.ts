import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import {
  cardAt, cardsAround, cardStarts, drawnDays, FIRST_HEIGHTS, runsWith, spaceScale, type StreamHeights, type StreamOf,
} from '../lib/streamWindow';

/** How far beyond the pane cards are drawn, in pixels each way. */
const AHEAD = 1500;
/** With less than this left drawn beyond an edge, the window moves on. */
const SPARE = 700;
/** `startAt` for the end of the stream. */
export const END = 'end';
/** Text selected over this many cards or fewer keeps them all drawn while it's dragged on. */
const SELECTED_CARDS = 400;

interface View<T> {
  entries: T[];
  resetKey: unknown;
  /** The card at the top of the pane, which the drawn ones are around. */
  top: number;
  /** The pane's size. */
  height: number;
  width: number;
  /** Text is selected from the kept card on: everything from there is drawn. */
  joined: boolean;
}

/** The first card on screen, and how far down the pane it is. */
function firstSeen(pane: HTMLElement | null, of: { mark: string }): { id: string; y: number } | null {
  if (!pane?.clientHeight) return null;
  const box = pane.getBoundingClientRect();
  for (const card of pane.querySelectorAll(`[${of.mark}]`)) {
    const { top, bottom } = card.getBoundingClientRect();
    if (bottom > box.top && top < box.bottom) return { id: card.getAttribute(of.mark)!, y: top - box.top };
  }
  return null;
}

/**
 * Draws only the cards of a long stream that are near the screen (lib/streamWindow.ts says how).
 *
 * `of` says what it's a stream of: the Timeline's events, or a chat's messages. Put `scrollRef` and
 * `onKeyDown` on the scrolling element, draw `drawn` in it with each card's `of.mark` and nothing else
 * that has one, give the empty blocks `overflow-anchor: none`, and pass `keep` whatever is pressed or
 * focused in there. A new `resetKey` (other filters, another person or chat) goes back to the top, or to
 * `startAt`: the end, or a card's id, in the middle of the pane. Whatever else arrives leaves what's on
 * screen in place.
 *
 * What's drawn follows from which card is at the top of the pane, and that is read from the page
 * itself, so a card that turns out taller than the others of its shape does no harm.
 */
export function useStreamWindow<T>(entries: T[], resetKey: unknown, of: StreamOf<T>, startAt?: string) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [heights, setHeights] = useState<StreamHeights>(() => ({ ...FIRST_HEIGHTS, cards: {} })); // its own: what's learnt is added to it
  const [kept, setKept] = useState<string | null>(null);
  const placeOf = (id: string) => entries.findIndex(e => of.id(e) === id);
  const startPlace = () => (startAt === undefined ? 0 : startAt === END ? entries.length - 1 : placeOf(startAt));
  const [stored, setView] = useState<View<T>>(() => ({
    entries, resetKey, top: Math.max(0, startPlace()), height: window.innerHeight, width: 800, joined: false,
  }));
  // The first card on screen and how far down the pane it was, as last seen: it's held there when events
  // arrive. Null at the very top, where new ones just come in above.
  const seen = useRef<{ id: string; y: number } | null>(null);
  const shown = useRef(entries);
  // Where it's on its way to: a card's id, or the end. Until it's there, and what's around it is measured
  const going = useRef<string | null>(startAt ?? null);

  let view = stored;
  if (view.entries !== entries || view.resetKey !== resetKey) {
    // More of the same: where it is this moment, as it can have scrolled since it was last looked at
    if (view.resetKey === resetKey && seen.current) seen.current = firstSeen(scrollRef.current, of) ?? seen.current;
    const id = view.resetKey === resetKey ? seen.current?.id : undefined;
    const found = view.resetKey !== resetKey ? Math.max(0, startPlace()) : id === undefined ? 0 : placeOf(id);
    view = { ...view, entries, resetKey, top: found < 0 ? Math.min(view.top, Math.max(0, entries.length - 1)) : found, joined: false };
    setView(view);
  }

  const { top, height, width, joined } = view;
  const days = useMemo(() => of.days(entries), [entries, of]);
  const starts = useMemo(() => cardStarts(entries, days, heights, of, width), [entries, days, heights, of, width]);
  const keptAt = useMemo(() => (kept === null ? -1 : placeOf(kept)), [entries, kept]);
  const { drawn, near, runs, scale } = useMemo(() => {
    const around = cardsAround(starts, top, height, AHEAD);
    const drawnRuns = runsWith(around, keptAt, joined);
    const shortened = spaceScale(starts);
    return { drawn: drawnDays(days, starts, drawnRuns, heights.heading, shortened, of.gap), near: around, runs: drawnRuns, scale: shortened };
  }, [days, starts, top, height, keptAt, joined, heights.heading]);

  /** Where the page is now: moves the window if it has come near the edge of what's drawn. */
  const look = () => {
    const pane = scrollRef.current;
    if (!pane || !pane.clientHeight || entries.length === 0) return;
    const box = pane.getBoundingClientRect();
    const cards = [...pane.querySelectorAll(`[${of.mark}]`)].map(c => c.getBoundingClientRect());
    const places = runs.flatMap(([from, to]) => Array.from({ length: to - from }, (_, n) => from + n));
    if (cards.length !== places.length) return; // not this render's cards
    const first = cards[places.indexOf(near[0])];
    const last = cards[places.indexOf(near[1] - 1)];
    const on = cards.findIndex(c => c.bottom > box.top && c.top < box.bottom);
    const visible: number | undefined = places[on];
    seen.current = (pane.scrollTop <= 0 && !of.growsUp) || visible === undefined ? null : { id: of.id(entries[visible]), y: cards[on].top - box.top };

    const selection = document.getSelection();
    const join = keptAt >= 0 && !!selection && !selection.isCollapsed && pane.contains(selection.anchorNode)
      && Math.abs(keptAt - (visible ?? top)) <= SELECTED_CARDS;
    const enough = visible !== undefined && visible >= near[0] && visible < near[1]
      && (near[0] === 0 || first.top <= box.top - SPARE)
      && (near[1] === entries.length || last.bottom >= box.bottom + SPARE)
      && height === pane.clientHeight && width === pane.clientWidth && (joined || !join);
    if (enough) return;
    // Nothing drawn on screen (the scroll bar was dragged, or Home or End pressed): count from the nearest card drawn
    const next = visible ?? cardAt(starts, first.top > box.top
      ? starts[near[0]] - (first.top - box.top) / scale
      : starts[near[1]] + (box.top - last.bottom) / scale);
    // In a pane of another width, words wrap elsewhere: what was measured no longer holds
    if (of.each && width !== pane.clientWidth) setHeights(h => ({ ...h, cards: {} }));
    if (next !== top || height !== pane.clientHeight || width !== pane.clientWidth || join !== joined) {
      setView(v => ({ ...v, top: next, height: pane.clientHeight, width: pane.clientWidth, joined: join }));
    }
  };

  /** Learns the height of shapes drawn for the first time, and says whether there were any. */
  const measure = (): boolean => {
    const pane = scrollRef.current;
    const heading = pane?.querySelector('[data-day-heading]')?.getBoundingClientRect().height;
    if (!pane || !heading) return false;
    const learnt: StreamHeights['cards'] = {};
    const cards = pane.querySelectorAll(`[${of.mark}]`);
    let n = 0;
    for (const [from, to] of runs) {
      for (let i = from; i < to; i++) {
        const shape = of.shape(entries[i]);
        const tall = cards[n++]?.getBoundingClientRect().height;
        const known = heights.cards[shape];
        // The least of those drawn: a long name on two lines is the odd one out
        if (tall && (known === undefined || (of.each && Math.abs(known - tall) > 0.5))) learnt[shape] = Math.min(learnt[shape] ?? Infinity, tall);
      }
    }
    if (Object.keys(learnt).length === 0 && Math.abs(heading - heights.heading) <= 0.5) return false;
    // One for every message of a long chat is too many to copy at each step
    setHeights(h => ({ heading, cards: of.each ? Object.assign(h.cards, learnt) : { ...h.cards, ...learnt } }));
    return true;
  };

  /** Scrolls to where it's going, once that's drawn. True while it isn't there yet; 'undrawn' when that takes another render first. */
  const arrive = (): boolean | 'undrawn' => {
    const pane = scrollRef.current;
    if (going.current === null || !pane) return false;
    if (!pane.clientHeight || entries.length === 0) return true; // hidden, or nothing yet: later
    if (going.current === END) pane.scrollTop = pane.scrollHeight;
    else {
      const card = pane.querySelector(`[${of.mark}="${CSS.escape(going.current)}"]`);
      if (!card) {
        const place = placeOf(going.current);
        if (place < 0) { going.current = null; return false; }
        // `show` asked for it while this render, with the heights just learnt, was already on its way
        setView(v => ({ ...v, top: place, joined: false }));
        return 'undrawn';
      }
      card.scrollIntoView({ block: 'center' });
    }
    return true;
  };

  /** Events arrived: puts the first card on screen back where it was. The browser mostly has, but at the end it holds on to the end. */
  const hold = () => {
    const pane = scrollRef.current;
    if (shown.current === entries) return;
    shown.current = entries;
    const card = seen.current && pane?.querySelector(`[${of.mark}="${CSS.escape(seen.current.id)}"]`);
    if (!pane || !card) return;
    const moved = card.getBoundingClientRect().top - pane.getBoundingClientRect().top - seen.current!.y;
    if (Math.abs(moved) > 1) pane.scrollTop += moved;
  };

  // Something else to show: back to the top, or to where it starts
  useLayoutEffect(() => {
    seen.current = null;
    going.current = startAt ?? null;
    if (startAt === undefined && scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [resetKey]);

  // After every render, before it's painted
  const latest = useRef(look);
  useLayoutEffect(() => {
    latest.current = look;
    const onTheWay = arrive();
    if (onTheWay === 'undrawn') return;
    if (onTheWay) shown.current = entries;
    else hold();
    const learnt = measure();
    // Measuring moves things, so it goes there again after that
    if (onTheWay && !learnt && scrollRef.current?.clientHeight && entries.length > 0) going.current = null;
    look();
  });

  useEffect(() => {
    const pane = scrollRef.current;
    if (!pane) return;
    // Drawn in the same frame as the scroll, so a quick one doesn't show empty space
    const now = () => flushSync(() => latest.current());
    pane.addEventListener('scroll', now, { passive: true });
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(now);
    resized?.observe(pane);
    return () => {
      pane.removeEventListener('scroll', now);
      resized?.disconnect();
    };
  }, []);

  /**
   * Keeps the card that was pressed or tabbed to drawn wherever the stream is scrolled: it can have
   * something open (a photo, a note, a voicemail playing), the keyboard focus, or the start of a selection.
   */
  const keep = useCallback((target: EventTarget) => {
    const id = target instanceof Element && target.closest(`[${of.mark}]`)?.getAttribute(of.mark);
    if (id) setKept(id);
  }, [of]);

  /** Shows one card in the middle of the pane, wherever it is in the stream; false if it isn't in it. */
  const show = (id: string): boolean => {
    const place = placeOf(id);
    if (place < 0) return false;
    const pane = scrollRef.current;
    const card = pane?.querySelector(`[${of.mark}="${CSS.escape(id)}"]`);
    // Still on its way somewhere (a chat just opened goes to its end): it goes here instead, or that would win
    if (pane?.clientHeight && card && going.current === null) {
      const away = Math.abs(card.getBoundingClientRect().top - pane.getBoundingClientRect().top);
      card.scrollIntoView({ block: 'center', behavior: away < pane.clientHeight * 1.5 ? 'smooth' : 'auto' });
    } else {
      going.current = id;
      setView(v => ({ ...v, top: place, joined: false }));
    }
    return true;
  };

  /**
   * Home and End (or Command and an arrow, on a Mac) go straight there. The browser's own way is a quick
   * scroll through everything between, which stops short in a very long stream as its cards are drawn.
   * `beyond`, for a stream that has more than these at that end: goes there itself, and says whether it does.
   */
  const onKeyDown = useCallback((e: KeyboardEvent<HTMLElement>, beyond?: (key: 'Home' | 'End') => boolean) => {
    const pane = scrollRef.current;
    // Not in a player's own controls, or in something open over the window
    if (!pane || !(e.target instanceof Element) || !pane.contains(e.target) || e.target.closest('input, audio, video')) return;
    if (e.shiftKey || e.altKey) return; // Ctrl+Home and Ctrl+End are the same two in Windows
    const key = e.metaKey ? { ArrowUp: 'Home', ArrowDown: 'End' }[e.key] : e.key;
    if (key !== 'Home' && key !== 'End') return;
    e.preventDefault();
    if (beyond?.(key)) return;
    pane.scrollTop = key === 'Home' ? 0 : pane.scrollHeight;
  }, []);

  return { scrollRef, drawn, keep, onKeyDown, show };
}
