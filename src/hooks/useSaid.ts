import { useEffect, useRef, useState } from 'react';

/** Something to say, or null while it isn't known yet; and what it's said of, when the same words can be true of another. */
export type Part = [words: string | null, of?: unknown];

/** Long enough for typing to pause, and for a chat to open at its match. */
const SETTLED = 400;

/**
 * What a screen reader says by itself once a screen shows something else: a chat that opened, what a
 * search left. Only what has changed, once it has settled, and nothing twice. For a
 * `<span role="status" className="sr-only">` that is always there: one that comes with its words in it
 * isn't always heard.
 */
export function useSaid(parts: Part[]): string {
  const [said, setSaid] = useState('');
  const before = useRef<string[]>([]);
  const now = JSON.stringify(parts);
  useEffect(() => {
    const settled = setTimeout(() => {
      const news = parts.filter((part, i) => {
        const is = JSON.stringify(part);
        if (part[0] === null || is === before.current[i]) return false;
        before.current[i] = is;
        return true;
      });
      if (news.length > 0) setSaid(news.map(([words]) => words).filter(Boolean).join('. '));
    }, SETTLED);
    return () => clearTimeout(settled);
  }, [now]);
  return said;
}
