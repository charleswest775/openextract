import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { ChevronRightIcon } from './Icons';
import {
  dayFrom, dayIn, dayName, firstWeekday, monthBeside, monthFrom, monthGrid, monthIn, monthName, monthOf, monthsOf, pickLimits, pickedDates,
  shortMonth, startingDay, weekdayLetters, wholeOf, yearsListed, type BackupDays,
} from '../../lib/pickDay';

export type DateSide = 'from' | 'to';

interface Props {
  from: string;
  to: string;
  onChange: (range: { from: string; to: string }) => void;
  /** Which of the two is being picked: From moves on to To by itself. */
  side: DateSide;
  onSide?: (side: DateSide) => void;
  /** With no boxes for the two (GoToDate): a start picked begins afresh, and "Any date" clears both. */
  alone?: boolean;
  onClose: () => void;
  /** The boxes it's for: it opens under them. */
  boxes: RefObject<HTMLElement>;
  days: BackupDays | null;
}

const GAP = 6;

/**
 * The calendar under From and To: a month, then a day, and then the same for the end, without closing
 * in between. There's nothing to type. The boxes used to take typing, and a date typed by half
 * ("mm/01/12025", from a click in the middle of one) was quietly no date at all: the screen still said
 * "from these dates", and more was saved than asked for.
 *
 * "All of 2024" and "All of March 2026" set both ends at once.
 *
 * It keeps one size and one place whatever it shows, so each click finds what it was aimed at. Only
 * the years the backup has anything from are listed.
 */
