import { useEffect, useMemo, useState } from 'react';
import { sidecarCall } from '../../lib/ipc';
import { chatDates, inDates, saveWords, type ChatFilter, type SaveCount } from '../../lib/chatDates';
import type { Match } from '../../lib/matchDates';
import { plural, type ConversationFormat } from '../../lib/saveData';
import { SaveDates } from '../shared/DateRange';
import SaveDialog, { CHAT_FORMAT_NOTES, CHAT_FORMATS, ConversationModeChoice, Steady } from '../shared/SaveDialog';

/** A chat to save: its messages are counted by its id. */
interface Chat { chat_id: number; message_count: number }

interface Props<T extends Chat> {
  udid: string;
  /** Which store the chats are in: Messages' ids and WhatsApp's overlap. */
  source: 'messages' | 'whatsapp';
  /** What one of them is called: "conversation", "chat". */
  noun: string;
  title: string;
  /** What Save saves: one chat, several or all of them. Null while the list is still being read. */
  chats: T[] | null;
  /** How many messages they have in all, until the list says. */
  total?: number;
  /** The dates it opens with: the screen's Filter, or none for Save all. */
  start?: { from: string; to: string };
  /** How many messages chats have from those dates, when the screen has counted them already. */
  counted?: Map<number, number> | null;
  /** Only the messages a search found are saved: what was searched for, and every match in each chat, whatever its date. */
  found?: { query: string; matches: Map<number, Match[]> } | null;
  initial?: ConversationFormat;
  /** Several chats: one file each, or all in one. */
  mode?: 'separate' | 'merged';
  onMode?: (mode: 'separate' | 'merged') => void;
  /** `only`: the messages from the dates picked. `chats`: the ones that have any, or null while the list isn't read. */
  onSave: (format: ConversationFormat, only: ChatFilter, chats: T[] | null) => void;
  onCancel: () => void;
}

const COUNT = { messages: 'count_messages', whatsapp: 'count_whatsapp_messages' };
const CHAT_IDS = { messages: 'chat_ids', whatsapp: 'whatsapp_chat_ids' };
const MESSAGE_IDS = { messages: 'message_ids', whatsapp: 'whatsapp_message_ids' };
const NO_DATES = { from: '', to: '' };
/** Dates as wide as any, for the room the line under them needs. */
const WIDE = chatDates('2025-12-30', '2026-11-30');

/**
 * What the engine answers for `key`: undefined until it has, null when it couldn't. `waiting` only for
 * a moment: Save is off until it's known how much there is, but a slow answer doesn't keep it off.
 */
function useAnswer<T>(key: string | null, ask: () => Promise<T>, known?: T | null): { answer: T | null | undefined; waiting: boolean } {
  const [got, setGot] = useState<{ key: string; answer: T | null } | null>(key !== null && known ? { key, answer: known } : null);
  const [slow, setSlow] = useState<string | null>(null);
  useEffect(() => {
    if (key === null || got?.key === key) return;
    let live = true;
    const say = (answer: T | null) => { if (live) setGot({ key, answer }); };
    // Not at every step of a date being typed or stepped through
    const pause = setTimeout(() => ask().then(say, () => say(null)), 150);
    const late = setTimeout(() => setSlow(key), 3000);
    return () => { live = false; clearTimeout(pause); clearTimeout(late); };
  }, [key]);
  const answer = key !== null && got?.key === key ? got.answer : undefined;
  return { answer, waiting: key !== null && answer === undefined && slow !== key };
}

/**
 * The Save window for Messages and WhatsApp: from which dates, then the format. The dates start as the
 * screen's Filter has them, so Save saves what's on screen, and Save all everything, unless they're
 * changed here; and the line under them always says what will be saved. They're this save's alone: the
 * screen and its Filter stay as they are, or the next save would quietly leave messages out, and the
 * chats with none from those dates would be gone from the list.
 */
