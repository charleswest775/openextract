import type { ActivityItem, ActivitySummary } from '../types';

/**
 * The activity log in the window (electron/activityLog.ts makes the sentences): grouped by
 * day for showing, and as the plain text that goes to Charles when someone includes it.
 */

/** "Today", "Yesterday", or "Sunday, November 29". */
export function dayLabel(t: number, now: number = Date.now()): string {
  const d = new Date(t);
  const today = new Date(now);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const daysAgo = Math.round((startOf(today) - startOf(d)) / 86_400_000);
  if (daysAgo === 0) return 'Today';
  if (daysAgo === 1) return 'Yesterday';
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

/** "8:05 AM". */
export function timeLabel(t: number): string {
  return new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

export interface ActivityDay {
  label: string;
  items: (ActivityItem & { index: number })[];
}

/** Entries grouped by day, oldest first, each keeping its place in `items` (to leave it out). */
export function byDay(items: ActivityItem[], now: number = Date.now()): ActivityDay[] {
  const days: ActivityDay[] = [];
  items.forEach((item, index) => {
    const label = dayLabel(item.t, now);
    if (days.at(-1)?.label !== label) days.push({ label, items: [] });
    days.at(-1)!.items.push({ ...item, index });
  });
  return days;
}

/** What goes to Charles: a line per entry under each day, e.g. "Today\n  8:05 AM  Looked at Photos". */
export function activityText(items: ActivityItem[], now: number = Date.now()): string {
  return byDay(items, now)
    .map(day => [day.label, ...day.items.map(i => `  ${timeLabel(i.t)}  ${i.text}`)].join('\n'))
    .join('\n\n');
}

/** A thank-you's summary as text: "Over 3 days:\n- Opened a backup twice\n…". */
export function summaryText(summary: ActivitySummary, keep: boolean[] = []): string {
  const lines = summary.lines.filter((_, i) => keep[i] !== false);
  if (!lines.length) return '';
  const over = summary.days === 1 ? 'In one day' : `Over ${summary.days} days`;
  return [`${over}:`, ...lines.map(l => `- ${l}`)].join('\n');
}
