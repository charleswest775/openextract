import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { byDay, timeLabel } from '../../lib/activity';
import { backupWords, computerWords, howLong, type DetailPart } from '../../lib/feedback';
import type { ActivityItem, FeedbackDiagnostics } from '../../types';

/**
 * What a report or a thank-you will tell Charles, laid out to be read: a card per part, in
 * everyday words, each of which can be left out, and the exact text one click away. The
 * text is what's sent; these cards are the same facts, put kindly.
 */

/** A card with a title and an Include / Left out switch (none when `included` is undefined). */
export function PartCard({ title, included, onToggle, children }: {
  title: string;
  included?: boolean;
  onToggle?: () => void;
  children: ReactNode;
}) {
  const off = included === false;
  return (
    <section className="rounded-xl border border-border-default bg-surface px-4 py-3">
      <div className="flex items-center gap-3">
        <h3 className={`flex-1 text-sm font-medium ${off ? 'text-text-tertiary' : 'text-text-primary'}`}>{title}</h3>
        {included !== undefined && (
          <button
            type="button"
            role="switch"
            aria-checked={included}
            aria-label={`Include ${title.toLowerCase()}`}
            onClick={onToggle}
            className={`text-xs rounded-full px-2.5 py-0.5 border transition-colors ${
              included
                ? 'border-accent-line bg-accent-wash text-accent'
                : 'border-border-default text-text-tertiary hover:text-text-secondary'
            }`}
          >
            {included ? 'Included' : 'Left out'}
          </button>
        )}
      </div>
      {off
        ? <p className="text-[13px] text-text-tertiary mt-1">Left out. This part won't be sent.</p>
        : <div className="mt-1.5 text-[13px] text-text-secondary leading-relaxed">{children}</div>}
    </section>
  );
}

/** The day-by-day list of what someone did. With `onLeaveOut`, each line can be taken out. */
export function ActivityList({ items, onLeaveOut, maxHeight = 'max-h-56' }: {
  items: ActivityItem[];
  onLeaveOut?: (index: number) => void;
  maxHeight?: string;
}) {
  if (!items.length) return <p className="text-[13px] text-text-tertiary">Nothing here yet.</p>;
  return (
    <div className={`${maxHeight} overflow-y-auto -mx-1 px-1`}>
      {byDay(items).map(day => (
        <div key={day.label} className="mb-2 last:mb-0">
          <div className="text-[11px] uppercase tracking-wide text-text-tertiary mb-1">{day.label}</div>
          <ul>
            {day.items.map(item => (
              <li key={item.index} className="group flex items-baseline gap-3 py-0.5">
                <span className="w-16 flex-shrink-0 text-xs tabular-nums text-text-tertiary">{timeLabel(item.t)}</span>
                <span className={`flex-1 text-[13px] leading-snug ${item.trouble ? 'text-text-primary' : 'text-text-secondary'}`}>
                  {item.trouble && <span className="inline-block w-1.5 h-1.5 rounded-full bg-apple-warning mr-1.5 align-middle" aria-hidden="true" />}
                  {item.text}
                </span>
                {onLeaveOut && (
                  <button
                    type="button"
                    onClick={() => onLeaveOut(item.index)}
                    className="flex-shrink-0 text-text-tertiary opacity-40 group-hover:opacity-100 focus:opacity-100 hover:text-text-primary"
                    aria-label={`Leave out: ${item.text}`}
                    title="Leave this out"
                  >
                    <X size={13} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

/** The report's details as cards. `omit` holds the parts left out. */
export function DetailCards({ d, omit, onToggle }: {
  d: FeedbackDiagnostics;
  omit: ReadonlySet<DetailPart>;
  onToggle: (part: DetailPart) => void;
}) {
  const card = (part: DetailPart) => ({ included: !omit.has(part), onToggle: () => onToggle(part) });
  const backup = backupWords(d);
  const errors = d.recentErrors.slice(-6).reverse();
  const troubleAreas = d.failedAreas ?? [];
  const worked = d.loadedAreas ?? [];
  const slow = d.slowCalls ?? [];

  return (
    <div className="flex flex-col gap-2">
      <PartCard title="Your computer">
        {computerWords(d)}. You're using OpenExtract {d.appVersion}.
      </PartCard>

      <PartCard title="The backup you had open" {...card('backup')}>
        {backup ?? 'No backup was open.'}
      </PartCard>

      {d.reportedError && (
        <PartCard title="The message you saw" {...card('shown')}>
          <Quote>{d.reportedError}</Quote>
        </PartCard>
      )}

      {(errors.length > 0 || troubleAreas.length > 0) && (
        <PartCard title="What went wrong" {...card('trouble')}>
          {troubleAreas.length > 0 && (
            <p className="mb-1.5">OpenExtract had trouble with {list(troubleAreas)}.</p>
          )}
          {errors.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {errors.map((e, i) => (
                <li key={i}>
                  <div className="text-xs text-text-tertiary mb-0.5">
                    {e.area ?? 'Behind the scenes'} · {timeLabel(Date.parse(e.at))}
                    {e.count > 1 ? ` · happened ${e.count} times` : ''}
                  </div>
                  <Quote>{e.message.split('\n')[0].slice(0, 220)}</Quote>
                </li>
              ))}
            </ul>
          )}
        </PartCard>
      )}

      {slow.length > 0 && (
        <PartCard title="What was slow" {...card('slow')}>
          <ul>
            {slow.map(c => (
              <li key={c.method}>
                {c.area ?? 'Something behind the scenes'} took {howLong(c.ms)}{c.count > 1 ? ` (${c.count} times)` : ''}
              </li>
            ))}
          </ul>
        </PartCard>
      )}

      {worked.length > 0 && (
        <PartCard title="What worked" {...card('worked')}>
          {list(worked)} opened fine.
        </PartCard>
      )}

      {d.logExcerpt.trim() && (
        <PartCard title="Technical notes" {...card('log')}>
          <Disclosure label="Show the notes">
            <p className="text-xs text-text-tertiary mb-1.5">
              Notes OpenExtract keeps about its own errors. They're technical, but there's nothing from your backup in them.
            </p>
            <pre className="text-[11px] font-mono whitespace-pre-wrap break-words text-text-secondary">{d.logExcerpt}</pre>
          </Disclosure>
        </PartCard>
      )}
    </div>
  );
}

/** "See exactly what will be sent": the text, word for word. */
export function SentText({ text }: { text: string }) {
  return (
    <Disclosure label="See exactly what will be sent">
      <pre className="mt-2 rounded-lg bg-elevated px-3 py-2.5 text-[11px] font-mono leading-relaxed whitespace-pre-wrap break-words text-text-secondary max-h-64 overflow-y-auto">
        {text}
      </pre>
    </Disclosure>
  );
}

export function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        {label}
      </button>
      {open && children}
    </div>
  );
}

function Quote({ children }: { children: ReactNode }) {
  return (
    <blockquote className="border-l-2 border-border-strong pl-2.5 text-[13px] text-text-primary break-words">
      {children}
    </blockquote>
  );
}

/** "Messages", "Messages and Photos", "Messages, Photos and Notes". */
function list(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}
