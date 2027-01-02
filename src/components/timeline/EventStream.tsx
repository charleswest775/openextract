import { Fragment, memo } from 'react';
import type { TimelineEntry } from '../../types/timeline';
import { plural } from '../../lib/saveData';
import { EVENTS, type DrawnDay } from '../../lib/streamWindow';
import { useStreamWindow } from '../../hooks/useStreamWindow';
import Space from '../shared/Space';
import TimelineEntryCard from './TimelineEntryCard';

interface Props {
  /** Every event to show, newest first. Only the ones near the screen are drawn. */
  entries: TimelineEntry[];
  /** Changes when the stream is something else (other filters, another person): back to the top. */
  resetKey: unknown;
  udid: string;
  /** 'timeline' draws centred date headings with each day's count; 'people' plain ones. */
  variant: 'timeline' | 'people';
  /** What the whole list holds, for its end: "12 messages and 3 calls". Without it, how many events. */
  what?: string;
  /** The backup is still being read, so the end of the list may not be the end. */
  loading?: boolean;
  /** Padding inside the scroll pane, and the least it may be squeezed to. */
  className?: string;
  onOpenWhatsApp?: (entry: TimelineEntry) => void;
  onOpenMessage?: (entry: TimelineEntry) => void;
}

/**
 * One continuous stream of events, grouped by day under sticky headings, for
 * the Timeline and People: newest first, with no pages to step through. Cards
 * far from the screen aren't in the page, only space as tall as they are
 * (useStreamWindow), so a stream of 100,000 is no heavier than one of 100.
 */
export default function EventStream({ entries, resetKey, udid, variant, what, loading, className = '', onOpenWhatsApp, onOpenMessage }: Props) {
  const { scrollRef, drawn, keep, onKeyDown } = useStreamWindow(entries, resetKey, EVENTS);

  return (
    <div
      ref={scrollRef}
      data-scroll-root
      // Takes the keyboard's focus itself: a card with the focus can be scrolled away and go
      tabIndex={0}
      role="region"
      aria-label="Events, newest first"
      onMouseDownCapture={e => {
        e.currentTarget.dataset.pressed = '';
        if (!e.shiftKey) keep(e.target);
      }}
      onBlur={e => { if (e.target === e.currentTarget) delete e.currentTarget.dataset.pressed; }}
      onFocusCapture={e => keep(e.target)}
      onKeyDown={onKeyDown}
      // The outline is for someone who tabbed to it, not for a key pressed after a click in it
      className={`flex-1 overflow-y-auto focus-visible:-outline-offset-2 data-[pressed]:outline-none ${className}`}
    >
      {drawn.days.map(d => (
        <Fragment key={d.day.key}>
          <Space height={d.before} />
          <Day drawn={d} entries={entries} udid={udid} variant={variant} onOpenWhatsApp={onOpenWhatsApp} onOpenMessage={onOpenMessage} />
        </Fragment>
      ))}
      <Space height={drawn.after} />
      {/* On People its page says this itself, with the name */}
      <div data-stream-end className="py-6 text-center text-sm text-text-tertiary" aria-live={variant === 'timeline' ? 'polite' : undefined}>
        {entries.length === 0 ? null
          : loading ? 'Still reading the backup…'
          : `That's all ${what || plural(entries.length, 'event')}`}
      </div>
    </div>
  );
}

function Day({ drawn: { day, runs, after }, entries, udid, variant, onOpenWhatsApp, onOpenMessage }: {
  drawn: DrawnDay;
  entries: TimelineEntry[];
  udid: string;
  variant: 'timeline' | 'people';
  onOpenWhatsApp?: (entry: TimelineEntry) => void;
  onOpenMessage?: (entry: TimelineEntry) => void;
}) {
  const total = day.end - day.start;
  return (
    // Every card has its space under it, and the last one's is taken back here (CARD_GAP). Margins that came
    // and went with what's drawn would stop the browser from keeping the page still.
    <section aria-label={day.label} className="-mb-1.5">
      {variant === 'timeline' ? (
        <div data-day-heading className="sticky top-0 z-10 bg-base flex items-center gap-2.5 pt-3.5 pb-2">
          <div className="flex-1 h-px bg-rule" />
          <h3 className="text-sm font-semibold text-text-primary whitespace-nowrap">{day.label}</h3>
          <span className="text-[13px] text-text-tertiary whitespace-nowrap">{plural(total, 'event')}</span>
          <div className="flex-1 h-px bg-rule" />
        </div>
      ) : (
        <div data-day-heading className="sticky top-0 z-10 bg-base pt-4 pb-2">
          <h3 className="text-sm font-semibold text-text-primary">{day.label}</h3>
        </div>
      )}
      <div role="list">
        {runs.flatMap(run => [
          // Named for the card after it: a block that kept its name would be moved, and the cards with it
          <Space key={`before ${entries[run.from].id}`} height={run.before} />,
          ...entries.slice(run.from, run.to).map((entry, n) => (
            <Row
              key={entry.id}
              entry={entry}
              place={run.from + n - day.start + 1}
              total={total}
              udid={udid}
              onOpenWhatsApp={onOpenWhatsApp}
              onOpenMessage={onOpenMessage}
            />
          )),
        ])}
        <Space key="after" height={after} />
      </div>
    </section>
  );
}

/** One card, with where it is in its day for screen readers, which can't count the ones that aren't drawn. */
const Row = memo(function Row({ entry, place, total, udid, onOpenWhatsApp, onOpenMessage }: {
  entry: TimelineEntry;
  place: number;
  total: number;
  udid: string;
  onOpenWhatsApp?: (entry: TimelineEntry) => void;
  onOpenMessage?: (entry: TimelineEntry) => void;
}) {
  return (
    <div role="listitem" aria-posinset={place} aria-setsize={total} className="pb-1.5">
      <TimelineEntryCard entry={entry} udid={udid} onOpenWhatsApp={onOpenWhatsApp} onOpenMessage={onOpenMessage} />
    </div>
  );
});
