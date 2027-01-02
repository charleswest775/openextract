import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { goAlong, stopOnce } from '../lib/focus';

/**
 * Makes one stop for Tab of a list that stands before what it opens, where each row was one: a hundred chats were a
 * hundred presses. Tab goes to the row that's open and then on to the page; the arrows, Page Up and Down, Home and
 * End go from row to row, and Enter opens one. What it returns goes on the element that scrolls, and `data-list-row` on
 * each row, a button.
 */
export function useListKeys() {
  const ref = useRef<HTMLDivElement>(null), stop = useRef<HTMLElement | null>(null);
  const settle = () => { if (ref.current) stop.current = stopOnce(ref.current, stop.current); };
  useLayoutEffect(settle); // each time it's drawn, as the rows can be others
  return {
    ref,
    onFocus: settle,
    onBlur: settle,
    onKeyDown(e: KeyboardEvent<HTMLElement>) { if (ref.current) goAlong(e, ref.current); },
  };
}
