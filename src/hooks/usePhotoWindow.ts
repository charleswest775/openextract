import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { byMouse } from '../lib/focus';
import {
  drawnPhotos, firstInView, type GridShape, heldAt, intoFor, loadOrder, photoFrom, rowsInView, rowsOf, rowsToDraw, runsWithRow, shapeFor,
} from '../lib/photoGrid';
import type { Run } from '../lib/streamWindow';

interface View {
  shape: GridShape;
  /** The rows drawn for where the pane is, besides the one that's kept. */
  near: Run;
}

/**
 * Draws only the photos of a long grid that are near the screen (lib/photoGrid.ts says how).
 *
 * Put `gridRef` on the grid, whose parent is the scrolling element, draw `drawn` in it with each
 * photo's `data-photo` and a block as tall as it says before each run and after the last, and pass
 * `keep` whatever is pressed or focused in there. `want` is told which photos need their pictures,
 * the ones on screen first, each time that changes.
 *
 * The browser isn't left to keep the photos in place when the grid changes (the scrolling element has
 * `overflow-anchor: none`): with other columns or another type of photo it would go by a photo that may
 * not be drawn any more. The first photo on screen stays there instead. And while `picking`, every photo stays where it
 * is on the screen when lines come or go above the pane (heldAt), which `tallRef` gives the room to scroll for: an empty
 * element in the grid, out of the way of the photos. Only Select, pressed at the top of the list with `none` picked yet,
 * moves them down.
 *
 * For Tab the grid is one stop, at the photo `stop`; `onKeyDown` goes from photo to photo.
 */
