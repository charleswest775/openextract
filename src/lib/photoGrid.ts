import type { Run } from './streamWindow';

/*
 * Which photos of the Photos grid are drawn, and how much empty space stands for the rest.
 *
 * Every photo scrolled past used to stay in the page with its picture, so the window took 1.6 GB for
 * 3,205 of them, and real libraries have tens of thousands. Only the rows near the screen are drawn now
 * (PhotoGrid.tsx, usePhotoWindow.ts), between empty blocks exactly as tall as the rows they stand
 * for, so the scroll bar, Page Down, Home and End work on all that's listed.
 *
 * Unlike the Timeline's cards (streamWindow.ts), every photo is as tall as the next, so where each
 * one goes follows from the grid's width alone. The browser cuts a page off at 16.7 million pixels
 * on a sharp screen, which is well over 100,000 photos even in the smallest window.
 */

/** The grid's own measures, in pixels: PhotoGrid.tsx has them as gap-1 and minmax(150px, 1fr). */
export const GAP = 4;
export const NARROWEST = 150;

/** How many screens of photos are drawn beyond each edge of the pane. */
const AHEAD = 1.5;

export interface GridShape {
  columns: number;
  /** From the top of one row to the top of the next: a photo and the gap under it. */
  pitch: number;
}

/** The columns the browser makes in a grid this wide, and so how tall its square photos are. */
export function shapeFor(width: number): GridShape {
  // The bit added is for a width that fits exactly and comes as 611.99998
  const columns = Math.max(1, Math.floor((width + GAP) / (NARROWEST + GAP) + 1e-5));
  return { columns, pitch: Math.max(NARROWEST, (width - (columns - 1) * GAP) / columns) + GAP };
}

export const rowsOf = (photos: number, { columns }: GridShape) => Math.ceil(photos / columns);

/** The rows in a pane this tall whose top is `into` pixels down the grid; the first or last one beyond its ends. */
export function rowsInView({ pitch }: GridShape, rows: number, into: number, height: number): Run {
  if (rows <= 0) return [0, 0];
  const from = Math.min(rows - 1, Math.max(0, Math.floor(into / pitch)));
  return [from, Math.min(rows, Math.max(from + 1, Math.ceil((into + height) / pitch)))];
}

/**
 * The rows to draw: those in view and AHEAD screens each way. They change every half a screen, not
 * with every pixel scrolled.
 */
export function rowsToDraw(shape: GridShape, rows: number, into: number, height: number): Run {
  const step = Math.max(1, height / 2);
  const at = Math.floor(into / step) * step;
  return rowsInView(shape, rows, at - AHEAD * height, step + (1 + 2 * AHEAD) * height);
}

/**
 * Those rows, and `kept`'s wherever it is (-1 for none), with the row on either side of it: Tab and
 * Shift+Tab go from there to the photos beside it.
 */
export function runsWithRow([from, to]: Run, kept: number, rows: number): Run[] {
  if (kept < 0 || kept >= rows) return [[from, to]];
  const beside: Run = [Math.max(0, kept - 1), Math.min(rows, kept + 2)];
  if (beside[0] <= to && beside[1] >= from) return [[Math.min(from, beside[0]), Math.max(to, beside[1])]];
  return beside[0] < from ? [beside, [from, to]] : [[from, to], beside];
}

/** Photos from the first up to, not including, the second, and the height of the empty block before them (0 for none). */
export interface DrawnPhotos { before: number; from: number; to: number }

/** The photos in these rows (in order, not overlapping), and the empty space before each run of them and after the last. */
export function drawnPhotos(runs: Run[], photos: number, shape: GridShape): { runs: DrawnPhotos[]; after: number } {
  const rows = rowsOf(photos, shape);
  // The block is a row of the grid itself, so it has a gap under it like the others
  const space = (from: number, to: number) => (to > from ? (to - from) * shape.pitch - GAP : 0);
  const out: DrawnPhotos[] = [];
  let done = 0;
  for (const [first, last] of runs) {
    const from = Math.min(first, rows), to = Math.min(last, rows);
    if (to <= from) continue;
    out.push({ before: space(done, from), from: from * shape.columns, to: Math.min(photos, to * shape.columns) });
    done = to;
  }
  return { runs: out, after: space(done, rows) };
}

/** The first photo in view, and how much of its row is above the pane's top (0 to 1). Null at the very top. */
export function firstInView(shape: GridShape, photos: number, into: number): { index: number; above: number } | null {
  if (into <= 0 || photos <= 0) return null;
  const [row] = rowsInView(shape, rowsOf(photos, shape), into, 0);
  return { index: row * shape.columns, above: Math.min(1, into / shape.pitch - row) };
}

/** How far down the grid the pane's top is with that much of photo `index`'s row above it. */
export function intoFor(shape: GridShape, index: number, above: number): number {
  return (Math.floor(index / shape.columns) + above) * shape.pitch;
}

/**
 * Lines came or went above the pane (Select's) and its top is `moved` pixels further down: how far to scroll it so the
 * photos stay where they are on the screen, for the next click. `at`: how far it was scrolled. Scrolled to the very top,
 * they can only stay with empty `room` above the first of them, and only while `picking`: then they go back up to the top.
 * When Select has just been `pressed` at the top of the list they go down with the lines instead, which would cover the
 * first row and its circles: no photo has been aimed at yet.
 */
export function heldAt(at: number, moved: number, picking: boolean, pressed = false): { scroll: number; room: number } {
  if (pressed && at < moved) return { scroll: Math.max(0, at), room: 0 };
  const to = at + moved;
  return { scroll: Math.max(0, to), room: picking ? Math.max(0, -to) : 0 };
}

/**
 * Where a key takes the keyboard from the photo at `at`: to the one beside it, to the row above or below, most of a pane
 * this tall on, or to the first or last. Null for any other key.
 */
export function photoFrom(at: number, key: string, { columns, pitch }: GridShape, photos: number, height: number): number | null {
  const page = Math.max(1, Math.floor(height / pitch) - 1) * columns;
  const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns, PageUp: -page, PageDown: page, Home: -at, End: photos - 1 - at }[key];
  if (by === undefined) return null;
  const to = at + by, across = at % columns, last = photos - 1;
  // Beyond either end: the first or last row, in the same column if it has one there
  return to < 0 ? across : to > last ? Math.min(last, last - (last % columns) + across) : to;
}

/** The photos in `runs` in the order their pictures are needed: the rows in view, then the nearest, below before above. */
export function loadOrder(runs: Run[], view: Run, photos: number, { columns }: GridShape): number[] {
  const away = (row: number) => (row < view[0] ? view[0] - row + 0.5 : Math.max(0, row - view[1] + 1));
  return runs
    .flatMap(([from, to]) => Array.from({ length: to - from }, (_, n) => from + n))
    .sort((a, b) => away(a) - away(b))
    .flatMap(row => Array.from({ length: Math.min(columns, photos - row * columns) }, (_, n) => row * columns + n));
}
