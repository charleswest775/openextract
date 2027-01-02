import { useState, useEffect, useRef, useMemo, type ComponentType, type ReactNode } from 'react';
import { ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react';
import { SELECT_NOTE } from '../../lib/goTo';
import { sidecarCall } from '../../lib/ipc';
import { ANY_DATE, chatDates, inDates, thatMatch, type ChatDates, type ChatFilter, type DateFilter } from '../../lib/chatDates';
import { formatDate, formatRelative } from '../../lib/dates';
import { chatDays, nearestTo, type ReadPage } from '../../lib/goToDay';
import { formatPhone } from '../../lib/people';
import { countOthers, otherConversations, type OtherConversation } from '../../lib/splitConversations';
import { datedMatches, matchWords, newestMatchDates } from '../../lib/matchDates';
import { LinesIcon } from '../shared/Icons';
import type { AttachmentProps, BubbleMessage, MapPreviewProps } from './ChatBubble';
import ChatThread, { type Opened, type ThreadHandle } from './ChatThread';
import GoToDate from './GoToDate';
import SplitConversationNote from './SplitConversationNote';
import { ChatOfFiles, MessagesAttachment } from './MediaAttachment';
import DateRange from '../shared/DateRange';
import PageHeader from '../shared/PageHeader';
import EmptyState from '../shared/EmptyState';
import OrganicLoader from '../shared/OrganicLoader';
import Highlight from '../shared/Highlight';
import { ReportProblemButton } from '../shared/Feedback';
import { SaveButton, SaveButtons, type SaveScope } from '../shared/SaveDialog';
import ChatSaveDialog from './ChatSaveDialog';
import ChatMediaView, { mediaPickId, useChatMedia } from './ChatMediaView';
import { useListKeys } from '../../hooks/useListKeys';
import { useSaid } from '../../hooks/useSaid';
import { pickedWords, usePicks } from '../../hooks/usePicks';
import { useSaveAction } from '../../hooks/useSaveAction';
import { firstKind, inBackup, mediaCounts, picturesShown, saveShownLabel, sortByKind, type MediaKind } from '../../lib/chatMedia';
import type { BackupIndex } from '../../hooks/useTimeline';
import type { TimelineEntry, TimelineEntryType } from '../../types/timeline';
import {
  plural, saveChatMedia, saveConversation, saveConversations, type ConversationFormat, type SaveResult,
} from '../../lib/saveData';
import { matches, matchesTerms, parseQuery, haystack, type Term } from '../../lib/search';
import type { Icon } from './sections';
import type { WhatsAppSearchHit } from '../../types/whatsapp';

/** A message the engine's whole-store search found (search_whatsapp_messages). */
export type FoundMessage = WhatsAppSearchHit;

/** A conversation as the list shows it: Messages' shape; WhatsApp's chats add the optional fields. */
export interface ChatListItem {
  chat_id: number;
  chat_identifier: string;
  display_name: string;
  service: string;
  /** Its messages, as every screen counts them: reactions aren't messages. */
  message_count: number;
  last_message_date: string | null;
  last_message_preview: string;
  is_group: boolean;
  /** WhatsApp: the other person's number in a one-to-one chat. */
  handle?: string;
  chat_type?: string;
  archived?: boolean;
}

/**
 * Where a two-pane chat screen reads from: Messages (sms.db) or WhatsApp
 * (ChatStorage.sqlite). Both page the same way (offsets count back from the
 * newest message, each page oldest first), but their ids collide, so every
 * call, index entry and saved file goes through the source's own names and
 * never the other's.
 */
export interface ChatSource {
  /** The feedback area and the area a save is counted under. */
  area: 'messages' | 'whatsapp';
  title: string;
  icon: Icon;
  rpc: { list: string; page: string; offset: string; count: string };
  /** This source's entries in the shared index, for the "still reading" note. */
  entryType: TimelineEntryType;
  stillReading: string;
  /** Message ids the search matches, per chat, in the order the chat reads. */
  hitsByChat: (entries: TimelineEntry[], terms: Term[]) => Map<number, number[]>;
  /**
   * When the shared index couldn't hold every message: the engine searches
   * the whole store instead, and the hits it finds are added to the index's.
   * Without it (Messages) the screen searches the index only.
   */
  fullSearch?: {
    /** The index stopped short of this source's messages. */
    capped: (index: BackupIndex) => boolean;
    /** Every message in the store the query finds; rejects with why it couldn't search. */
    search: (udid: string, query: string) => Promise<FoundMessage[]>;
    /** The index's hits plus what the engine found, per chat, in reading order. */
    merge: (indexHits: Map<number, number[]>, found: FoundMessage[], terms: Term[]) => Map<number, number[]>;
    /** The line over the list while it searches, and once it has. */
    searching: string;
    searched: string;
  };
  /** What one item in the list is called: "conversation", "chat". */
  noun: string;
  name: (c: ChatListItem) => string;
  /** What the list's search matches a chat on besides its messages: what its row shows. */
  listMatchFields: (c: ChatListItem) => (string | null | undefined)[];
  /** What a row says after its message count, each after a " · ". */
  rowDetails: (c: ChatListItem) => string[];
  /** What the open chat's header says after its message count. */
  headerDetails: (c: ChatListItem) => string[];
  /**
   * The store keeps one person's one-to-one messages in more than one
   * conversation (Messages: their number and their email; iMessage and SMS), so
   * the header says how many more are in the others (SplitConversationNote).
   */
  splitConversations?: boolean;
  saveOneLabel: string;
  saveOneTitle: (name: string) => string;
  /** What its messages are called in a Save window's title: "messages", "WhatsApp messages". */
  messages: string;
  /** `only`: the messages from the Save window's dates, or the ones a search found (chatDates.ts); left out, the whole chat. */
  saveOne: (udid: string, c: ChatListItem, format: ConversationFormat, only?: ChatFilter) => Promise<SaveResult | null>;
  saveMany: (
    udid: string, cs: ChatListItem[], format: ConversationFormat, mode: 'separate' | 'merged', only?: ChatFilter,
  ) => Promise<SaveResult | null>;
  /**
   * The whole screen when there are no chats at all: why, calmly, or the
   * error with a Report button. Without it (Messages) the list says so in a line.
   */
  emptyScreen?: (emptyReason: string | null, error: string | null) => ReactNode;
  bubble: {
    variant: 'messages' | 'whatsapp';
    Attachment?: ComponentType<AttachmentProps>;
    MapPreview?: ComponentType<MapPreviewProps>;
  };
}

// sms.db messages the search matches, per conversation, oldest first
function messageHits(entries: TimelineEntry[], terms: Term[]): Map<number, number[]> {
  const by = new Map<number, number[]>();
  if (terms.length === 0) return by;
  for (const e of entries) {
    if (e.type !== 'message' || e.message?.chatId == null || !e.message.text) continue;
    if (!matchesTerms(haystack([e.message.text]), terms)) continue;
    const list = by.get(e.message.chatId) ?? [];
    list.push(Number(e.id.slice('message:'.length)));
    by.set(e.message.chatId, list);
  }
  // The index is newest first; step through a conversation oldest first, like reading it
  for (const list of by.values()) list.reverse();
  return by;
}

export const MESSAGES_SOURCE: ChatSource = {
  area: 'messages',
  title: 'Messages',
  icon: LinesIcon,
  rpc: { list: 'list_conversations', page: 'get_messages', offset: 'get_message_offset', count: 'count_messages' },
  entryType: 'message',
  stillReading: 'Still reading messages, more may match…',
  hitsByChat: messageHits,
  noun: 'conversation',
  name: c => c.display_name || c.chat_identifier,
  // A conversation's identifier is its number or email, which its row shows when it has no name
  listMatchFields: c => [c.display_name, c.chat_identifier],
  rowDetails: c => [c.service !== 'iMessage' ? c.service : '', c.is_group ? 'Group' : ''].filter(Boolean),
  headerDetails: c => (c.is_group ? ['Group'] : []),
  splitConversations: true,
  saveOneLabel: 'Save conversation',
  saveOneTitle: name => `Save your conversation with ${name}`,
  messages: 'messages',
  saveOne: saveConversation,
  saveMany: saveConversations,
  bubble: { variant: 'messages', Attachment: MessagesAttachment },
};

interface PageResult {
  messages: BubbleMessage[];
  /** What the offsets count, up to the end of the conversation: Messages' reactions too. */
  total: number;
  /** Messages: how many messages there are, without the reactions. */
  message_total?: number;
  next_offset: number;
  error?: string;
}

/** What the list call answers, for either source. */
export interface ChatListResult {
  conversations?: ChatListItem[];
  error?: string;
  empty_reason?: string;
}

/**
 * The engine's answer for the list, read the voicemail way: a reason
 * (not_in_backup, no_records) is a calm empty, unsupported_format says why in
 * place of the list, and only an error with no reason is a store that
 * couldn't be read (shown with a Report button).
 */
export function readChatList(result: ChatListResult | null | undefined): {
  conversations: ChatListItem[];
  emptyReason: string | null;
  unreadableNote: string | null;
  listError: string | null;
} {
  return {
    conversations: Array.isArray(result?.conversations) ? result.conversations : [],
    emptyReason: result?.empty_reason ?? null,
    unreadableNote: result?.empty_reason === 'unsupported_format' ? result.error ?? null : null,
    listError: result?.error && !result.empty_reason ? result.error : null,
  };
}

/** What the list says when it shows no chats and hasn't failed. */
export function emptyListText(o: {
  nouns: string; total: number; query: string; unreadableNote: string | null; dates?: string;
}): string {
  if (o.total === 0) return o.unreadableNote ?? `No ${o.nouns} in this backup`;
  if (o.dates && !o.query) return `No ${o.nouns} with messages ${o.dates}`;
  return o.query ? `No messages match "${o.query}"` : `No ${o.nouns} match`;
}

/**
 * The chats the list shows. While searching: those with a match, those whose
 * row matches, and the chat opened from elsewhere (a search result, People)
 * for as long as the search it was opened with stays, so the screen doesn't
 * move away from the message it was asked to show while the index is still
 * being read. The filters apply to every chat: with dates, only the chats that have
 * messages from them, and "at least" counts those messages.
 */
export function visibleChats(conversations: ChatListItem[], o: {
  query: string;
  hitsByChat: Map<number, number[]>;
  listMatchFields: (c: ChatListItem) => (string | null | undefined)[];
  keptChat: number | null;
  minMessageCount: number;
} & ShownDates): ChatListItem[] {
  return conversations.filter((c) => {
    if (o.query && c.chat_id !== o.keptChat && !o.hitsByChat.has(c.chat_id)
      && !matches(o.query, ...o.listMatchFields(c))) return false;
    const shown = messagesShown(c, o);
    if (o.minMessageCount > 0 && (shown ?? c.message_count) < o.minMessageCount) return false;
    if (o.dates.words && shown === 0) return false;
    // Not counted yet: a chat whose last message is from before the dates has none from them
    return shown !== null || inDates(c.last_message_date, { date_from: o.dates.filter.date_from });
  });
}

/** The dates a chat screen shows, and how many messages each chat has from them (null until they're counted). */
export interface ShownDates {
  dates: ChatDates;
  counts: Map<number, number> | null;
}

/** How many of a chat's messages the screen shows: all of them, or those from the dates; null while that isn't known. */
export function messagesShown(c: ChatListItem, { dates, counts }: ShownDates): number | null {
  return dates.words ? counts?.get(c.chat_id) ?? null : c.message_count;
}

/**
 * A search that hides the open chat opens the first chat that matches: the
 * chat to open, or null to stay.
 */
export function chatAfterSearch(visible: ChatListItem[], activeChat: number | null, query: string): number | null {
  if (!query || activeChat === null || visible.length === 0) return null;
  return visible.some(c => c.chat_id === activeChat) ? null : visible[0].chat_id;
}

/**
 * The chat to open once the dates change: the one the person was reading if it has messages
 * from them, else the one open now, else the first that has any. Null when none has.
 */
export function chatForDates(visible: ChatListItem[], reading: number | null, activeChat: number | null): number | null {
  const has = (id: number | null) => visible.some(c => c.chat_id === id);
  return has(reading) ? reading : has(activeChat) ? activeChat : visible[0]?.chat_id ?? null;
}

/**
 * The chats a Select-mode save writes: the ticked ones the list still shows for the filters
 * (a chat with nothing from the dates has nothing on screen to save). The search box doesn't
 * narrow it: a ticked chat stays ticked while you search for the next one.
 */
export function chatsToSave(conversations: ChatListItem[], selected: Set<number>, o: {
  listMatchFields: (c: ChatListItem) => (string | null | undefined)[];
  minMessageCount: number;
} & ShownDates): ChatListItem[] {
  return visibleChats(conversations.filter(c => selected.has(c.chat_id)), {
    ...o, query: '', hitsByChat: new Map(), keptChat: null,
  });
}

/**
 * How many messages Save takes from these chats while a search is on, when it takes only the ones
 * that match; null when it takes the chats whole. Only chats that are in the list for what's said
 * in them: one whose name (or number) matches is what the person was looking for, and one ticked
 * before this search has nothing to do with it. Nor when every message matches.
 */
export function matchesToSave(chats: ChatListItem[], { query, hitsByChat, listMatchFields }: {
  query: string;
  hitsByChat: Map<number, number[]>;
  listMatchFields: (c: ChatListItem) => (string | null | undefined)[];
}): number | null {
  if (!query || chats.length === 0) return null;
  let found = 0, all = 0;
  for (const c of chats) {
    const hits = hitsByChat.get(c.chat_id)?.length ?? 0;
    if (hits === 0 || matches(query, ...listMatchFields(c))) return null;
    found += hits;
    all += c.message_count;
  }
  return found < all ? found : null;
}

const PAGE_SIZE = 200;
const LOAD_MORE_SIZE = 200;

export interface MessageExplorerProps {
  udid: string;
  /** Every message in the backup, read once: what the search box matches against. */
  index: BackupIndex;
  /** What the top search box holds: conversations without a match are hidden, matches are marked. */
  query: string;
  /** Open this conversation instead of the most recent one. */
  openChatId?: number | null;
  /** Open the conversation at this message (a search result) instead of at its newest. */
  openMessageId?: number | null;
  /** Opens People at whoever has this number or email. */
  onOpenPerson?: (identifier: string) => void;
}

interface Props extends MessageExplorerProps {
  /** Messages unless told otherwise. */
  source?: ChatSource;
}

export default function MessageExplorer({ udid, index, query, openChatId, openMessageId, onOpenPerson, source = MESSAGES_SOURCE }: Props) {
  const [conversations, setConversations] = useState<ChatListItem[]>([]);
  const [messages, setMessages] = useState<BubbleMessage[]>([]);
  const [activeChat, setActiveChat] = useState<number | null>(null);
  // How many messages the open conversation has (from the dates shown); null until it has been read
  const [totalMessages, setTotalMessages] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  // Opened partway down a long conversation: there are newer messages below
  const [hasNewer, setHasNewer] = useState(false);
  const [loading, setLoading] = useState(false);
  // Why there are no conversations, when the engine can't read this sms.db (iOS 5 and earlier)
  const [unreadableNote, setUnreadableNote] = useState<string | null>(null);
  // The list has been asked for once: until then, nothing says it's empty
  const [listLoaded, setListLoaded] = useState(false);
  // The list couldn't be read (as opposed to being empty), and the engine's reason for an empty one
  const [listError, setListError] = useState<string | null>(null);
  const [emptyReason, setEmptyReason] = useState<string | null>(null);
  // A page of the open conversation couldn't be read: the older or newer ones, or (null) any of it
  const [pageError, setPageError] = useState<{ why: string; of: 'older' | 'newer' | null } | null>(null);
  const [minMessageCount, setMinMessageCount] = useState(0);
  const [range, setRange] = useState({ from: '', to: '' });
  // How many messages each chat has from the dates picked, once the engine has counted them
  const [counted, setCounted] = useState<{ key: string; counts: Map<number, number> } | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedChats, setSelectedChats] = useState<Set<number>>(new Set());
  // Which Save dialog is open: for the open conversation, the ones listed for the dates or the search,
  // the ones ticked in Select mode, or every chat (from the Media view, on photos and videos only: OE-326)
  const [choosing, setChoosing] = useState<'open' | 'listed' | 'ticked' | 'every' | null>(null);
  // The save under way is of several
  const [savingMany, setSavingMany] = useState(false);
  const [bulkExportMode, setBulkExportMode] = useState<'merged' | 'separate'>('separate');
  // The match being shown, as a message id
  const [currentHit, setCurrentHit] = useState<number | null>(openMessageId ?? null);
  // The chat opened from elsewhere (a search result, People): kept in the list until the search changes
  const [keptChat, setKeptChat] = useState<number | null>(openChatId ?? null);
  // The open conversation's person's other conversations, counted for the dates shown
  const [others, setOthers] = useState<{ chatId: number; dates: string; list: OtherConversation<ChatListItem>[] } | null>(null);
  const { busy: exporting, run } = useSaveAction(source.area);
  const listKeys = useListKeys();
  // The open chat's messages, or every photo, video and file sent in it (ChatMediaView)
  const [view, setView] = useState<'messages' | 'media'>('messages');
  // Which kind of file the Media view shows; until one is picked, the first kind the chat has
  const [pickedKind, setPickedKind] = useState<MediaKind | null>(null);
  const mediaSave = useSaveAction(source.area);
  const [mediaSaveScope, setMediaSaveScope] = useState<SaveScope>('shown');
  // A message to show once the Media view has given way to the messages ("Show in chat")
  const showAfterMedia = useRef<number | null>(null);
  // The chat the person chose to read. Dates it has no messages from open another one; it comes
  // back once the dates have some, as when From is set and to isn't yet
  const reading = useRef<number | null>(null);

  // Offsets count from the newest message: [newest, oldest) is what's loaded
  const offsetRef = useRef(0);
  const newestRef = useRef(0);
  const totalRef = useRef(0); // how far they go
  const epochRef = useRef(0);
  const threadRef = useRef<ThreadHandle>(null);
  // Where the open conversation was opened: at its newest message, or at one asked for
  const [opened, setOpened] = useState<Opened>({ at: null });
  // Dates picked over the chat had nothing: that, over the message it opened at instead
  const [note, setNote] = useState<{ messageId: number; text: string } | null>(null);
  // A page of older or newer messages is on its way: a second click mustn't ask for it again
  const paging = useRef(false);
  const [slowLoading, setSlowLoading] = useState(false);
  const slowLoadingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── What the search box matches ──────────────────────────────────────────
  const terms = useMemo(() => parseQuery(query), [query]);
  // The date filter: only messages from these days are shown, matched and saved
  const dates = useMemo(() => chatDates(range.from, range.to), [range.from, range.to]);
  const inFilter = dates.filter;
  // Message ids that match, per conversation, in reading order
  const indexHits = useMemo(
    () => source.hitsByChat(dates.words && terms.length > 0 ? index.entries.filter(e => inDates(e.timestamp, inFilter)) : index.entries, terms),
    [index.entries, terms, source, dates.key],
  );

  // Too many messages for the index to hold: the engine searches every chat as well
  const fullSearch = source.fullSearch;
  const capped = !!fullSearch && fullSearch.capped(index);
  // Conversations the shared index leaves out: reading them ran out of time before (OE-354)
  const slowChats = source.entryType === 'message' || source.entryType === 'whatsapp' ? index.slowChats?.[source.entryType] ?? 0 : 0;
  const [found, setFound] = useState<{ query: string; results: FoundMessage[] | null; error?: string } | null>(null);
  useEffect(() => {
    if (!fullSearch || !capped || terms.length === 0) {
      setFound(null);
      return;
    }
    let live = true;
    // Wait for typing to pause: each search reads the whole store
    const timer = setTimeout(() => {
      fullSearch.search(udid, query).then(
        results => { if (live) setFound({ query, results }); },
        e => { if (live) setFound({ query, results: null, error: String((e as Error)?.message ?? e) }); },
      );
    }, 300);
    return () => { live = false; clearTimeout(timer); };
  }, [udid, query, terms, capped, fullSearch]);
  const searchedAll = capped && found !== null && found.query === query ? found : null;
  const hitsByChat = useMemo(
    () => (fullSearch && searchedAll?.results
      ? fullSearch.merge(indexHits, searchedAll.results.filter(r => inDates(r.date, inFilter)), terms)
      : indexHits),
    [fullSearch, searchedAll, indexHits, terms, dates.key],
  );

  // When each chat's newest match was sent, for its row
  const matchDates = useMemo(
    () => newestMatchDates(hitsByChat, index.entries, source.entryType, searchedAll?.results ?? []),
    [hitsByChat, index.entries, source, searchedAll],
  );

  const hits = activeChat !== null ? hitsByChat.get(activeChat) ?? [] : [];
  const hitAt = currentHit !== null ? hits.indexOf(currentHit) : -1;

  useEffect(() => {
    loadConversations();
  }, [udid]);

  // The list knows a chat's last date, not whether it has anything between two: the engine counts
  const countKey = `${udid}:${dates.key}`;
  useEffect(() => {
    if (!dates.words || conversations.length === 0) return;
    let live = true;
    countMessages(conversations.map(c => c.chat_id), inFilter).then(
      counts => { if (live) setCounted({ key: countKey, counts }); },
      () => { if (live) setCounted({ key: countKey, counts: new Map() }); }, // the list then goes by each chat's last date
    );
    return () => { live = false; };
  }, [conversations, countKey]);
  const counts = counted?.key === countKey ? counted.counts : null;

  /** How many messages each of these chats has from some dates; a chat that couldn't be counted isn't in it. */
  async function countMessages(chatIds: number[], filter: DateFilter): Promise<Map<number, number>> {
    const r = await sidecarCall<{ counts: Record<string, number> }>(source.rpc.count, { udid, chat_ids: chatIds, ...filter });
    return new Map(Object.entries(r?.counts ?? {}).map(([id, n]) => [Number(id), n]));
  }

  async function loadConversations() {
    setLoading(true);
    setListError(null);
    try {
      const result = await sidecarCall<ChatListResult>(source.rpc.list, { udid });
      const read = readChatList(result);
      const list = read.conversations;
      setConversations(list);
      setEmptyReason(read.emptyReason);
      setUnreadableNote(read.unreadableNote);
      // An error with no reason is a store that couldn't be read, not an empty one
      if (read.listError) setListError(read.listError);
      // Open on the asked-for conversation, else the most recent one rather than an empty pane
      const first = list.find(c => c.chat_id === openChatId) ?? list[0];
      reading.current = first?.chat_id ?? null;
      if (first) openChat(first.chat_id, first.chat_id === openChatId ? openMessageId ?? undefined : undefined);
    } catch (e) {
      setConversations([]);
      setListError(String((e as Error)?.message ?? e));
    } finally {
      setLoading(false);
      setListLoaded(true);
    }
  }

  function startLoading() {
    setLoading(true);
    if (slowLoadingTimerRef.current) clearTimeout(slowLoadingTimerRef.current);
    slowLoadingTimerRef.current = setTimeout(() => setSlowLoading(true), 500);
  }

  function stopLoading() {
    setLoading(false);
    if (slowLoadingTimerRef.current) clearTimeout(slowLoadingTimerRef.current);
    setSlowLoading(false);
  }

  /**
   * Open a conversation at its newest message, or around one message. From the calendar over it (pickDates),
   * which has just set other dates: at the first message from them (`first`: where that page starts), or with
   * nothing from them at the message nearest to them, and the words over it.
   */
  async function openChat(chatId: number, atMessage?: number, { on = dates, first, words }: { on?: ChatDates; first?: number; words?: string } = {}) {
    const epoch = epochRef.current += 1;
    setActiveChat(chatId);
    setNote(null);
    setPageError(null);
    startLoading();
    setMessages([]);
    setTotalMessages(null);
    setHasMore(false);
    setHasNewer(false);
    try {
      let start = first ?? 0;
      if (atMessage != null) {
        try {
          const pos = await sidecarCall<{ offset: number; found: boolean }>(
            source.rpc.offset, { udid, chat_id: chatId, message_id: atMessage },
          );
          // It counts back from the chat's newest message; the pages start at the newest from the dates
          const later = pos?.found && on.later ? (await sidecarCall<PageResult>(
            source.rpc.page, { udid, chat_id: chatId, offset: 0, limit: 0, ...on.later },
          )).total ?? 0 : 0;
          if (pos?.found) start = Math.max(0, pos.offset - later - PAGE_SIZE / 2);
        } catch {
          // Open at the newest instead
        }
        if (epochRef.current !== epoch) return;
      }
      let result = await readPage(chatId, start, PAGE_SIZE, on.filter);
      if (atMessage != null && on.words && !result.messages.some(m => m.message_id === atMessage)) {
        // Not from the dates shown (a reply to an older message): open at the newest that is
        atMessage = undefined;
        if (start > 0) result = await readPage(chatId, start = 0, PAGE_SIZE, on.filter);
      }
      if (epochRef.current !== epoch) return;
      showPage(result, start, { at: first !== undefined ? 'first' : atMessage ?? null });
      if (atMessage != null && words) setNote({ messageId: atMessage, text: words });
    } catch (e) {
      if (epochRef.current === epoch) couldNotRead(e);
    } finally {
      if (epochRef.current === epoch) stopLoading();
    }
  }

  /** One page, from `start`, in place of whatever was loaded. */
  function showPage(result: PageResult, start: number, at: Opened) {
    newestRef.current = start;
    offsetRef.current = result.next_offset ?? start + result.messages.length;
    totalRef.current = result.total;
    setTotalMessages(result.message_total ?? result.total);
    setHasMore(offsetRef.current < result.total);
    setHasNewer(start > 0);
    setOpened(at);
    setMessages(result.messages);
    setPageError(null);
  }

  const failed = (e: unknown, of: 'older' | 'newer' | null = null) => setPageError({ why: String((e as Error)?.message ?? e), of });

  /** In place of the messages, why there are none. */
  function couldNotRead(e: unknown) {
    setMessages([]);
    setHasMore(false);
    setHasNewer(false);
    failed(e);
  }

  /** One page, or an error saying why it couldn't be read (the engine reports some in the result). */
  async function readPage(chatId: number, offset: number, limit: number, from: DateFilter = inFilter): Promise<PageResult> {
    const result = await sidecarCall<PageResult>(
      source.rpc.page, { udid, chat_id: chatId, offset, limit, ...from },
    );
    const page = Array.isArray(result?.messages) ? result.messages : [];
    if (result?.error && page.length === 0) throw new Error(result.error);
    return { ...result, messages: page, total: result?.total ?? page.length };
  }

  /** More of the open conversation, one page at a time. The list beside it isn't drawn again for it. */
  async function readMore(of: 'older' | 'newer', read: (chatId: number, still: () => boolean) => Promise<void>) {
    if (activeChat === null || paging.current) return;
    const epoch = epochRef.current;
    const still = () => epochRef.current === epoch;
    paging.current = true;
    const slow = setTimeout(() => setSlowLoading(true), 500);
    try {
      await read(activeChat, still);
      if (still()) setPageError(null); // not before: what it says takes up room, and the messages would move twice
    } catch (e) {
      if (still()) failed(e, of);
    } finally {
      paging.current = false;
      clearTimeout(slow);
      if (still()) setSlowLoading(false);
    }
  }

  const loadOlder = () => readMore('older', async (chatId, still) => {
    const offset = offsetRef.current;
    const result = await readPage(chatId, offset, LOAD_MORE_SIZE);
    if (!still()) return;
    offsetRef.current = result.next_offset ?? offset + result.messages.length;
    setMessages(prev => [...result.messages, ...prev]);
    setTotalMessages(result.message_total ?? result.total);
    setHasMore(offsetRef.current > offset && offsetRef.current < result.total); // no further than before: that's all there is
  });

  const loadNewer = () => readMore('newer', async (chatId, still) => {
    if (newestRef.current === 0) return;
    const start = Math.max(0, newestRef.current - LOAD_MORE_SIZE);
    const result = await readPage(chatId, start, newestRef.current - start);
    if (!still()) return;
    newestRef.current = start;
    setMessages(prev => [...prev, ...result.messages]);
    setHasNewer(start > 0);
  });

  /** Show one message: scroll to it if it's loaded, else load the messages around it. */
  function showMessage(messageId: number) {
    setCurrentHit(messageId);
    if (!threadRef.current?.show(messageId) && activeChat !== null) openChat(activeChat, messageId);
  }

  // ── Dates picked over the open chat (GoToDate) ───────────────────────────
  const readChat: ReadPage = (offset, limit, from) => readPage(activeChat!, offset, limit, from);

  /**
   * The same dates as under Filter, and the chat opens at the first message from them. With none from
   * them the dates aren't set, and it opens at the message nearest to them.
   */
  async function pickDates(picked: { from: string; to: string }, inside: boolean) {
    if (activeChat === null) return;
    const epoch = epochRef.current += 1;
    jumpPending.current = false; // a match found from now on doesn't take them away again
    if (inside) threadRef.current?.focus();
    startLoading();
    try {
      let on = chatDates(picked.from, picked.to);
      const { total, message_total: count = total } = await readPage(activeChat, 0, 0, on.filter);
      const near = on.words && count === 0 ? await nearestTo(picked, readChat) : null;
      if (epochRef.current !== epoch) {
        // The click that closed the calendar opened another chat: the dates are set all the same
        if (!near) setRange(picked);
        return;
      }
      const words = near ? `Nothing ${on.words}. Showing ${formatDate(near.day)}.` : undefined;
      if (near) on = ANY_DATE;
      reading.current = activeChat;
      if (query) setKeptChat(activeChat); // with no match from the dates, the search would open another
      lastDates.current = on.key; // opened here, and not once more for the new dates
      setRange(near ? { from: '', to: '' } : picked);
      if (near) setView('messages'); // where it says so
      openChat(activeChat, near?.messageId, { on, words, first: on.words ? Math.max(0, total - PAGE_SIZE) : undefined });
    } catch (e) {
      if (epochRef.current === epoch) couldNotRead(e);
    } finally {
      if (epochRef.current === epoch) stopLoading();
    }
  }

  /** To the open chat's first message, or its newest (Home and End), with nothing between read. What's there stays until then. */
  async function goToEnd(first: boolean) {
    if (activeChat === null) return;
    let epoch = epochRef.current += 1;
    jumpPending.current = false;
    threadRef.current?.focus();
    startLoading();
    const at: Opened = { at: first ? 'first' : null };
    try {
      const start = first ? Math.max(0, totalRef.current - PAGE_SIZE) : 0;
      const result = await readPage(activeChat, start, PAGE_SIZE);
      if (epochRef.current !== epoch) return;
      epoch = epochRef.current += 1;
      showPage(result, start, at);
    } catch (e) {
      if (epochRef.current !== epoch) return;
      // As far as it's loaded: that's where it says why, and to try again
      failed(e, first ? 'older' : 'newer');
      setOpened(at);
    } finally {
      if (epochRef.current === epoch) stopLoading();
    }
  }

  // A new search, or a conversation picked while searching: once it's loaded, go to its newest match.
  // Opened on a message a search found, stay on that message.
  const jumpPending = useRef(openMessageId == null);
  const lastQuery = useRef(query);
  useEffect(() => {
    if (lastQuery.current === query) return;
    lastQuery.current = query;
    setCurrentHit(null);
    // A new search: the chat opened from elsewhere is just another chat now
    setKeptChat(null);
    jumpPending.current = true;
  }, [query]);
  useEffect(() => {
    if (!jumpPending.current || loading || hits.length === 0 || messages.length === 0) return;
    jumpPending.current = false;
    showMessage(hits[hits.length - 1]);
  }, [query, activeChat, hits, messages.length, loading]);

  // Save starts from the dates shown, and writes the dates its window has then
  function saveOne(format: ConversationFormat, only: ChatFilter) {
    setSavingMany(false);
    setChoosing(null);
    const convo = activeConvo;
    if (convo) run(() => source.saveOne(udid, convo, format, only));
  }

  const filteredConversations = useMemo(() => visibleChats(conversations, {
    query, hitsByChat, listMatchFields: source.listMatchFields, keptChat, minMessageCount, dates, counts,
  }), [conversations, query, hitsByChat, source, keptChat, minMessageCount, dates, counts]);

  // New dates: the open chat again, only its messages from them. Once the chats are counted, one
  // with none gives way to the first that has some
  const lastDates = useRef(dates.key);
  const lastCounts = useRef(counts);
  useEffect(() => {
    const newDates = lastDates.current !== dates.key, recounted = lastCounts.current !== counts;
    lastDates.current = dates.key;
    lastCounts.current = counts;
    if (!newDates && (!recounted || (activeChat !== null && counts?.get(activeChat)))) return;
    const next = chatForDates(filteredConversations, reading.current, activeChat);
    if (next === null) {
      epochRef.current += 1;
      setActiveChat(null);
      setMessages([]);
      stopLoading();
    } else if (newDates || next !== activeChat) {
      jumpPending.current = true;
      openChat(next);
    }
  }, [dates.key, counts, filteredConversations]);

  // A search that hides the open conversation opens the first one that matches
  useEffect(() => {
    const next = chatAfterSearch(filteredConversations, activeChat, query);
    if (next !== null) openChat(next);
  }, [filteredConversations]);

  function toggleChatSelection(chatId: number) {
    setSelectedChats(prev => {
      const next = new Set(prev);
      if (next.has(chatId)) next.delete(chatId);
      else next.add(chatId);
      return next;
    });
  }

  function selectAllFiltered() {
    setSelectedChats(new Set(filteredConversations.map(c => c.chat_id)));
  }

  function clearSelection() {
    setSelectedChats(new Set());
  }

  function saveMany(format: ConversationFormat, only: ChatFilter, chats: ChatListItem[] | null) {
    setSavingMany(true);
    setChoosing(null);
    if (chats?.length) run(() => source.saveMany(udid, chats, format, bulkExportMode, only));
  }

  const activeConvo = conversations.find(c => c.chat_id === activeChat);

  /** "12 messages", "12 messages from Jan 1, 2026 on": said over the open chat, once it has been read. */
  const howMany = totalMessages === null ? null : `${plural(totalMessages, 'message')}${dates.words && ` ${dates.words}`}`;

  // The same person's other one-to-one conversations (their email, texts sent as SMS), and how
  // many of their messages are in the dates shown
  const siblings = useMemo(
    () => (source.splitConversations ? otherConversations(conversations, activeConvo) : []),
    [source, conversations, activeConvo],
  );
  const siblingIds = siblings.map(c => c.chat_id).join(',');
  useEffect(() => {
    if (!activeConvo || siblings.length === 0) {
      setOthers(null);
      return;
    }
    let live = true;
    const chatId = activeConvo.chat_id;
    countOthers(siblings, activeConvo, async c => Number(
      (await countMessages([c.chat_id], inFilter)).get(c.chat_id),
    )).then(list => {
      if (live) setOthers({ chatId, dates: dates.key, list });
    });
    return () => { live = false; };
  }, [udid, activeChat, siblingIds, dates.key]);

  /** Open one of the other conversations, kept in the list while a search would hide it. */
  function openOther(chatId: number) {
    reading.current = chatId;
    setKeptChat(chatId);
    openChat(chatId);
  }
  const everyChat = choosing === 'every';
  const chosen = useMemo(() => chatsToSave(conversations, everyChat ? new Set(conversations.map(c => c.chat_id)) : selectedChats, {
    listMatchFields: source.listMatchFields, minMessageCount, dates, counts,
  }), [conversations, everyChat, selectedChats, source, minMessageCount, dates, counts]);

  // ── Saving what a search found ───────────────────────────────────────────
  // Not when it couldn't look everywhere, or reading them all stopped partway: some would be left out unsaid
  const searched = { query: searchedAll?.error || index.errors[source.entryType] ? '' : query, hitsByChat, listMatchFields: source.listMatchFields };
  const foundInOpen = activeConvo ? matchesToSave([activeConvo], searched) : null;
  const foundInTicked = matchesToSave(chosen, searched);
  // The index gets each chat whole, so a chat with a match has all of them while others are still
  // being read; past what it can hold, they're all there once the engine has searched too
  const stillSearching = capped && !searchedAll;
  // The Save window has dates of its own, so it's given the matches from every date
  const savingFound = (choosing === 'open' && foundInOpen !== null) || (choosing === 'ticked' && foundInTicked !== null) || (choosing === 'listed' && !!query);
  const foundToSave = useMemo(() => {
    if (!savingFound) return null;
    const results = searchedAll?.results ?? [];
    const every = source.hitsByChat(index.entries, terms);
    return { query, matches: datedMatches(fullSearch && capped ? fullSearch.merge(every, results, terms) : every, index.entries, source.entryType, results) };
  }, [savingFound]);

  // With a search or dates on, a second button saves from every chat listed: what matches in them, or
  // their messages from the dates. It's there once it can say how many
  const listed = query ? filteredConversations.filter(c => hitsByChat.has(c.chat_id)) : filteredConversations;
  const canSaveListed = listed.length > 1
    && (query ? foundInOpen !== null && !stillSearching && !index.loadingTypes.has(source.entryType) : !!dates.words && counts !== null);
  const toSave = choosing === 'listed' ? listed : chosen;
  // All of their messages from the dates; null until they're counted
  const datedTotal = useMemo(() => filteredConversations.reduce<number | null>((sum, c) => {
    const shown = messagesShown(c, { dates, counts });
    return sum === null || shown === null ? null : sum + shown;
  }, 0), [filteredConversations, dates, counts]);

  // ── The Media view ───────────────────────────────────────────────────────
  const media = useChatMedia(udid, source.area, activeChat, dates, view === 'media');
  const mediaByKind = useMemo(() => sortByKind(media.items, source.area), [media.items, source]);
  const mediaKind = pickedKind ?? firstKind(mediaByKind);
  const mediaShown = mediaByKind[mediaKind];
  const pictures = picturesShown(mediaByKind.photos, source.area);
  // The files picked there, until another chat, kind or dates are shown
  const mediaPicks = usePicks(`${udid} ${activeChat} ${mediaKind} ${dates.key}`, () => mediaShown.filter(inBackup).map(mediaPickId));

  /** Back to the messages, at the one a file came with. */
  function showInChat(messageId: number) {
    showAfterMedia.current = messageId;
    setView('messages');
  }
  useEffect(() => {
    if (view !== 'messages' || showAfterMedia.current == null) return;
    const messageId = showAfterMedia.current;
    showAfterMedia.current = null;
    showMessage(messageId);
  }, [view]);

  // Save saves the files picked, else those the Media view shows; Save all, every file the chat has, whatever the dates
  function saveMedia(scope: SaveScope) {
    const convo = activeConvo;
    if (!convo) return;
    setMediaSaveScope(scope);
    const chat = { chat_id: convo.chat_id, name: source.name(convo) };
    const ids = mediaShown.filter(i => !mediaPicks.selecting || mediaPicks.picked.has(mediaPickId(i))).map(i => i.attachment.attachment_id);
    mediaSave.run(() => saveChatMedia(udid, source.area, chat,
      scope === 'all' ? {} : { attachmentIds: ids, dates: inFilter }));
  }

  const noun = source.noun;
  const nouns = `${noun}s`;
  const emptyText = emptyListText({ nouns, total: conversations.length, query, unreadableNote, dates: dates.words });

  // ── What a screen reader says by itself: the list after a search or a filter, the chat that opened, and
  // the match it stands at or what its Media holds. All of it is on the screen, far from what was pressed ──
  const stepped = hitAt >= 0 ? `${hitAt + 1} of ${hits.length}` : plural(hits.length, 'match', 'matches');
  const said = useSaid([
    [!listLoaded || listError || (query && stillSearching) || (dates.words && !counts) ? null
      : query && index.loadingTypes.has(source.entryType) ? source.stillReading
      : filteredConversations.length === 0 ? emptyText
      : query ? `${filteredConversations.length} of ${plural(conversations.length, noun)} ${thatMatch(query)}`
      : [dates.words && datedTotal !== null && plural(datedTotal, 'message'),
        filteredConversations.length < conversations.length ? `${filteredConversations.length} of ${plural(conversations.length, noun)}`
          : plural(conversations.length, noun)].filter(Boolean).join(', ')],
    [!activeConvo ? '' : howMany !== null ? `${source.name(activeConvo)}, ${howMany}` : pageError ? `Couldn't read this ${noun}` : null],
    [!activeConvo ? ''
      : view === 'media' ? (media.loading ? null : media.error ? "Couldn't list this chat's files" : mediaCounts(mediaByKind, pictures))
      : howMany === null ? null
      : !query || hits.length === 0 ? ''
      : hitAt >= 0 ? `Match ${stepped}` : stepped, activeChat],
    [note?.text ?? ''],
  ]);

  // The list's rows: thousands on some phones, so a page of older messages doesn't draw them all again
  const rows = useMemo(() => filteredConversations.map((c) => {
    const name = source.name(c);
    const isOn = selectMode ? selectedChats.has(c.chat_id) : activeChat === c.chat_id;
    const matched = hitsByChat.get(c.chat_id)?.length ?? 0;
    const shown = messagesShown(c, { dates, counts });
    // Its last message can be from after the dates: then neither it nor its date is shown.
    // Beside its matches, that date would be taken for theirs: the row says when they were sent
    const lastShown = matched === 0 && (!dates.words || inDates(c.last_message_date, inFilter));
    return (
      <button
        key={c.chat_id}
        data-list-row=""
        onClick={() => {
          if (selectMode) toggleChatSelection(c.chat_id);
          else {
            setCurrentHit(null);
            jumpPending.current = true;
            reading.current = c.chat_id;
            openChat(c.chat_id);
          }
        }}
        aria-current={!selectMode && activeChat === c.chat_id ? 'true' : undefined}
        aria-pressed={selectMode ? selectedChats.has(c.chat_id) : undefined}
        className={`w-full px-3 py-2.5 text-left border-b border-rule transition-colors flex items-center gap-3 ${
          isOn ? 'bg-accent-wash' : 'hover:bg-surface'
        }`}
      >
        {selectMode ? (
          <span className={`flex-shrink-0 w-6 h-6 rounded-md border-2 flex items-center justify-center ${
            selectedChats.has(c.chat_id) ? 'bg-accent border-accent text-white' : 'border-border-strong bg-surface'
          }`}>
            {selectedChats.has(c.chat_id) && (
              <svg width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="2 6 5 9 10 3" />
              </svg>
            )}
          </span>
        ) : (
          // Drawn from data-initials so the row's text starts with the name (scripts click rows by name)
          <span
            aria-hidden="true"
            data-initials={initials(name)}
            className="flex-shrink-0 w-10 h-10 rounded-full bg-sand flex items-center justify-center text-sm font-medium text-text-secondary before:content-[attr(data-initials)]"
          />
        )}
        <span className="flex-1 min-w-0">
          <span className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-text-primary truncate"><Highlight text={name} query={query} /></span>
            <span className="text-xs text-text-tertiary flex-shrink-0">{lastShown && formatRelative(c.last_message_date)}</span>
          </span>
          {query ? (
            <span className="block text-xs text-accent font-medium mt-0.5">
              {matched > 0 ? matchWords(matched, matchDates.get(c.chat_id))
                : matches(query, ...source.listMatchFields(c)) ? 'Name matches' : 'Opened from search'}
            </span>
          ) : lastShown && (
            <span className="block text-xs text-text-secondary truncate mt-0.5">{c.last_message_preview}</span>
          )}
          <span className="block text-xs text-text-tertiary text-balance mt-0.5">
            {[
              shown === null ? 'Messages from these dates'
                : `${plural(shown, 'message')}${dates.words ? ' from these dates' : ''}`,
              ...source.rowDetails(c),
            ].join(' · ')}
          </span>
        </span>
      </button>
    );
  }), [filteredConversations, selectMode, selectedChats, activeChat, hitsByChat, matchDates, dates, counts, query, source, udid]);

  // In the smallest window with the largest text, they leave their icons out so the heading has room
  const twoSaves = 'flex items-center gap-2 max-[680px]:[&:has(>button)_svg]:hidden';
  const activeFilters = (minMessageCount > 0 ? 1 : 0) + (dates.words ? 1 : 0);
  const allSelected = filteredConversations.length > 0 && filteredConversations.every(c => selectedChats.has(c.chat_id));

  // A source with its own empty screen (WhatsApp) uses the whole page to say why there's nothing
  if (source.emptyScreen && listLoaded && !loading && conversations.length === 0) {
    return (
      <div className="h-full flex flex-col">
        <PageHeader title={source.title} />
        <div className="flex-1 overflow-y-auto">{source.emptyScreen(emptyReason, listError)}</div>
      </div>
    );
  }

  return (
    <div className={`h-full flex flex-col${slowLoading ? ' cursor-wait' : ''}`}>
      <span role="status" className="sr-only">{said}</span>
      <PageHeader
        title={source.title}
        count={conversations.length > 0
          ? (query
            ? `${filteredConversations.length} of ${plural(conversations.length, noun)}`
            : dates.words ? datedTotal !== null && plural(datedTotal, 'message')
            : plural(conversations.length, noun))
          : undefined}
        actions={
          selectMode ? (
            <SaveButtons
              onSave={() => setChoosing('ticked')}
              opening={false}
              busy={exporting}
              disabled={chosen.length === 0 || (foundInTicked !== null && stillSearching)}
              what={foundInTicked !== null ? `${plural(foundInTicked, 'message')} from ${plural(chosen.length, noun)}` : plural(chosen.length, noun)}
              label="Save selected"
            />
          ) : view === 'media' && activeConvo ? (
            <div className={twoSaves}>
              {conversations.length > 1 && !mediaPicks.selecting && (
                <SaveButton onClick={() => setChoosing('every')} busy={exporting} disabled={mediaSave.busy} label={`Save from all ${nouns}`} />
              )}
              <SaveButtons
                onSave={saveMedia}
                opening={!query && !dates.words && mediaKind === firstKind(mediaByKind) && !mediaPicks.selecting}
                narrowed={mediaShown.length < media.items.length}
                busy={mediaSave.busy || exporting}
                busyScope={exporting ? null : mediaSaveScope}
                disabled={media.loading || mediaShown.length === 0}
                what={mediaPicks.selecting ? pickedWords(mediaPicks.picked.size) : undefined}
                label={saveShownLabel(mediaKind, mediaShown.filter(inBackup).length, pictures)}
              />
            </div>
          ) : (
            <div className={twoSaves}>
              {canSaveListed && (
                <SaveButton
                  onClick={() => setChoosing('listed')}
                  busy={exporting && savingMany}
                  disabled={exporting}
                  label={query ? (
                    <span>
                      Save {plural(listed.reduce((n, c) => n + hitsByChat.get(c.chat_id)!.length, 0), 'message')}
                      <span className="max-[680px]:hidden"> from {plural(listed.length, noun)}</span>
                    </span>
                  ) : `Save ${plural(listed.length, noun)}`}
                />
              )}
              <SaveButtons
                onSave={() => setChoosing('open')}
                opening={foundInOpen === null && !dates.words}
                busy={exporting}
                busyScope={savingMany ? null : 'shown'}
                disabled={!activeConvo || (foundInOpen !== null ? stillSearching : !!dates.words && !totalMessages)}
                what={plural(foundInOpen ?? totalMessages ?? 0, 'message')}
                label={source.saveOneLabel}
              />
            </div>
          )
        }
      />
      <div className="flex-1 flex min-h-0">
      {/* Conversation list */}
      <div className="w-[300px] flex-shrink-0 border-r border-rule flex flex-col">
        <div className="px-3 py-2.5 border-b border-rule flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setFiltersOpen(o => !o)}
              aria-expanded={filtersOpen}
              className={`hearth-ghost-btn !px-3 !py-1.5 ${activeFilters > 0 ? '!border-accent text-accent' : ''}`}
            >
              <SlidersHorizontal size={16} />
              Filter{activeFilters > 0 ? ` (${activeFilters})` : ''}
            </button>
            <div className="flex-1" />
            {selectMode && (
              <button
                onClick={() => (allSelected ? clearSelection() : selectAllFiltered())}
                className="text-sm text-accent hover:underline"
              >
                {allSelected ? 'Select none' : 'Select all'}
              </button>
            )}
            {/* Not beside a chat's Media: it picks whole chats, and people pressed it there to pick pictures */}
            {(selectMode || view === 'messages' || !activeConvo) && (
              <button
                onClick={() => {
                  if (selectMode) { clearSelection(); setSelectMode(false); }
                  else setSelectMode(true);
                }}
                className="hearth-ghost-btn !px-3 !py-1.5"
              >
                {selectMode ? 'Done' : 'Select'}
              </button>
            )}
          </div>
          {selectMode && <p className="text-xs text-text-secondary">{SELECT_NOTE}</p>}
          {filtersOpen && (
            <div className="flex flex-col gap-2 pt-1">
              <label className="flex items-center gap-2 text-sm text-text-secondary">
                <span className="w-28 flex-shrink-0">At least</span>
                <input
                  type="number"
                  min={0}
                  value={minMessageCount || ''}
                  placeholder="0"
                  onChange={(e) => setMinMessageCount(Math.max(0, parseInt(e.target.value) || 0))}
                  className="w-20 px-2 py-1 text-sm bg-surface rounded-md border border-rule focus:outline-none focus:border-accent"
                />
                <span>messages</span>
              </label>
              <div role="group" aria-label="Messages from these dates">
                <DateRange from={range.from} to={range.to} onChange={setRange} stacked />
              </div>
              {dates.words && (
                <p className="text-xs text-text-tertiary">
                  Chats show and save only their messages {dates.words}.
                </p>
              )}
            </div>
          )}
        </div>
        <div {...listKeys} className="flex-1 overflow-y-auto">
          {query && fullSearch && capped ? (
            // The index couldn't hold every message, so the engine searched the whole store
            searchedAll?.error ? (
              <div className="px-3 py-2 text-xs text-text-secondary border-b border-rule" role="alert">
                Couldn't search every {noun}: {searchedAll.error}
                <div><ReportProblemButton error={searchedAll.error} area={source.area} className="mt-1" /></div>
              </div>
            ) : (
              <div className="px-3 py-2 text-xs text-text-tertiary border-b border-rule" role="status">
                {searchedAll ? fullSearch.searched : fullSearch.searching}
              </div>
            )
          ) : query && index.loadingTypes.has(source.entryType) && (
            <div className="px-3 py-2 text-xs text-text-tertiary border-b border-rule">{source.stillReading}</div>
          )}
          {query && !(fullSearch && capped) && slowChats > 0 && (
            // Left out of the shared index because reading them ran out of time before (OE-354)
            <div className="px-3 py-2 text-xs text-text-tertiary border-b border-rule" role="status">
              {slowChats === 1
                ? `One ${noun} isn't searched: reading it took too long before.`
                : `${slowChats.toLocaleString()} ${nouns} aren't searched: reading them took too long before.`}
            </div>
          )}
          {!listLoaded && (
            <div className="flex justify-center py-8 text-accent">
              <OrganicLoader size={56} />
            </div>
          )}
          {rows}
          {filteredConversations.length === 0 && !loading && listLoaded && (
            listError && conversations.length === 0 ? (
              <div className="p-4 text-sm text-text-secondary text-center" role="alert">
                Couldn't read the {nouns}
                <div className="text-xs mt-1 break-words">{listError}</div>
                <ReportProblemButton error={listError} area={source.area} className="mt-2" />
              </div>
            ) : (
              <div className="p-4 text-sm text-text-secondary text-center">
                {emptyText}
              </div>
            )
          )}
          {!query && filteredConversations.length > 0 && filteredConversations.length !== conversations.length && (
            <div className="px-3 py-2 text-xs text-text-tertiary text-center">
              {filteredConversations.length} of {conversations.length} {nouns}
            </div>
          )}
        </div>
      </div>

      {/* Message view */}
      <div className="flex-1 flex flex-col min-w-0">
        {activeConvo ? (
          <ChatOfFiles.Provider value={{ chat_id: activeConvo.chat_id, name: source.name(activeConvo) }}>
            {/* Chat header */}
            <div className="px-5 py-3 border-b border-rule flex flex-wrap items-center gap-x-3 gap-y-2 bg-base">
              {/* In a narrow window the name and the buttons need its room */}
              <div
                className="w-10 h-10 rounded-full flex items-center justify-center text-white font-serif text-lg flex-shrink-0 max-[700px]:hidden"
                style={{ background: `radial-gradient(circle at 35% 30%, oklch(78% 0.09 14), oklch(58% 0.10 14))` }}
              >
                {(source.name(activeConvo) || '?')[0]?.toUpperCase()}
              </div>
              <div className="flex-1 min-w-0 overflow-hidden">
                <div className="text-base font-semibold text-text-primary truncate">
                  {source.name(activeConvo)}
                </div>
                <div data-chat-count="" className="text-xs text-text-secondary truncate">
                  {/* Its line stays, empty, until there is a number */}
                  {howMany === null ? '\u00a0' : [howMany, ...source.headerDetails(activeConvo)].join(' · ')}
                </div>
              </div>
              {/* Step through this conversation's matches */}
              {view === 'messages' && query && hits.length > 0 && (
                <div className="flex items-center gap-1 flex-shrink-0" role="group" aria-label="Matches in this conversation">
                  <span className="text-sm text-text-secondary tabular-nums mr-1">
                    {stepped}
                  </span>
                  <button
                    onClick={() => showMessage(hits[hitAt > 0 ? hitAt - 1 : hits.length - 1])}
                    title="Earlier match"
                    aria-label="Earlier match"
                    className="w-9 h-9 rounded-full border border-rule flex items-center justify-center hover:bg-surface"
                  >
                    <ChevronUp size={18} />
                  </button>
                  <button
                    onClick={() => showMessage(hits[hitAt >= 0 && hitAt < hits.length - 1 ? hitAt + 1 : 0])}
                    title="Later match"
                    aria-label="Later match"
                    className="w-9 h-9 rounded-full border border-rule flex items-center justify-center hover:bg-surface"
                  >
                    <ChevronDown size={18} />
                  </button>
                </div>
              )}
              <GoToDate
                key={activeConvo.chat_id}
                disabled={!loading && !dates.words && !messages.some(m => m.date)}
                days={() => chatDays(readChat)}
                from={range.from}
                to={range.to}
                onPick={pickDates}
              />
              {/* The chat's messages, or every photo, video and file sent in it */}
              <div role="group" aria-label="Show" className="ml-auto flex items-center rounded-full border border-rule p-0.5 flex-shrink-0">
                {(['messages', 'media'] as const).map(v => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setView(v)}
                    aria-pressed={view === v}
                    className={`px-3 py-1 rounded-full text-sm ${view === v ? 'bg-accent text-white font-medium' : 'text-text-secondary hover:text-text-primary'}`}
                  >
                    {v === 'messages' ? 'Messages' : 'Media'}
                  </button>
                ))}
              </div>
            </div>
            {view === 'media' && (
              <ChatMediaView
                udid={udid}
                source={source.area}
                icon={source.icon}
                chatName={source.name(activeConvo)}
                isGroup={activeConvo.is_group}
                datesLabel={dates.words}
                media={media}
                kind={mediaKind}
                onKind={setPickedKind}
                picks={selectMode ? null : mediaPicks}
                onShowInChat={showInChat}
              />
            )}
            {view === 'messages' && others && others.chatId === activeConvo.chat_id && others.dates === dates.key && (
              <SplitConversationNote
                name={formatPhone(source.name(activeConvo))}
                others={others.list}
                dates={dates.words}
                onOpen={openOther}
                onOpenPerson={onOpenPerson ? () => onOpenPerson(activeConvo.chat_identifier) : undefined}
              />
            )}

            <ChatThread
              ref={threadRef}
              messages={messages}
              opened={opened}
              label={`Messages with ${source.name(activeConvo)}`}
              hidden={view === 'media'}
              current={currentHit}
              note={note}
              hasOlder={hasMore}
              hasNewer={hasNewer}
              onOlder={loadOlder}
              onNewer={loadNewer}
              onEnd={goToEnd}
              stopped={pageError?.of ?? null}
              onQuoteClick={showMessage}
              showSender={activeConvo.is_group}
              udid={udid}
              query={query}
              variant={source.bubble.variant}
              Attachment={source.bubble.Attachment}
              MapPreview={source.bubble.MapPreview}
            >
              {totalMessages === null && slowLoading ? (
                <div className="flex justify-center py-8 text-accent">
                  <OrganicLoader size={56} />
                </div>
              ) : pageError && messages.length === 0 && !loading ? (
                <EmptyState
                  icon={source.icon}
                  title={`Couldn't read this ${noun}`}
                  detail={<>{pageError.why}<div><ReportProblemButton error={pageError.why} area={source.area} className="mt-2" /></div></>}
                />
              ) : pageError && (
                <div role="alert" className="text-center text-sm text-text-secondary mb-2">
                  Couldn't read more of this {noun}: {pageError.why}
                  <div><ReportProblemButton error={pageError.why} area={source.area} className="mt-1" /></div>
                </div>
              )}
            </ChatThread>
          </ChatOfFiles.Provider>
        ) : (
          !loading && !(listError && conversations.length === 0) && <EmptyState icon={source.icon} title={`Pick a ${noun} to read it`} />
        )}
      </div>
      </div>

      {choosing === 'open' && activeConvo && (
        <ChatSaveDialog
          udid={udid}
          source={source.area}
          noun={noun}
          title={foundToSave ? `Save ${source.messages} with ${source.name(activeConvo)} ${thatMatch(query)}` : source.saveOneTitle(source.name(activeConvo))}
          found={foundToSave}
          chats={[activeConvo]}
          start={range}
          counted={counts}
          onSave={saveOne}
          onCancel={() => setChoosing(null)}
        />
      )}
      {choosing !== null && choosing !== 'open' && (
        <ChatSaveDialog
          udid={udid}
          source={source.area}
          noun={noun}
          title={foundToSave ? `Save ${source.messages} from ${plural(toSave.length, noun)} ${thatMatch(query)}` : `Save ${plural(toSave.length, noun)}`}
          found={foundToSave}
          chats={toSave}
          start={range}
          counted={counts}
          // Someone looking at a chat's pictures who saves from several chats wants the pictures
          initial={view === 'media' ? 'pictures' : undefined}
          mode={toSave.length > 1 ? bulkExportMode : undefined}
          onMode={setBulkExportMode}
          onSave={saveMany}
          onCancel={() => setChoosing(null)}
        />
      )}
    </div>
  );
}

// "Karin Lindqvist" → "KL", "Switchbacks & Snacks" → "SS", "+15035550190" → "#"
function initials(name: string): string {
  const words = name.split(/\s+/).filter(w => /^[\p{L}]/u.test(w));
  if (words.length === 0) return '#';
  const [first] = words[0], [last] = words[words.length - 1]; // whole characters: half of a 𝓐 is a broken sign
  return (first + (words.length > 1 ? last : '')).toUpperCase();
}
