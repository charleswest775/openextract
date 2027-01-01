import { useEffect, useRef, type ReactNode } from 'react';
import type { PhotosFirst } from './sections';

/** How long the menu or the albums may take to show before giving up: Photos then shows every photo, as it opens. */
const ALBUMS_MS = 10_000;

/**
 * Photos, opened on one kind or album: "Videos" in the search box's Go to. The Photos screen keeps
 * which it shows to itself, so this picks it there as a person would, from its Show menu or its
 * albums. If Photos ever takes what to start on as a prop, this can go.
 */
export default function PhotosShowing({ first, children }: { first?: PhotosFirst; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const screen = ref.current;
    if (!screen || !first) return;
    // Both come after the screen is up: the menu with the first photos, the albums once they're read
    const pick = () => {
      if (first.kind) {
        const menu = screen.querySelector<HTMLSelectElement>('select[aria-label="Show"]');
        if (!menu) return false;
        // Past React's own note of the value, or it takes the change for no change
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(menu, first.kind);
        menu.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      const album = [...screen.querySelectorAll<HTMLButtonElement>('nav[aria-label="Albums"] button')].find(b => b.title === first.album);
      album?.click();
      return !!album;
    };
    if (pick()) return;
    const stop = () => {
      watch.disconnect();
      clearTimeout(timer);
      screen.removeEventListener('pointerdown', stop);
    };
    const watch = new MutationObserver(() => { if (pick()) stop(); });
    watch.observe(screen, { childList: true, subtree: true });
    const timer = setTimeout(stop, ALBUMS_MS);
    // Someone who has started to click around has chosen for themselves
    screen.addEventListener('pointerdown', stop);
    return stop;
  }, [first]);

  return <div ref={ref} className="h-full">{children}</div>;
}