export function usePhotoWindow<P extends { file_hash: string }>(photos: P[], want: (photos: P[]) => void, picking: boolean, none: boolean) {
  const gridRef = useRef<HTMLDivElement>(null), tallRef = useRef<HTMLDivElement>(null);
  const [{ shape, near }, setView] = useState<View>(() => {
    const first = shapeFor(window.innerWidth);
    return { shape: first, near: rowsToDraw(first, rowsOf(photos.length, first), 0, window.innerHeight) };
  });
  const [kept, setKept] = useState<string | null>(null);
  const keptAt = useMemo(() => (kept === null ? -1 : photos.findIndex(p => p.file_hash === kept)), [photos, kept]);
  const rows = rowsOf(photos.length, shape);
  const runs = useMemo(() => runsWithRow(near, keptAt < 0 ? -1 : Math.floor(keptAt / shape.columns), rows), [near, keptAt, shape, rows]);
  const drawn = useMemo(() => drawnPhotos(runs, photos.length, shape), [runs, photos, shape]);

  // The first photo on screen and how much of its row is above the pane, as last scrolled to. Null at the very top.
  const seen = useRef<{ photo: string; above: number } | null>(null);
  // Where the pane was put to hold it there. Until it's scrolled from there, `seen` stays as it was:
  // making a window narrower and wider again, a little at a time, ends where it began.
  const put = useRef<number | null>(null);
  const laidOut = useRef({ photos, shape });
  const told = useRef<{ photos: P[] | null; rows: string }>({ photos: null, rows: '' });
  // The pane as last looked at: where its top is, how far it's scrolled with how much room above the photos, how wide its
  // scroll bar is without that, and the window's size, which moves the pane too
  const was = useRef<{ top: number; scroll: number; room: number; bar: number; size: string; picking: boolean } | null>(null);

  /** Keeps the photos where they are on the screen when Select's lines come or go above the pane. */
  const hold = (pane: HTMLElement) => {
    const before = was.current, { top } = pane.getBoundingClientRect(), size = `${window.innerWidth} ${window.innerHeight}`;
    const moved = before?.size === size ? top - before.top : 0;
    let room = before?.room ?? 0, bar = before?.bar ?? 0;
    if (before && (picking || before.picking) && (moved !== 0 || picking !== before.picking)) {
      // A pane that got taller at the end of the list has been scrolled back by the browser already
      const atEnd = pane.scrollTop >= pane.scrollHeight - pane.clientHeight - 1;
      const at = (atEnd ? Math.max(pane.scrollTop, before.scroll) : pane.scrollTop) - room;
      const to = heldAt(at, moved, picking, !before.picking && none);
      room = to.room;
      pane.style.paddingTop = pane.style.paddingRight = '';
      const space = parseFloat(getComputedStyle(pane).paddingTop);
      if (room) pane.style.paddingTop = `${space + room}px`;
      // A list too short to scroll that far gets a scroll bar for it, and the photos mustn't be narrower for that
      tallRef.current!.style.height = picking && to.scroll ? `${to.scroll + pane.clientHeight}px` : '0';
      const wider = pane.offsetWidth - pane.clientWidth - bar;
      if (picking && wider > 0) pane.style.paddingRight = `${space - wider}px`;
      pane.scrollTop = to.scroll;
      if (to.scroll === 0) seen.current = null;
      else if (seen.current) seen.current.above += (to.scroll - to.room - at) / shape.pitch;
    }
    if (!picking) bar = pane.offsetWidth - pane.clientWidth;
    was.current = { top, scroll: pane.scrollTop, room, bar, size, picking };
  };

  /** Where the page is now: moves what's drawn if that's due. */
  const look = () => {
    const grid = gridRef.current, pane = grid?.parentElement;
    if (!grid || !pane || !pane.clientHeight) return;
    hold(pane);
    const box = grid.getBoundingClientRect();
    const now = shapeFor(box.width);
    // The browser rounds the photos' size to a fraction of a pixel, which adds up over thousands of rows:
    // the rows drawn say what it came to
    const [top, bottom] = [near[0], Math.min(near[1], rows) - 1];
    if (now.columns === shape.columns && bottom > top) {
      const topOf = (row: number) => grid.querySelector(`[data-photo="${CSS.escape(photos[row * shape.columns].file_hash)}"]`)
        ?.getBoundingClientRect().top ?? NaN;
      const pitch = (topOf(bottom) - topOf(top)) / (bottom - top);
      if (Math.abs(pitch - now.pitch) < 0.5) now.pitch = pitch;
    }
    if (now.columns !== shape.columns || Math.abs(now.pitch - shape.pitch) > 0.001) {
      setView(v => ({ ...v, shape: now }));
      return; // drawn in that shape first, then looked at again
    }

    let into = pane.getBoundingClientRect().top - box.top;
    if (laidOut.current.photos !== photos || laidOut.current.shape !== shape) {
      laidOut.current = { photos, shape };
      const at = seen.current ? photos.findIndex(p => p.file_hash === seen.current!.photo) : -1;
      const moved = at < 0 ? 0 : intoFor(shape, at, seen.current!.above) - into;
      if (Math.abs(moved) > 0.5) {
        const before = pane.scrollTop;
        pane.scrollTop += moved;
        put.current = pane.scrollTop;
        into += pane.scrollTop - before;
      } else if (at < 0) put.current = null;
    }
    if (pane.scrollTop !== put.current) {
      put.current = null;
      const first = pane.scrollTop > 0 ? firstInView(shape, photos.length, into) : null;
      seen.current = first && { photo: photos[first.index].file_hash, above: first.above };
    }

    const next = rowsToDraw(shape, rows, into, pane.clientHeight);
    if (next[0] !== near[0] || next[1] !== near[1]) {
      setView(v => ({ ...v, near: next }));
      return;
    }
    const view = rowsInView(shape, rows, into, pane.clientHeight);
    const which = [view, ...runs].join();
    if (told.current.photos === photos && told.current.rows === which) return;
    told.current = { photos, rows: which };
    want(loadOrder(runs, view, photos.length, shape).map(i => photos[i]));
  };

  // After every render, before it's painted
  const latest = useRef(look);
  useLayoutEffect(() => {
    latest.current = look;
    look();
  });

  useEffect(() => {
    const pane = gridRef.current?.parentElement;
    if (!pane) return;
    // Drawn in the same frame as the scroll, so a quick one doesn't show empty space
    const now = () => flushSync(() => latest.current());
    pane.addEventListener('scroll', now, { passive: true });
    const resized = new ResizeObserver(now);
    resized.observe(pane);
    return () => {
      pane.removeEventListener('scroll', now);
      resized.disconnect();
    };
  }, []);

  /**
   * Keeps the photo last pressed or tabbed to drawn wherever the grid is scrolled: it can have the
   * keyboard's focus, and Page Down and the other keys scroll the pane whose photo was clicked.
   */
  const keep = useCallback((target: EventTarget) => {
    const photo = target instanceof Element && target.closest('[data-photo]')?.getAttribute('data-photo');
    if (photo) setKept(photo);
  }, []);

  // With none pressed yet, the first, or further down the list one that's about on screen
  const stop = keptAt >= 0 ? keptAt : near[0] === 0 ? 0 : Math.floor((near[0] + Math.min(near[1], rows)) / 2) * shape.columns;

  /** The arrows, Page Up and Down, Home and End go from photo to photo. After a click they scroll the pane, as they always have. */
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const grid = gridRef.current!, on = (e.target as Element).closest('[data-photo]')?.getAttribute('data-photo');
    const at = photos.findIndex(p => p.file_hash === on);
    if (at < 0 || byMouse() || e.shiftKey || e.altKey) return;
    // On a Mac, Command and an arrow are Home and End
    const key = e.metaKey ? { ArrowUp: 'Home', ArrowDown: 'End' }[e.key] : e.key;
    const to = photoFrom(at, key ?? '', shape, photos.length, grid.parentElement!.clientHeight);
    if (to === null) return;
    e.preventDefault();
    const { file_hash } = photos[to];
    flushSync(() => setKept(file_hash)); // drawn, wherever it is
    const photo = grid.querySelector<HTMLElement>(`[data-photo="${CSS.escape(file_hash)}"]`);
    photo?.querySelector<HTMLElement>('[data-pressable]')?.focus({ preventScroll: true });
    photo?.scrollIntoView({ block: 'nearest' });
  };

  return { gridRef, tallRef, drawn, keep, stop, onKeyDown };
}