export default function ChatSaveDialog<T extends Chat>({
  udid, source, noun, title, chats, total, start = NO_DATES, counted, found, initial = 'pdf', mode, onMode, onSave, onCancel,
}: Props<T>) {
  const [range, setRange] = useState(start);
  const [format, setFormat] = useState<ConversationFormat>(initial);
  const dates = useMemo(() => chatDates(range.from, range.to), [range.from, range.to]);
  const pictures = format === 'pictures';
  const ids = chats?.map(c => c.chat_id) ?? [];
  const key = chats && `${ids.length}:${dates.key}`;

  // A search's matches are all known already, with their dates
  const matches = useMemo(() => found && new Map(ids.map(id => [
    id, (found.matches.get(id) ?? []).filter(m => inDates(m.date, dates.filter)).map(m => m.id),
  ])), [found, chats, dates.key]);
  const matchIds = matches ? [...matches.values()].flat() : undefined;

  const dated = useAnswer(dates.words && !matches ? key : null, async () => {
    const r = await sidecarCall<{ counts: Record<string, number> }>(COUNT[source], { udid, chat_ids: ids, ...dates.filter });
    return new Map(Object.entries(r.counts).map(([id, n]) => [Number(id), n]));
  }, counted);
  const sent = useAnswer(pictures ? key : null, async () => {
    const r = await sidecarCall<{ pictures: number; not_in_backup: number; videos: number; chats: number; error?: string }>(
      'count_chat_pictures', { udid, [CHAT_IDS[source]]: ids, ...(matchIds && { [MESSAGE_IDS[source]]: matchIds }), ...dates.filter },
    );
    if (r.error) throw new Error(r.error);
    return r;
  });

  // A chat with nothing from these dates makes no file; one that couldn't be counted is saved
  const counts = matches ? new Map([...matches].map(([id, m]) => [id, m.length])) : dates.words ? dated.answer : null;
  const withSome = chats && counts ? chats.filter(c => counts.get(c.chat_id) !== 0) : chats;
  const all = chats ? chats.reduce((n, c) => n + c.message_count, 0) : total ?? null;
  const of = matches ? all ?? undefined : undefined;
  const inChats = (some = 0) => (some > 0 && some < ids.length ? `in ${plural(some, noun)}` : undefined);
  const messages: SaveCount = matches || dates.words
    ? { count: counts && ids.every(id => counts.has(id)) ? ids.reduce((n, id) => n + (counts.get(id) ?? 0), 0) : null, inChats: inChats(withSome?.length), of }
    : { count: all };
  const files: SaveCount = {
    count: sent.answer?.pictures ?? null, notInBackup: sent.answer?.not_in_backup, videos: sent.answer?.videos, inChats: inChats(sent.answer?.chats), of,
  };
  const now = pictures ? files : messages;
  const nothing = now.count === 0 && (pictures || !!matches || !!dates.words);
  const waiting = pictures ? sent.waiting : dated.waiting;

  // The most it can say, in either kind of save, so what's under it stays put while dates are typed
  const most = { count: Math.max(all ?? 0, 1000), inChats: inChats(ids.length - 1), of };
  const room = [saveWords(most, WIDE), saveWords(most, WIDE, true), saveWords({ count: 0, of }, WIDE, true), saveWords({ count: 0, notInBackup: 100, of }, WIDE, true)];

  return (
    <SaveDialog
      title={title}
      choose={(
        <SaveDates from={range.from} to={range.to} onChange={setRange}>
          <p data-save-count role="status" className="text-sm text-text-secondary"><Steady show={saveWords(now, dates, pictures)} all={room} /></p>
        </SaveDates>
      )}
      formats={CHAT_FORMATS}
      format={format}
      onFormat={setFormat}
      notes={CHAT_FORMAT_NOTES}
      canSave={!nothing && !waiting}
      onSave={picked => onSave(picked, found ? { ...dates.filter, query: found.query, message_ids: matchIds } : dates.filter, withSome)}
      onCancel={onCancel}
    >
      {/* Photos go in one folder either way: the question goes, but its room stays (after the line about
          the format, which then comes straight under the formats), so Save doesn't move */}
      {mode && onMode && (
        <div className={pictures ? 'invisible order-1' : undefined}>
          <ConversationModeChoice mode={mode} onChange={onMode} noun={noun} />
        </div>
      )}
    </SaveDialog>
  );
}
