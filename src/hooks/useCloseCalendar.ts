import { useEffect, useRef, type RefObject } from 'react';

/**
 * How an open calendar (DayPicker) is closed, whatever it opened from: Escape, which gives the keyboard
 * back to what opened it, or a click outside `root`, which doesn't.
 */
export function useCloseCalendar(root: RefObject<HTMLElement>, isOpen: boolean, close: (back: boolean) => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!isOpen) return;
    // Before anyone else hears of it: Escape would close the Save window too, or end picking photos
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      latest.current(true);
    };
    const onClick = (e: MouseEvent) => {
      const target = e.target as Element;
      if (root.current?.contains(target)) return;
      latest.current(false);
      // Beside the Save window, a click closes the calendar and not the window with it
      if (root.current?.closest('[role=dialog]') && !target.closest?.('[role=dialog]')) e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('click', onClick, true);
    };
  }, [isOpen, root]);
}
