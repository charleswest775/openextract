import { useCallback, useEffect, useRef, useState } from 'react';
import { windowOnTop } from '../lib/focus';
import { pickPhoto } from '../lib/photoSelection';

const NONE: ReadonlySet<string> = new Set();

/**
 * Picking items in a list to save, as on Photos: the circle on an item (PickCircle) picks it at any time, and once
 * one is picked (`selecting`) a click on another picks it too. The ids are text. A search that hides some lets them
 * be: they still count. `list` names the list they're picked from: with another chat, folder or backup none are
 * picked. Escape lets go of them, except in a search box, which it empties.
 *
 * `order` gives the ids as they're shown, for a run with Shift. `pick` stays the same function, so only the items
 * that change are drawn again.
 */
export function usePicks(list: string, order: () => readonly string[]) {
  const [held, setHeld] = useState({ list, ids: NONE });
  const picked = held.list === list ? held.ids : NONE;
  const selecting = picked.size > 0;
  // `anchor`: the last one clicked, where a Shift-click's run starts
  const now = useRef<{ list: string; order: () => readonly string[]; anchor: string | null }>({ list, order, anchor: null });
  Object.assign(now.current, { list, order });

  const clear = useCallback(() => {
    now.current.anchor = null;
    setHeld(h => (h.ids.size > 0 ? { list: now.current.list, ids: NONE } : h));
  }, []);
  useEffect(clear, [list]);

  const pick = useCallback((id: string, shift: boolean) => {
    // Read now: React runs the update later, by when another click may have moved the anchor
    const { list: from, anchor } = now.current, ids = shift ? now.current.order() : [];
    setHeld(h => ({ list: from, ids: pickPhoto(h.list === from ? h.ids : NONE, ids, id, anchor, shift) }));
    if (!shift || anchor === null) now.current.anchor = id;
  }, []);

  useEffect(() => {
    if (!selecting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !windowOnTop() && !(e.target as HTMLElement | null)?.matches?.('input, textarea')) clear();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selecting]);

  return { picked, selecting, pick };
}

/** What Save says it saves while some are picked (SaveButtons): "Save 2 selected". */
export const pickedWords = (n: number) => `${n.toLocaleString()} selected`;

/** A click that picks an item rather than opening it: one is picked already, or Shift, Cmd or Ctrl is held. */
export const clickPicks = (selecting: boolean, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) =>
  selecting || e.shiftKey || e.metaKey || e.ctrlKey;
