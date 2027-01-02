import { CheckIcon } from './Icons';

/**
 * The circle that picks an item to save (usePicks): empty, or filled with a tick. It's always there, as people
 * don't find what isn't shown. `name` is what a screen reader says it picks. White on a picture.
 */
export default function PickCircle({ name, on, onPick, picture = false, className = '' }: {
  name: string;
  on: boolean;
  onPick: (shift: boolean) => void;
  picture?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      data-pick=""
      aria-label={`Select ${name}`}
      aria-pressed={on}
      onClick={e => { e.stopPropagation(); onPick(e.shiftKey); }}
      className={`group w-10 h-10 flex items-center justify-center flex-shrink-0 ${className}`}
    >
      <span className={`w-6 h-6 rounded-full border-2 flex items-center justify-center ${
        picture ? `border-white shadow ${on ? 'bg-accent text-white' : 'bg-black/30 text-transparent group-hover:text-white/80'}`
          : on ? 'bg-accent border-accent text-white' : 'border-text-tertiary text-transparent group-hover:text-text-tertiary'
      }`}>
        <CheckIcon size={14} />
      </span>
    </button>
  );
}
