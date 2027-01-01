import { Check } from 'lucide-react';
import type { SavedKind } from '../../lib/saveData';

const MARKS = {
  saved: { background: 'var(--success)', says: 'Saved' },
  partly: { background: 'var(--accent)', says: 'Saved, but not all of it' },
  not_saved: { background: 'var(--error)', says: 'Not saved' },
};

/** After Save everything: each kind of data with how much was saved, and what wasn't and why. Part of its notice. */
export default function SaveChecklist({ kinds }: { kinds: SavedKind[] }) {
  return (
    <ul data-save-checklist className="mt-2 pr-1 flex flex-col gap-1.5 max-h-[max(140px,calc(100vh-30rem))] overflow-y-auto">
      {kinds.map(({ label, text, state, notes }) => (
        <li key={label} data-state={state} className="flex items-start gap-2 text-xs text-text-secondary">
          <span
            role="img"
            aria-label={MARKS[state].says}
            className="flex-shrink-0 w-4 h-4 rounded-full flex items-center justify-center text-white text-[10px] font-semibold"
            style={{ background: MARKS[state].background }}
          >
            {state === 'saved' ? <Check size={10} strokeWidth={3} /> : '!'}
          </span>
          <span className="flex-1 min-w-0 break-words">
            <span className={state === 'not_saved' ? '' : 'flex justify-between gap-3'}>
              <span className="font-medium text-text-primary flex-shrink-0">{label}</span>{' '}
              <span className={state === 'not_saved' ? '' : 'text-right tabular-nums'}>{text}</span>
            </span>
            {notes.map(note => <span key={note} className="block text-text-tertiary">{note}</span>)}
          </span>
        </li>
      ))}
    </ul>
  );
}
