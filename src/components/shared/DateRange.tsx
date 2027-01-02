import { useRef, useState, type ReactNode } from 'react';
import DayPicker, { type DateSide } from './DayPicker';
import { DatesIcon } from './Icons';
import { useBackupDays } from '../../hooks/useBackupDays';
import { useCloseCalendar } from '../../hooks/useCloseCalendar';
import { formatDate } from '../../lib/dates';
import { dayName } from '../../lib/pickDay';

interface Props {
  /** 'YYYY-MM-DD', or '' for no limit. */
  from: string;
  to: string;
  onChange: (range: { from: string; to: string }) => void;
  /** One under the other, in line with the filters around them, where there's no room side by side (the chat list). */
  stacked?: boolean;
}

/** From and To, each a button that opens the calendar (DayPicker) under the two of them. */
function DateBoxes({ from, to, onChange, labels, className, rowClass = '', labelClass, boxClass }: Omit<Props, 'stacked'> & {
  labels: [string, string];
  className: string;
  /** One label and its box. */
  rowClass?: string;
  labelClass?: string;
  boxClass: string;
}) {
  const days = useBackupDays();
  const root = useRef<HTMLDivElement>(null);
  // `n`: a click on a box starts the calendar afresh; going on from From to To doesn't. `byItself`: it went on to To,
  // and looks much the same, so people click To for it. That click leaves it open; the next one closes it, as ever
  const [open, setOpen] = useState<{ side: DateSide; n: number; byItself?: boolean } | null>(null);

  const close = () => {
    setOpen(null);
    // Back to the boxes, for the keyboard, unless the click that closed it went somewhere else
    if (root.current?.contains(document.activeElement)) root.current.querySelector<HTMLElement>(`[data-date="${open?.side}"]`)?.focus();
  };
  useCloseCalendar(root, open !== null, back => (back ? close() : setOpen(null)));

  return (
    <div
      ref={root}
      className={className}
      onBlur={e => { if (e.relatedTarget && !root.current?.contains(e.relatedTarget)) setOpen(null); }}
    >
      {([['from', from], ['to', to]] as const).map(([side, day], i) => (
        <div key={side} className={`flex items-center gap-2 text-sm text-text-secondary ${rowClass}`}>
          <span aria-hidden="true" className={labelClass}>{labels[i]}</span>
          <button
            type="button"
            data-date={side}
            data-day={day}
            aria-label={`${side === 'from' ? 'From' : 'To'}: ${day ? dayName(day) : 'pick a date'}`}
            aria-expanded={open?.side === side}
            onClick={() => setOpen(o => (o?.side !== side ? { side, n: (o?.n ?? 0) + 1 } : o.byItself ? { side, n: o.n } : null))}
            className={`h-9 px-2.5 rounded-[10px] border bg-surface text-sm text-left whitespace-nowrap tabular-nums inline-flex items-center gap-2 ${
              open?.side === side ? 'border-accent' : 'border-rule hover:bg-elevated'
            } ${day ? 'text-text-primary' : 'text-text-tertiary'} ${boxClass}`}
          >
            <DatesIcon size={16} className="text-text-tertiary" />
            {day ? formatDate(day) : 'Pick a date'}
          </button>
        </div>
      ))}
      {open && (
        <DayPicker
          key={open.n}
          from={from}
          to={to}
          onChange={onChange}
          side={open.side}
          onSide={side => setOpen({ side, n: open.n, byItself: true })}
          onClose={close}
          boxes={root}
          days={days}
        />
      )}
    </div>
  );
}

/** "Any date", to clear them. Its room is there from the start, so nothing beside it moves when a date is picked. */
function AnyDate({ from, to, onChange, className = '' }: Omit<Props, 'stacked'> & { className?: string }) {
  const any = !from && !to;
  return (
    <button
      type="button"
      onClick={() => onChange({ from: '', to: '' })}
      disabled={any}
      className={`text-sm text-accent hover:underline whitespace-nowrap ${any ? 'invisible' : ''} ${className}`}
    >
      Any date
    </button>
  );
}

/** From and to dates, and "Any date" to clear them: every screen's date filter. */
export default function DateRange({ stacked = false, ...dates }: Props) {
  if (stacked) {
    return (
      <div className="flex flex-col gap-2">
        <DateBoxes {...dates} labels={['From', 'To']} className="flex flex-col gap-2" labelClass="w-28 flex-shrink-0" boxClass="flex-1 min-w-0" />
        {(dates.from || dates.to) && <AnyDate {...dates} className="self-end" />}
      </div>
    );
  }
  // Where there isn't room for all of it they go under each other. "Any date" takes no row of its own until there's a date,
  // nor for the last of its letters, which fit in the space at the screen's edge
  return (
    <div className="flex flex-wrap items-center gap-x-2.5">
      <DateBoxes {...dates} labels={['From', 'to']} className="flex flex-wrap items-center gap-x-2.5 gap-y-2" boxClass="w-[142px]" />
      <AnyDate {...dates} className={`basis-8 grow min-w-0 max-w-max text-left ${dates.from || dates.to ? 'h-9' : 'h-0'}`} />
    </div>
  );
}

/**
 * The same in the Save window: side by side in its full width, "Any date" above them. Its room is
 * there from the start, so nothing under it moves when a date is picked.
 */
export function SaveDates({ children, ...dates }: Omit<Props, 'stacked'> & {
  /** Under them: how much there is from those dates. */
  children: ReactNode;
}) {
  return (
    <div role="group" aria-label="Dates" className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between text-sm">
        <span className="font-medium text-text-primary">Dates</span>
        <AnyDate {...dates} />
      </div>
      <DateBoxes {...dates} labels={['From', 'To']} className="flex gap-4" rowClass="flex-1 min-w-0" boxClass="flex-1 min-w-0" />
      {children}
    </div>
  );
}
