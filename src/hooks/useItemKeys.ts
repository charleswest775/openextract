import { useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { goToItem, itemInSight, stopAtItem } from '../lib/focus';

/**
 * Makes one stop for Tab of a list whose items have more to press than one thing (a circle that picks it, what opens
 * it, what's in it when it's open), as the photos are: Tab goes through the buttons of one item and then past them
 * all. The arrows, Page Up and Down, Home and End go to other items, from circle to circle or from name to name.
 *
 * What it returns goes on the element that scrolls (`scrolls`, its ref), and `data-list-item` on each item, "open" on
 * one that is. `across`: the items stand beside each other too, so Left and Right go along them.
 *
 * Two more things keep a tick quick among thousands. With Shift a click picks a run of items and doesn't mark the
 * words in between: making them words that can't be marked had every item drawn again. And the list's size is its
 * own (`contain`), or each new number on Save had the browser lay out all that's in the list.
 */
export function useItemKeys(scrolls: RefObject<HTMLElement>, across = false) {
  const stop = useRef<HTMLElement | null>(null);
  // Went along the circles and got to an item without one: the next arrow is for a circle still
  const circles = useRef<EventTarget | null>(null);
  const settle = () => { if (scrolls.current) stop.current = stopAtItem(scrolls.current, stop.current); };
  useLayoutEffect(settle); // each time it's drawn, as the items can be others
  return {
    style: { contain: 'size' },
    onFocus: settle,
    onBlur: settle,
    onMouseDown(e: MouseEvent) { if (e.shiftKey) e.preventDefault(); },
    onKeyDown(e: KeyboardEvent<HTMLElement>) {
      const list = scrolls.current;
      if (!list) return;
      // From the list itself, scrolled with Page Down, Tab goes to an item that's in sight
      if (e.key === 'Tab' && !e.shiftKey && e.target === list) {
        stop.current = itemInSight(list, stop.current);
        settle();
        return;
      }
      const circle = (e.target as HTMLElement).matches('[data-pick]') || e.target === circles.current;
      const to = goToItem(e, list, circle, across);
      if (to) circles.current = circle && !to.matches('[data-pick]') ? to : null;
    },
  };
}
