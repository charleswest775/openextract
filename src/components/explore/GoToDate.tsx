import { useRef, useState } from 'react';
import DayPicker, { type DateSide } from '../shared/DayPicker';
import { DatesIcon } from '../shared/Icons';
import { useCloseCalendar } from '../../hooks/useCloseCalendar';
import type { BackupDays } from '../../lib/pickDay';
import { giveFocus, keepTabInside } from '../../lib/focus';

interface Range { from: string; to: string }

interface Props {
  /** No message here has a date. */
  disabled: boolean;
  /** From the chat's first message to its last; null when that isn't known, and then every year is offered. */
  days: () => Promise<BackupDays | null>;
  /** The dates shown, the same as Filter's: 'YYYY-MM-DD', or '' for no limit. */
  from: string;
  to: string;
  /** `inside`: picked in the calendar, and not by closing it with a click somewhere else. */
  onPick: (range: Range, inside: boolean) => void;
}

/**
 * The calendar button over an open chat: From, then To, and the chat shows those days, as with the
 * dates under Filter. One day is that day picked twice, or once and then closed. Its days are only
 * asked for when it's pressed.
 */
export default function GoToDate({ disabled, days, from, to, onPick }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<(Range & { side: DateSide; days: BackupDays | null }) | null>(null);
  const asked = useRef(false);
  // What's been picked since it opened: it counts however the calendar is closed
  const picked = useRef<Range | null>(null);

  const close = (inside: boolean) => {
    const range = picked.current;
    picked.current = null;
    setOpen(null);
    if (inside && button.current) giveFocus(button.current);
    if (range) onPick(range, inside);
  };
  useCloseCalendar(root, open !== null, close);

  async function press() {
    if (open) return close(true);
    if (asked.current) return;
    asked.current = true;
    const offered = await days().catch(() => null);
    asked.current = false;
    setOpen({ days: offered, side: 'from', from, to });
  }

  return (
    <div
      ref={root}
      className="flex-shrink-0"
      onKeyDown={e => { if (open) keepTabInside(e, root.current!.querySelector<HTMLElement>('[data-day-picker]')!); }}
      onBlur={e => { if (open && e.relatedTarget && !root.current?.contains(e.relatedTarget)) close(false); }}
    >
      <button
        ref={button}
        type="button"
        data-go-to-date=""
        title="Pick dates"
        aria-label="Pick dates"
        aria-haspopup="dialog"
        aria-expanded={open !== null}
        disabled={disabled}
        onClick={press}
        className={`w-9 h-9 rounded-full border flex items-center justify-center hover:bg-surface disabled:opacity-40 disabled:hover:bg-transparent ${from || to ? 'border-accent text-accent' : 'border-rule'}`}
      >
        <DatesIcon size={18} />
      </button>
      {open && (
        <DayPicker
          alone
          from={open.from}
          to={open.to}
          side={open.side}
          onChange={range => { picked.current = range; setOpen(o => o && { ...o, ...range }); }}
          onSide={side => {
            // The start alone is that one day, until an end is picked
            picked.current = { from: picked.current!.from, to: picked.current!.from };
            setOpen(o => o && { ...o, side });
          }}
          onClose={() => close(true)}
          boxes={root}
          days={open.days}
        />
      )}
    </div>
  );
}
