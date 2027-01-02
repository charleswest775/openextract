import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

export interface GrowingListOptions {
  /** How many to show at first. */
  first?: number;
  /** How many more each time the end comes near. */
  step?: number;
  /** How far ahead of the visible end (in pixels) to add more, so scrolling never meets a gap. */
  ahead?: number;
  /** At least this many are shown, however few that leaves to grow: an item further down has to be scrolled to. */
  atLeast?: number;
  /** The scrolling element, when something else has a ref to it already; else it gets the one returned. */
  pane?: RefObject<HTMLDivElement>;
}

/**
 * A long list shown a part at a time and lengthened as you scroll, instead of
 * pages: the first `first` items, then `step` more whenever the end of what's
 * shown comes within `ahead` pixels of the scroll pane's bottom.
 *
 * Put `scrollRef` on the scrolling element and `sentinelRef` on an element just
 * after the last item. A new `resetKey` (other filters, another person) starts
 * again from the top; more items arriving (the backup still being read) never
 * does, so the list grows under you without jumping.
 */
export function useGrowingList(count: number, resetKey: unknown, { first = 150, step = 150, ahead = 1500, atLeast = 0, pane }: GrowingListOptions = {}) {
  const [stored, setGrown] = useState({ resetKey, to: first });
  let grown = stored;
  // Something else to show: the first part only, before any of it is drawn at the length the last list had
  if (!Object.is(grown.resetKey, resetKey)) {
    grown = { resetKey, to: first };
    setGrown(grown);
  }
  const shown = Math.max(grown.to, atLeast);
  const own = useRef<HTMLDivElement>(null);
  const scrollRef = pane ?? own;
  const sentinelRef = useRef<HTMLDivElement>(null);

  // And back to the top
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [resetKey]);

  const more = shown < count;

  // Watch the end. An observer reports once when it starts watching and then only
  // on changes, so it's made again after each growth: if the end is still in
  // reach (a short list, a tall screen), that first report adds the next part.
  useEffect(() => {
    const root = scrollRef.current;
    const end = sentinelRef.current;
    if (!more || !root || !end || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(seen => {
      if (seen.some(e => e.isIntersecting)) setGrown({ resetKey, to: shown + step });
    }, { root, rootMargin: `0px 0px ${ahead}px 0px` });
    io.observe(end);
    return () => io.disconnect();
  }, [shown, more, step, ahead, resetKey]);

  return { shown: Math.min(shown, count), more, scrollRef, sentinelRef };
}