export default function DayPicker({ from, to, onChange, side, onSide, alone = false, onClose, boxes, days }: Props) {
  // As it was when it opened: the backup can still be being read, and the list would change under the pointer
  const [whole] = useState(() => pickLimits(days, [from, to]));
  const limits = useMemo(() => (side === 'to' && from > whole.first ? { ...whole, first: from } : whole), [whole, side, from]);
  const picked = side === 'from' ? from : to;
  const start = picked || (side === 'to' ? from : '');
  // The one that's open; in the list of months, the one the keyboard is on
  const [month, setMonth] = useState(() => monthOf(start || whole.last));
  const [view, setView] = useState<'months' | 'days'>(start ? 'days' : 'months');
  // The day the keyboard is on
  const [at, setAt] = useState<string | null>(() => startingDay(monthOf(start || whole.last), limits, start));
  const box = useRef<HTMLDivElement>(null);
  const weekStart = useMemo(() => firstWeekday(), []);

  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const put = () => {
      const [b, me] = [boxes.current?.getBoundingClientRect(), box.current?.getBoundingClientRect()];
      if (!b || !me) return;
      const under = b.bottom + GAP, over = b.top - GAP - me.height, lowest = window.innerHeight - me.height - GAP;
      const top = under <= lowest ? under : over >= GAP ? over : Math.max(GAP, lowest);
      const left = Math.max(GAP, Math.min(b.left, window.innerWidth - me.width - GAP));
      setPlace(p => (p && p.left === left && p.top === top ? p : { left, top }));
    };
    put();
    window.addEventListener('resize', put);
    window.addEventListener('scroll', put, true);
    return () => { window.removeEventListener('resize', put); window.removeEventListener('scroll', put, true); };
  }, [boxes]);

  // The keyboard starts where the picking does, and follows it
  const stay = useRef(false);
  useEffect(() => {
    if (!place) return;
    if (stay.current) { stay.current = false; return; }
    const list = box.current;
    list?.querySelector<HTMLElement>(`[data-pick="${view === 'days' ? at : month}"]`)?.focus({ preventScroll: view === 'days' });
  }, [view, at, month, side, place !== null]);

  function show(next: string) {
    setMonth(next);
    setAt(startingDay(next, limits, picked || undefined));
    setView('days');
  }

  /** The arrows beside the month: pressed again and again, so the keyboard stays on them. */
  function turn(next: string | null) {
    if (!next) return;
    stay.current = true;
    show(next);
  }

  function pick(day: string) {
    const next = alone && side === 'from' ? { from: day, to: '' } : pickedDates(side, day, { from, to });
    onChange(next);
    if (side !== 'from' || next.to) return onClose();
    // On to the end: the same month, which can be the same day
    setMonth(monthOf(day));
    setAt(day);
    onSide?.('to');
  }

  function onDayKey(e: KeyboardEvent) {
    if (!at) return;
    const next = dayFrom(at, e.key, limits);
    if (next === at) { if (/^(Arrow|Page)/.test(e.key)) e.preventDefault(); return; }
    e.preventDefault();
    setMonth(monthOf(next));
    setAt(next);
  }

  function onMonthKey(e: KeyboardEvent) {
    if (!/^Arrow/.test(e.key) || !(e.target as HTMLElement).matches('.grid *')) return;
    e.preventDefault();
    setMonth(monthFrom(month, e.key, limits));
  }

  /** Both ends in one click. Most people who wanted a month or a year looked for this first. */
  const allOf = (period: string, label: string) => (
    <button
      type="button"
      data-pick={`all-${period}`}
      onClick={() => { onChange(wholeOf(period)); onClose(); }}
      className="text-sm text-accent hover:underline whitespace-nowrap focus-visible:-outline-offset-2"
    >
      {label}
    </button>
  );

  const name = side === 'from' ? 'From' : 'To';
  const any = alone && !from && !to; // nothing to clear
  const [earlier, later] = [monthBeside(month, -1, limits), monthBeside(month, 1, limits)];
  const arrow = 'w-9 h-9 rounded-full flex items-center justify-center text-text-secondary hover:bg-elevated disabled:opacity-30 disabled:hover:bg-transparent';

  return (
    <div
      ref={box}
      data-day-picker={side}
      role={alone ? 'dialog' : 'group'}
      aria-modal={alone || undefined}
      aria-label={alone ? 'Pick dates' : `${name}: pick a date`}
      className="fixed z-[60] w-[290px] max-h-[calc(100vh-12px)] overflow-y-auto rounded-2xl bg-surface border border-rule p-4 flex flex-col gap-2"
      style={{ boxShadow: '0 16px 40px rgba(30,26,22,0.22)', visibility: place ? 'visible' : 'hidden', left: place?.left ?? 0, top: place?.top ?? 0 }}
    >
      <p role="status" className="text-sm text-text-secondary">
        <span className="font-medium text-text-primary">{name}</span>: pick a {view === 'months' ? 'month' : 'day'}
      </p>
      <div className="h-[278px] flex flex-col">
        {view === 'months' ? (
          <div data-months className="flex-1 overflow-y-auto -mr-2 pr-2" onKeyDown={onMonthKey}>
            {yearsListed(limits).map(year => (
              <section key={year} aria-label={String(year)} className="pb-2">
                <div className="sticky top-0 bg-surface flex items-baseline justify-between text-sm py-1">
                  <h3 className="font-medium text-text-primary">{year}</h3>
                  {side === 'from' && allOf(String(year), `All of ${year}`)}
                </div>
                <div className="grid grid-cols-6 gap-0.5">
                  {monthsOf(year).map(m => {
                    const on = [from, to].some(d => d && monthOf(d) === m);
                    return (
                      <button
                        key={m}
                        type="button"
                        data-pick={m}
                        aria-label={monthName(m)}
                        // One stop for Tab, as the days are
                        tabIndex={m === month ? 0 : -1}
                        disabled={!monthIn(m, limits)}
                        onClick={() => show(m)}
                        className={`h-9 rounded-lg text-sm focus-visible:-outline-offset-2 disabled:opacity-30 ${on ? 'bg-accent-wash text-accent font-medium' : 'text-text-primary enabled:hover:bg-elevated'}`}
                      >
                        {shortMonth(m)}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between h-9">
              <button type="button" aria-label="Month before" className={arrow} disabled={!earlier} onClick={() => turn(earlier)}>
                <ChevronRightIcon size={18} className="rotate-180" />
              </button>
              <button
                type="button"
                data-pick="months"
                title="Pick another month or year"
                onClick={() => setView('months')}
                className="h-9 px-3 rounded-full text-sm font-medium text-text-primary hover:bg-elevated inline-flex items-center gap-1"
              >
                {monthName(month)}
                <ChevronRightIcon size={14} className="rotate-90 text-text-tertiary" />
              </button>
              <button type="button" aria-label="Month after" className={arrow} disabled={!later} onClick={() => turn(later)}>
                <ChevronRightIcon size={18} />
              </button>
            </div>
            <div aria-hidden="true" className="grid grid-cols-7 text-center text-xs text-text-tertiary h-[26px] items-center">
              {weekdayLetters(weekStart).map(d => <span key={d.long}>{d.short}</span>)}
            </div>
            <div className="grid grid-cols-7" onKeyDown={onDayKey}>
              {monthGrid(month, weekStart).map((day, i) => {
                if (!day) return <span key={i} className="h-9" />;
                const end = day === from || day === to;
                const between = !!from && !!to && day > from && day < to;
                return (
                  <button
                    key={day}
                    type="button"
                    data-pick={day}
                    aria-label={dayName(day)}
                    aria-pressed={end}
                    tabIndex={day === at ? 0 : -1}
                    disabled={!dayIn(day, limits)}
                    onClick={() => pick(day)}
                    className={`h-9 text-sm tabular-nums focus-visible:-outline-offset-2 disabled:opacity-30 ${
                      end ? 'rounded-full bg-accent text-white font-medium' : between ? 'bg-accent-wash text-text-primary' : 'rounded-full text-text-primary enabled:hover:bg-elevated'
                    }`}
                  >
                    {Number(day.slice(8))}
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>
      <div className="flex items-baseline justify-between gap-3">
        <button
          type="button"
          data-pick="none"
          disabled={any}
          onClick={() => { onChange(side === 'from' ? { from: '', to: alone ? '' : to } : { from, to: '' }); onClose(); }}
          className={`self-start text-sm text-accent hover:underline ${any ? 'invisible' : ''}`}
        >
          {side === 'to' ? 'No end date' : alone ? 'Any date' : 'No start date'}
        </button>
        {side === 'from' && view === 'days' && allOf(month, `All of ${monthName(month)}`)}
      </div>
    </div>
  );
}
