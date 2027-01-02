import { useEffect, useRef, type RefObject } from 'react';
import { focusHeading, screenMayTakeFocus } from '../lib/focus';

/**
 * Takes the focus to the heading of another screen in `place`, whenever one of `screen` changes. What was
 * pressed is gone by then: a screen reader said nothing, and Tab started from the top of the window again.
 */
export function useScreenHeading(place: RefObject<HTMLElement>, screen: unknown[]) {
  const was = useRef(screen);
  useEffect(() => {
    if (screen.every((s, i) => Object.is(s, was.current[i]))) return;
    was.current = screen;
    if (place.current && screenMayTakeFocus()) return focusHeading(place.current);
  }, screen);
}
