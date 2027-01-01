import { useEffect, useRef, useState, type HTMLAttributes, type RefObject } from 'react';
import { keepOnTop, openOnTop, whatHasFocus } from '../../lib/focus';

/**
 * For a window on top of the screen: the focus goes into it when it opens, Tab goes round inside it, and
 * what had the focus gets it back when it closes. `first`: what the focus starts on, the window itself otherwise.
 */
export function useOnTop(box: RefObject<HTMLElement>, first?: RefObject<HTMLElement>) {
  const [back] = useState(whatHasFocus);
  useEffect(() => openOnTop(box.current!, back, first?.current), []);
  useEffect(() => { if (box.current) keepOnTop(box.current); });
}

/**
 * The box of every window on top of the screen: Save, Settings, Help, a password. Name it with
 * aria-label or aria-labelledby, which a screen reader says as it opens. What's around it (the darkened
 * screen, what a click there does, Escape) is each window's own.
 */
export default function Dialog({ first, ...box }: HTMLAttributes<HTMLDivElement> & { first?: RefObject<HTMLElement> }) {
  const ref = useRef<HTMLDivElement>(null);
  useOnTop(ref, first);
  return <div ref={ref} role="dialog" aria-modal="true" tabIndex={-1} {...box} />;
}
