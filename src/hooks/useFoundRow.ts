import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * A ref for the row a search, or a person's page, opened a list on. It's brought to the middle of its list when it's first drawn, and again when
 * the search box is emptied, among everything that came before and after it. Any other search leaves the list at
 * its top: call this after whatever puts it there. (An inline `ref={el => el?.scrollIntoView()}` ran at every
 * render, so the list couldn't be scrolled away from it.)
 */
export function useFoundRow(query: string) {
  const row = useRef<HTMLElement | null>(null);
  const shown = useRef(false);
  useLayoutEffect(() => {
    if (!query) row.current?.scrollIntoView({ block: 'center' });
  }, [query]);
  return useCallback((el: HTMLElement | null) => {
    row.current = el;
    if (!el || shown.current) return;
    shown.current = true;
    el.scrollIntoView({ block: 'center' });
  }, []);
}
