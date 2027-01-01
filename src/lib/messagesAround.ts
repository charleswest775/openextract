import type { TimelineEntry } from '../types/timeline';

const chatOf = (e: TimelineEntry) => e.message?.chatId ?? e.whatsapp?.chatId;
const idOf = (e: TimelineEntry) => Number(e.id.slice(e.id.indexOf(':') + 1));

/** As its chat reads: WhatsApp's by arrival, and what came at the same moment by id. */
function asRead(a: TimelineEntry, b: TimelineEntry): number {
  return (a.whatsapp?.sort ?? -1) - (b.whatsapp?.sort ?? -1)
    || (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : idOf(a) - idOf(b));
}

/** The messages said just before and just after a found one in its chat, as far as they've been read, oldest first. */
export function messagesAround(entries: TimelineEntry[], found: TimelineEntry, most = 5): { before: TimelineEntry[]; after: TimelineEntry[] } {
  const chat = entries.filter(e => e.type === found.type && chatOf(e) === chatOf(found)).sort(asRead);
  const at = chat.findIndex(e => e.id === found.id);
  return at === -1 ? { before: [], after: [] } : { before: chat.slice(Math.max(0, at - most), at), after: chat.slice(at + 1, at + 1 + most) };
}
