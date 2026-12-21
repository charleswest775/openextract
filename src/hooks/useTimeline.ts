import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { engineCantAnswer, ranOutOfTime, sidecarCall, slowReadsFor } from '../lib/ipc';
import {
  TimelineEntry,
  TimelineEntryType,
  TimelineFilters,
  ContactOption,
  DEFAULT_FILTERS,
  MessagePhoto,
} from '../types/timeline';
import {
  identifiersMatch,
  IdentifierGroupMap,
  buildIdentifierGroupMap,
  buildContactOptions,
  getContactGroup,
  matchPerson,
  namedByNumber,
  noCallerId,
  normPhone,
} from '../lib/people';
import { matchesTerms, parseQuery, searchText } from '../lib/search';
import { attachmentKind } from '../lib/whatsapp';
import type { Conversation, Message } from './useMessages';
import type { PhotoAsset } from '../types';
import type { ContactAddress } from '../lib/saveData';
import type { WhatsAppChatsResult, WhatsAppConversation, WhatsAppMessage, WhatsAppMessagesResult } from '../types/whatsapp';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// "T84QZS65DQ.com.facebook.Facebook" → "Facebook"
function appDisplayName(bundleId: string): string {
  const withoutTeam = bundleId.replace(/^[A-Z0-9]{10}\./, '');
  const parts = withoutTeam.split('.');
  return parts[parts.length - 1] || bundleId;
}

// Stops reading messages past this many, so a very large backup can't overwhelm the app.
const MAX_MESSAGES = 200000;
// WhatsApp has its own allowance on top, so a big WhatsApp history can't crowd out Messages (or the other way round).
const MAX_WHATSAPP = 200000;
// Messages per request while reading a whole chat into the index.
const CHAT_PAGE = 500;

// Every kind of record the index reads, each one "still loading" until its read ends, however it ends.
const ALL_KINDS: TimelineEntryType[] = ['message', 'whatsapp', 'call', 'photo', 'voicemail', 'note', 'browser'];

// ── Normalizers ────────────────────────────────────────────────────────────────

/** The photos among a text's attachments, or undefined when there are none (most texts). */
function messagePhotos(msg: Message): MessagePhoto[] | undefined {
  const photos = (msg.attachments ?? [])
    .filter(a => attachmentKind(a) === 'image')
    .map(({ attachment_id, filename, mime_type, transfer_name }) => ({ attachment_id, filename, mime_type, transfer_name }));
  return photos.length > 0 ? photos : undefined;
}

/** How many photos were sent with a text or WhatsApp message: what it adds to Photos in someone's stream. */
export function photosIn(e: TimelineEntry): number {
  return e.message?.photos?.length ?? e.whatsapp?.photos?.length ?? 0;
}

export function normalizeMessage(msg: Message, conv: Conversation): TimelineEntry {
  const photos = messagePhotos(msg);
  return {
    id: `message:${msg.message_id}`,
    type: 'message',
    timestamp: msg.date,
    contactName: conv.display_name || conv.chat_identifier,
    contactIdentifier: conv.chat_identifier,
    message: {
      text: msg.text,
      isFromMe: msg.is_from_me,
      sender: msg.sender,
      messageType: msg.message_type,
      eventText: msg.event_text ?? null,
      conversationName: conv.display_name || conv.chat_identifier,
      service: conv.service,
      chatId: conv.chat_id,
      isGroup: conv.is_group,
      // Its files, for thumbnails and opening them; left off when there are none
      ...(msg.has_attachments && msg.attachments?.length ? { attachments: msg.attachments } : {}),
      // The photos among them, which count toward Photos in someone's stream
      ...(photos && { photos }),
    },
  };
}

/**
 * A WhatsApp message as a Timeline entry, or null when WhatsApp kept no usable
 * date for it (it can't be placed on the Timeline).
 *
 * Its id is "whatsapp:<id>", never "message:": WhatsApp's ids overlap sms.db's,
 * so the same number is a different message in each.
 *
 * Who it's with: a one-to-one chat is the other person's number ("+digits"),
 * so it joins their texts and calls; a group, broadcast list or channel is the
 * chat itself, like a group text; a one-to-one chat with no number WhatsApp
 * could tie it to is with no one (it isn't anyone's, so it's left out of People).
 */
export function normalizeWhatsApp(msg: WhatsAppMessage, conv: WhatsAppConversation): TimelineEntry | null {
  if (!msg.date) return null;
  const chatType = conv.chat_type ?? (conv.is_group ? 'group' : 'individual');
  const name = conv.display_name || conv.handle || 'WhatsApp chat';
  const contactIdentifier = chatType === 'individual'
    ? conv.handle || null
    : conv.chat_identifier || conv.chat_jid || null;
  const call = msg.call
    ? { outcome: msg.call.outcome, direction: msg.call.direction, isVideo: msg.call.is_video, duration: msg.call.duration }
    : null;
  // A photo message's picture, when it's in the backup (stickers and view-once photos aren't photo messages)
  const photos = msg.message_type === 'image'
    ? (msg.attachments ?? []).filter(a => a.available && attachmentKind(a, msg.message_type) === 'image')
    : [];
  return {
    id: `whatsapp:${msg.message_id}`,
    type: 'whatsapp',
    timestamp: msg.date,
    contactName: name,
    contactIdentifier,
    whatsapp: {
      text: msg.text || null,
      isFromMe: msg.is_from_me,
      sender: msg.sender ?? '',
      messageType: msg.message_type || 'unknown',
      eventText: msg.event_text || null,
      attachmentLabel: msg.attachments?.[0]?.transfer_name || null,
      conversationName: name,
      chatId: conv.chat_id,
      chatType,
      isGroup: chatType === 'group',
      sort: msg.sort ?? null,
      call,
      ...(msg.attachments?.length ? { attachments: msg.attachments } : {}),
      ...(photos.length > 0 && { photos }),
    },
  };
}

export interface RawCall {
  call_id: number;
  address: string;
  contact_name: string;
  date: string;
  duration: number;
  direction: string;
  status: string;
  app: string;
}

export function normalizeCall(call: RawCall): TimelineEntry {
  const isUuid = UUID_RE.test(call.address ?? '');
  // contact_name sometimes echoes back the UUID address when no real contact is found
  const realName = call.contact_name && !UUID_RE.test(call.contact_name) ? call.contact_name : null;
  const name = realName
    || (isUuid && call.app ? appDisplayName(call.app) : null)
    || (!isUuid ? call.address : null)
    || null;
  return {
    id: `call:${call.call_id}`,
    type: 'call',
    timestamp: call.date,
    contactName: name,
    // UUID addresses aren't useful identifiers for contact filtering
    contactIdentifier: isUuid ? null : call.address,
    call: {
      direction: call.direction,
      status: call.status,
      duration: call.duration,
      app: call.app,
    },
  };
}

function normalizePhoto(photo: PhotoAsset): TimelineEntry | null {
  if (!photo.date_created) return null;
  return {
    id: `photo:${photo.uuid}`,
    type: 'photo',
    timestamp: photo.date_created,
    contactName: null,
    contactIdentifier: null,
    photo: {
      filename: photo.filename,
      fileHash: photo.file_hash,
      kind: photo.kind,
      width: photo.width,
      height: photo.height,
      duration: photo.duration,
    },
  };
}

export interface RawVoicemail {
  /** A ROWID in the main voicemail store, or "<account folder>.<ROWID>" ("A-<UUID>.418") for a per-line store's copy. */
  id: number | string;
  phone_number: string;
  contact_name: string;
  date_received: string;
  duration: number;
  is_read: boolean;
  transcript?: string;
}

export function normalizeVoicemail(vm: RawVoicemail): TimelineEntry {
  const name = vm.contact_name || vm.phone_number;
  return {
    id: `voicemail:${vm.id}`,
    type: 'voicemail',
    timestamp: vm.date_received,
    contactName: name,
    contactIdentifier: vm.phone_number,
    voicemail: {
      voicemailId: vm.id,
      duration: vm.duration,
      transcript: vm.transcript || '',
      phoneNumber: vm.phone_number,
    },
  };
}

/** Someone a note is shared with, as list_notes gives them. */
interface RawNoteParticipant {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
}

interface RawNote {
  note_id: number | string;
  title: string;
  body: string;
  created: string;
  modified: string;
  /** Who it's shared with, besides the phone's owner; empty or absent when it isn't shared. */
  shared_with?: RawNoteParticipant[];
  /** In the iPhone's Recently Deleted folder. */
  is_deleted?: boolean;
}

// The first `n` characters, counted by code point so an emoji isn't cut in half.
function firstCodePoints(s: string, n: number): string {
  let out = '';
  let count = 0;
  for (const ch of s) {
    if (count++ === n) break;
    out += ch;
  }
  return out;
}

function normalizeNote(note: RawNote): TimelineEntry {
  const sharedWith = (note.shared_with ?? []).flatMap(p => [p.phone, p.email]).filter((x): x is string => !!x);
  return {
    id: `note:${note.note_id}`,
    type: 'note',
    timestamp: note.created || note.modified,
    contactName: null,
    contactIdentifier: null,
    note: {
      noteId: note.note_id,
      title: note.title || 'Untitled',
      bodyPreview: firstCodePoints(note.body || '', 120),
      body: note.body || '',
      modified: note.modified,
      ...(sharedWith.length > 0 && { sharedWith }),
      ...(note.is_deleted && { deleted: true }),
    },
  };
}

/** A note in Recently Deleted: only a person's stream shows one (types/timeline.ts). */
function deletedNote(e: TimelineEntry): boolean {
  return e.type === 'note' && !!e.note?.deleted;
}

interface RawBrowserVisit {
  visit_id: string;
  url: string;
  title: string;
  domain: string;
  visit_date: string | null;
  browser: 'safari' | 'firefox';
  visit_count: number | null;
}

function normalizeBrowserVisit(v: RawBrowserVisit): TimelineEntry {
  return {
    id: `browser:${v.visit_id}`,
    type: 'browser',
    timestamp: v.visit_date ?? '',
    contactName: null,
    contactIdentifier: null,
    browser: {
      url: v.url,
      title: v.title || v.domain || v.url,
      domain: v.domain,
      browserName: v.browser,
    },
  };
}

// ── The backup, read once ─────────────────────────────────────────────────────

/** A card from the phone's address book. */
export interface AddressCard {
  id: number;
  first_name: string;
  last_name: string;
  display_name: string;
  organization: string;
  phones: string[];
  emails: string[];
  note: string;
  /** "1984-07-09", or "--07-09" when the card has no year. */
  birthday?: string | null;
  addresses?: ContactAddress[];
}

export interface BackupIndex {
  /** Every record read so far, newest first. */
  entries: TimelineEntry[];
  /** Everyone the records mention, for picking a person. */
  contacts: ContactOption[];
  /** The address book; null until it's read. */
  addressBook: AddressCard[] | null;
  identifierGroupMap: IdentifierGroupMap;
  counts: Record<TimelineEntryType, number>;
  loading: boolean;
  loadingTypes: Set<TimelineEntryType>;
  errors: Partial<Record<TimelineEntryType, string>>;
  messageCap: { loaded: number; total: number } | null;
  /**
   * Set when WhatsApp has more messages than the index reads: only the newest
   * `loaded` of `total` are in the Timeline, search and People.
   */
  whatsappCap: { loaded: number; total: number } | null;
  /**
   * How many conversations (Messages) and chats (WhatsApp) are left out because reading them ran
   * out of time before: the engine was still at it, and every other call waited (OE-354).
   */
  slowChats: { message: number; whatsapp: number };
  loadAllMessages: () => Promise<void>;
  /** Reads one day's messages ahead of the rest, for opening the Timeline on a day. */
  loadDay: (day: string) => void;
  refresh: () => void;
}

// While messages load, hand over what's read at most this often, so search fills in as it goes.
const FLUSH_MS = 1500;

// The engine ran out of time reading one conversation (OE-354). It's still at it, and every other
// call waits for it, so the read stops there, and the app leaves that conversation out from the next
// time on (electron/slowReads.ts): without that, reopening got stuck on the same one again.
export const SLOW_CONVERSATION = "Reading one conversation took too long, so the rest weren't read. "
  + 'Quit and reopen OpenExtract: it leaves that conversation out from then on.';
export const SLOW_CHAT = "Reading one chat took too long, so the rest weren't read. "
  + 'Quit and reopen OpenExtract: it leaves that chat out from then on.';

/** What's said of the conversations (or chats) the read leaves out (slowChats), after "Messages: " or "WhatsApp: ". */
export function slowChatsNote(kind: 'message' | 'whatsapp', count: number): string {
  const noun = kind === 'message' ? 'conversation' : 'chat';
  return count === 1
    ? `one ${noun} is left out of the Timeline and search, because reading it took too long before.`
    : `${count.toLocaleString()} ${noun}s are left out of the Timeline and search, because reading them took too long before.`;
}

function dedupe(entries: TimelineEntry[]): TimelineEntry[] {
  // A message can be in two chats: keep it once.
  const seen = new Set<string>();
  return entries.filter(e => {
    if (seen.has(e.id)) return false;
    seen.add(e.id);
    return true;
  });
}

/**
 * Reads every kind of record in the backup once, for search, People and the
 * Timeline to share. Each kind arrives on its own; messages arrive in batches.
 */
export function useBackupIndex(udid: string): BackupIndex {
  const [rawEntries, setRawEntries] = useState<TimelineEntry[]>([]);
  const [loadingTypes, setLoadingTypes] = useState<Set<TimelineEntryType>>(() => new Set(ALL_KINDS));
  const [errors, setErrors] = useState<Partial<Record<TimelineEntryType, string>>>({});
  const [messageCap, setMessageCap] = useState<{ loaded: number; total: number } | null>(null);
  // How many WhatsApp messages were read and how many there are, when there were too many to read every one
  const [whatsappCap, setWhatsappCap] = useState<{ loaded: number; total: number } | null>(null);
  const [slowChats, setSlowChats] = useState<{ message: number; whatsapp: number }>({ message: 0, whatsapp: 0 });
  const [addressBook, setAddressBook] = useState<AddressCard[] | null>(null);
  const [identifierGroupMap, setIdentifierGroupMap] = useState<IdentifierGroupMap>(new Map());
  const loadEpochRef = useRef(0);
  const conversationsRef = useRef<Conversation[] | null>(null);
  const messagesDoneRef = useRef(false);
  // Days read ahead of the full load, kept through its batches
  const dayEntriesRef = useRef<TimelineEntry[]>([]);
  const daysAskedRef = useRef(new Set<string>());

  const addEntries = useCallback((incoming: TimelineEntry[], type: TimelineEntryType) => {
    const fresh = dedupe(incoming);
    setRawEntries(prev => [...prev.filter(e => e.type !== type), ...fresh]);
    setLoadingTypes(prev => {
      const next = new Set(prev);
      next.delete(type);
      return next;
    });
  }, []);

  const putMessages = useCallback((loaded: TimelineEntry[]) => {
    const all = dedupe([...loaded, ...dayEntriesRef.current]);
    setRawEntries(prev => [...prev.filter(e => e.type !== 'message'), ...all]);
  }, []);

  // WhatsApp's own: replacing only WhatsApp entries, so it never touches sms.db's (and Messages' never touch these)
  const putWhatsApp = useCallback((loaded: TimelineEntry[]) => {
    const fresh = dedupe(loaded);
    setRawEntries(prev => [...prev.filter(e => e.type !== 'whatsapp'), ...fresh]);
  }, []);

  const markError = useCallback((type: TimelineEntryType, msg: string) => {
    setErrors(prev => ({ ...prev, [type]: msg }));
    setLoadingTypes(prev => {
      const next = new Set(prev);
      next.delete(type);
      return next;
    });
  }, []);

  const fetchMessages = useCallback(async (epoch: number) => {
    try {
      const { conversations } = await sidecarCall<{ conversations: Conversation[] }>(
        'list_conversations',
        { udid }
      );
      if (loadEpochRef.current !== epoch) return;
      conversationsRef.current = conversations;
      const slow = new Set((await slowReadsFor(udid)).message);
      if (loadEpochRef.current !== epoch) return;

      // Newest conversations first, so recent messages are searchable soonest
      const sorted = [...conversations].sort((a, b) =>
        (b.last_message_date || '').localeCompare(a.last_message_date || '')
      );

      let loaded = 0;
      const totalAcross = sorted.reduce((s, c) => s + c.message_count, 0);
      const entries: TimelineEntry[] = [];
      let flushedAt = Date.now();
      let left = 0;
      let stopped: string | null = null;

      for (const conv of sorted) {
        if (loaded >= MAX_MESSAGES) break;
        if (slow.has(conv.chat_id)) {
          left += 1;
          continue;
        }
        try {
          // Every message in this conversation, a page at a time
          let offset = 0;
          const batchSize = 500;
          while (true) {
            const { messages, total } = await sidecarCall<{ messages: Message[]; total: number; next_offset: number }>(
              'get_messages',
              { udid, chat_id: conv.chat_id, offset, limit: batchSize }
            );
            if (loadEpochRef.current !== epoch) return;
            entries.push(...messages.filter(m => !m.is_reaction).map(m => normalizeMessage(m, conv)));
            loaded += messages.length;
            offset += batchSize;
            if (offset >= total || messages.length === 0) break;
          }
        } catch (e: any) {
          // Skip one failed conversation, continue with others; but not when the engine can't
          // answer: the rest would only wait behind it, and be refused.
          if (engineCantAnswer(e)) {
            stopped = ranOutOfTime(e) ? SLOW_CONVERSATION : e.message;
            break;
          }
        }
        if (Date.now() - flushedAt > FLUSH_MS) {
          putMessages(entries);
          flushedAt = Date.now();
        }
      }

      messagesDoneRef.current = true;
      putMessages(entries);
      setSlowChats(prev => ({ ...prev, message: left }));
      if (stopped) {
        markError('message', stopped);
        return;
      }
      setLoadingTypes(prev => {
        const next = new Set(prev);
        next.delete('message');
        return next;
      });
      setMessageCap(loaded < totalAcross ? { loaded, total: totalAcross } : null);
    } catch (e: any) {
      markError('message', e.message || 'Failed to load messages');
    }
  }, [udid, putMessages, markError]);

  const fetchCalls = useCallback(async (epoch: number) => {
    try {
      const res = await sidecarCall<{ calls: RawCall[]; error?: string; empty_reason?: string }>(
        'list_calls',
        { udid, limit: 999999 }
      );
      if (loadEpochRef.current !== epoch) return;
      // No calls with an empty_reason is a normal state, even with an error
      // explaining it (call history is only in encrypted backups). Only an
      // error on its own, like a database that couldn't be read, is a failure.
      if (res.error && !res.empty_reason) throw new Error(res.error);
      addEntries((res.calls ?? []).map(normalizeCall), 'call');
    } catch (e: any) {
      markError('call', e.message || 'Failed to load calls');
    }
  }, [udid, addEntries, markError]);

  const fetchPhotos = useCallback(async (epoch: number) => {
    try {
      const res = await sidecarCall<{ photos: PhotoAsset[]; total: number }>(
        'list_photos',
        { udid, offset: 0, limit: 999999 }
      );
      if (loadEpochRef.current !== epoch) return;
      const normalized = res.photos.map(normalizePhoto).filter((e): e is TimelineEntry => e !== null);
      addEntries(normalized, 'photo');
    } catch (e: any) {
      markError('photo', e.message || 'Failed to load photos');
    }
  }, [udid, addEntries, markError]);

  const fetchVoicemail = useCallback(async (epoch: number) => {
    try {
      const res = await sidecarCall<{ voicemails: RawVoicemail[] }>(
        'list_voicemails',
        { udid }
      );
      if (loadEpochRef.current !== epoch) return;
      addEntries(res.voicemails.map(normalizeVoicemail), 'voicemail');
    } catch (e: any) {
      markError('voicemail', e.message || 'Failed to load voicemail');
    }
  }, [udid, addEntries, markError]);

  const fetchNotes = useCallback(async (epoch: number) => {
    try {
      const res = await sidecarCall<{ notes: RawNote[] }>(
        'list_notes',
        { udid }
      );
      if (loadEpochRef.current !== epoch) return;
      addEntries(res.notes.map(normalizeNote), 'note');
    } catch (e: any) {
      markError('note', e.message || 'Failed to load notes');
    }
  }, [udid, addEntries, markError]);

  const fetchBrowser = useCallback(async (epoch: number) => {
    try {
      // Check first — not every backup has browser history
      const hasRes = await sidecarCall<{ has_any: boolean }>('has_browser_history', { udid });
      if (loadEpochRef.current !== epoch) return;
      if (!hasRes.has_any) {
        // No history — remove from loading set without adding entries
        addEntries([], 'browser');
        return;
      }
      const res = await sidecarCall<{ visits: RawBrowserVisit[] }>(
        'list_browser_history',
        { udid }
      );
      if (loadEpochRef.current !== epoch) return;
      addEntries((res.visits ?? []).map(normalizeBrowserVisit), 'browser');
    } catch (e: any) {
      markError('browser', e.message || 'Failed to load browser history');
    }
  }, [udid, addEntries, markError]);

  // WhatsApp, read like Messages a chat at a time, newest chats first. A backup
  // without it, with none in it, or from a WhatsApp version this app can't read
  // yet is simply empty here (the WhatsApp screen explains which); only a store
  // that's there but unreadable is an error.
  const fetchWhatsApp = useCallback(async (epoch: number) => {
    try {
      const res = await sidecarCall<WhatsAppChatsResult>('list_whatsapp_chats', { udid });
      if (loadEpochRef.current !== epoch) return;
      if (res?.empty_reason) {
        addEntries([], 'whatsapp');
        return;
      }
      if (res?.error) {
        markError('whatsapp', res.error);
        return;
      }

      const slow = new Set((await slowReadsFor(udid)).whatsapp);
      if (loadEpochRef.current !== epoch) return;
      const sorted = [...(res?.conversations ?? [])].sort((a, b) =>
        (b.last_message_date || '').localeCompare(a.last_message_date || '')
      );
      const total = sorted.reduce((s, c) => s + (c.message_count || 0), 0);
      const entries: TimelineEntry[] = [];
      let loaded = 0;
      let capped = false;
      let failure: string | null = null;
      let stopped: string | null = null;
      let left = 0;
      let flushedAt = Date.now();

      for (const conv of sorted) {
        if (loaded >= MAX_WHATSAPP) {
          capped = true;
          break;
        }
        if (slow.has(conv.chat_id)) {
          left += 1;
          continue;
        }
        try {
          let offset = 0;
          while (true) {
            const page = await sidecarCall<WhatsAppMessagesResult>(
              'get_whatsapp_messages',
              { udid, chat_id: conv.chat_id, offset, limit: CHAT_PAGE }
            );
            if (loadEpochRef.current !== epoch) return;
            // A chat that can't be read is skipped; the rest still load
            if (page?.error) {
              if (!page.empty_reason) failure ??= page.error;
              break;
            }
            const messages = page?.messages ?? [];
            for (const m of messages) {
              const entry = normalizeWhatsApp(m, conv);
              if (entry) entries.push(entry);
            }
            loaded += messages.length;
            offset += CHAT_PAGE;
            if (messages.length === 0 || offset >= (page?.total ?? 0)) break;
            // One chat can be bigger than the allowance: keep its newest messages and stop
            if (loaded >= MAX_WHATSAPP) {
              capped = true;
              break;
            }
          }
        } catch (e: any) {
          if (loadEpochRef.current !== epoch) return;
          // As for Messages: the engine can't answer, so the rest would only wait, and be refused
          if (engineCantAnswer(e)) {
            stopped = ranOutOfTime(e) ? SLOW_CHAT : e.message;
            break;
          }
          failure ??= e?.message || "Couldn't read a WhatsApp chat";
        }
        if (Date.now() - flushedAt > FLUSH_MS) {
          putWhatsApp(entries);
          flushedAt = Date.now();
        }
      }

      putWhatsApp(entries);
      setWhatsappCap(capped ? { loaded, total } : null);
      setSlowChats(prev => ({ ...prev, whatsapp: left }));
      if (stopped) {
        markError('whatsapp', stopped);
        return;
      }
      // Every chat failed: say so. Some did: show what could be read.
      if (entries.length === 0 && failure) {
        markError('whatsapp', failure);
        return;
      }
      setLoadingTypes(prev => {
        const next = new Set(prev);
        next.delete('whatsapp');
        return next;
      });
    } catch (e: any) {
      if (loadEpochRef.current !== epoch) return;
      markError('whatsapp', e?.message || "Couldn't read WhatsApp");
    }
  }, [udid, addEntries, putWhatsApp, markError]);

  const fetchAddressBook = useCallback(async (epoch: number) => {
    try {
      const res = await sidecarCall<{ contacts: AddressCard[] }>('list_contacts', { udid });
      if (loadEpochRef.current !== epoch) return;
      setAddressBook(res.contacts ?? []);
      setIdentifierGroupMap(buildIdentifierGroupMap(res.contacts ?? []));
    } catch {
      // Non-critical: people are grouped by number alone, and the card links are left out
      setAddressBook([]);
    }
  }, [udid]);

  const load = useCallback(() => {
    loadEpochRef.current += 1;
    const epoch = loadEpochRef.current;
    setRawEntries([]);
    setErrors({});
    setMessageCap(null);
    setWhatsappCap(null);
    setSlowChats({ message: 0, whatsapp: 0 });
    setAddressBook(null);
    setLoadingTypes(new Set(ALL_KINDS));
    conversationsRef.current = null;
    messagesDoneRef.current = false;
    dayEntriesRef.current = [];
    daysAskedRef.current = new Set();

    // Fire all fetches in parallel; each one updates state independently
    fetchMessages(epoch);
    fetchWhatsApp(epoch);
    fetchCalls(epoch);
    fetchPhotos(epoch);
    fetchVoicemail(epoch);
    fetchNotes(epoch);
    fetchBrowser(epoch);
    fetchAddressBook(epoch);
  }, [fetchMessages, fetchWhatsApp, fetchCalls, fetchPhotos, fetchVoicemail, fetchNotes, fetchBrowser, fetchAddressBook]);

  useEffect(() => {
    load();
    // Closing the backup stops the load
    return () => {
      loadEpochRef.current += 1;
    };
  }, [load]);

  const loadDay = useCallback(async (day: string) => {
    if (messagesDoneRef.current || daysAskedRef.current.has(day)) return;
    daysAskedRef.current.add(day);
    const epoch = loadEpochRef.current;
    try {
      const conversations = conversationsRef.current
        ?? (await sidecarCall<{ conversations: Conversation[] }>('list_conversations', { udid })).conversations;
      const byId = new Map(conversations.map(c => [c.chat_id, c]));
      const res = await sidecarCall<{ conversations: { chat_id: number; messages: Message[] }[] }>(
        'get_messages_on_day',
        { udid, day }
      );
      if (loadEpochRef.current !== epoch || messagesDoneRef.current) return;
      const dayEntries: TimelineEntry[] = [];
      for (const { chat_id, messages } of res.conversations) {
        const conv = byId.get(chat_id);
        if (conv) dayEntries.push(...messages.filter(m => !m.is_reaction).map(m => normalizeMessage(m, conv)));
      }
      dayEntriesRef.current = [...dayEntriesRef.current, ...dayEntries];
      setRawEntries(prev => {
        const have = new Set(prev.map(e => e.id));
        return [...prev, ...dedupe(dayEntries).filter(e => !have.has(e.id))];
      });
    } catch {
      // The full load still reaches that day
    }
  }, [udid]);

  // Load all messages (user-triggered, removes the cap)
  const loadAllMessages = useCallback(async () => {
    if (!messageCap) return;
    loadEpochRef.current += 1;
    const epoch = loadEpochRef.current;
    setLoadingTypes(prev => new Set([...prev, 'message']));
    try {
      const { conversations } = await sidecarCall<{ conversations: Conversation[] }>(
        'list_conversations',
        { udid }
      );
      if (loadEpochRef.current !== epoch) return;
      const slow = new Set((await slowReadsFor(udid)).message);
      const entries: TimelineEntry[] = [];
      for (const conv of conversations) {
        if (slow.has(conv.chat_id)) continue;
        try {
          const { messages } = await sidecarCall<{ messages: Message[]; total: number; next_offset: number }>(
            'get_messages',
            { udid, chat_id: conv.chat_id, offset: 0, limit: conv.message_count }
          );
          if (loadEpochRef.current !== epoch) return;
          entries.push(...messages.filter(m => !m.is_reaction).map(m => normalizeMessage(m, conv)));
        } catch (e: any) {
          // Skip; but the rest would only wait behind an engine that can't answer
          if (engineCantAnswer(e)) break;
        }
      }
      addEntries(entries, 'message');
      setMessageCap(null);
    } catch (e: any) {
      markError('message', e.message || 'Failed to load all messages');
    }
  }, [udid, messageCap, addEntries, markError]);

  // Sorted once here, so every filter downstream keeps the order for free
  const entries = useMemo(
    () => [...rawEntries].sort((a, b) => (b.timestamp ?? '').localeCompare(a.timestamp ?? '')),
    [rawEntries],
  );

  const contacts = useMemo((): ContactOption[] => buildContactOptions(rawEntries), [rawEntries]);

  const counts = useMemo((): Record<TimelineEntryType, number> => {
    const c: Record<TimelineEntryType, number> = {
      message: 0, whatsapp: 0, call: 0, photo: 0, voicemail: 0, note: 0, browser: 0,
    };
    for (const e of rawEntries) if (!deletedNote(e)) c[e.type]++;
    // When messages are capped, show the real total rather than the loaded subset
    if (messageCap) c.message = messageCap.total;
    if (whatsappCap) c.whatsapp = whatsappCap.total;
    return c;
  }, [rawEntries, messageCap, whatsappCap]);

  return useMemo(() => ({
    entries,
    contacts,
    addressBook,
    identifierGroupMap,
    counts,
    loading: loadingTypes.size > 0,
    loadingTypes,
    errors,
    messageCap,
    whatsappCap,
    slowChats,
    loadAllMessages,
    loadDay,
    refresh: load,
  }), [entries, contacts, addressBook, identifierGroupMap, counts, loadingTypes, errors, messageCap, whatsappCap, slowChats, loadAllMessages, loadDay, load]);
}

// ── One filtered view of it ───────────────────────────────────────────────────

export interface UseTimelineReturn {
  /** Everything loaded, before any filter, newest first. */
  allEntries: TimelineEntry[];
  /** What the filters let through, newest first: the whole list (the screens show it a part at a time as you scroll). */
  filteredEntries: TimelineEntry[];
  /** Every entry the Timeline shows with no filter at all (deleted notes left out): what Save all saves. */
  everyEntry: TimelineEntry[];
  allContacts: ContactOption[];
  /** Of each kind, how many the person, dates and search leave: what ticking that kind would show. */
  counts: Record<TimelineEntryType, number>;
  /** Of each kind, how many the whole backup has. */
  totals: Record<TimelineEntryType, number>;
  totalFiltered: number;
  loading: boolean;
  loadingTypes: Set<TimelineEntryType>;
  errors: Partial<Record<TimelineEntryType, string>>;
  messageCap: { loaded: number; total: number } | null;
  whatsappCap: { loaded: number; total: number } | null;
  filters: TimelineFilters;
  setFilters: (patch: Partial<TimelineFilters>) => void;
  loadAllMessages: () => Promise<void>;
  refresh: () => void;
}

// `startingFilters` opens the view on a filter, such as a day from the Year view.
export function useTimeline(index: BackupIndex, startingFilters?: Partial<TimelineFilters>): UseTimelineReturn {
  const [filters, setFiltersState] = useState<TimelineFilters>({ ...DEFAULT_FILTERS, ...startingFilters });
  const { entries: allEntries, contacts: allContacts, identifierGroupMap, loadDay, counts: totals } = index;

  // Opening on one day with messages showing: read that day ahead of the rest
  const openDay = filters.dateFrom && filters.dateFrom === filters.dateTo && filters.types.has('message')
    ? filters.dateFrom
    : null;
  useEffect(() => {
    if (openDay) loadDay(openDay);
  }, [openDay, loadDay]);

  // ── Filtered entries, newest first, and what each kind would add ──────────
  // `counts` goes through every filter but the kinds: it's how many of each
  // kind ticking its chip would show, so with someone chosen a chip counts only
  // what's with them.
  const { filteredEntries, counts } = useMemo((): {
    filteredEntries: TimelineEntry[]; counts: Record<TimelineEntryType, number>;
  } => {
    const { types, contactIdentifier, dateFrom, dateTo, searchQuery } = filters;
    const terms = parseQuery(searchQuery);
    // Use local midnight for both bounds so the user's chosen calendar day is
    // respected regardless of their UTC offset.  Appending 'T00:00:00' (no Z)
    // makes the Date constructor treat it as local time, matching 'T23:59:59'.
    const fromMs = dateFrom ? new Date(dateFrom + 'T00:00:00').getTime() : null;
    const toMs = dateTo ? new Date(dateTo + 'T23:59:59.999').getTime() : null;

    // ── Contact matching ───────────────────────────────────────────────────
    // Someone's stream is only what passed between you: texts and WhatsApp
    // messages (with the photos sent in them), calls, voicemail and the notes
    // you share. A text, call or voicemail is theirs by its identifier (exact,
    // normalised phone, or on the same address-book card) or by their name.
    // A WhatsApp message is theirs by its number (or a number on their card)
    // only, never by name: People counts it the same way (gather.ts). A shared
    // note is theirs when one of its people is them. Camera-roll photos, notes
    // no one else has and web visits are yours alone, so they're never in it.
    let matchesContact: ((e: TimelineEntry) => boolean) | null = null;

    if (contactIdentifier) {
      const { rows: theirs, name: selectedName } = matchPerson(contactIdentifier, allEntries, allContacts, identifierGroupMap);

      // Every raw identifier seen in the entries that belongs to this contact
      const contactIds = new Set<string>();
      for (const e of theirs) contactIds.add(e.contactIdentifier!);

      // Every number and address on the cards of the identifiers above, worked
      // out the first time something needs it: their WhatsApp number, or the
      // address a note is shared with, can be on their card without being on
      // any of their texts or calls.
      let cardIds: Set<string> | null = null;
      const onTheirCards = (id: string): boolean => {
        if (cardIds === null) {
          cardIds = new Set();
          for (const cid of contactIds) for (const x of getContactGroup(cid, identifierGroupMap) ?? []) cardIds.add(x);
        }
        return cardIds.has(id) || cardIds.has(id.toLowerCase()) || cardIds.has(normPhone(id));
      };
      const isTheirs = (id: string): boolean => {
        if (contactIds.has(id)) return true;
        // Normalised phone fallback for slight formatting differences
        for (const cid of contactIds) {
          if (identifiersMatch(cid, id)) return true;
        }
        return false;
      };

      matchesContact = (e: TimelineEntry): boolean => {
        if (e.type === 'photo' || e.type === 'browser') return false;
        if (e.type === 'note') return (e.note?.sharedWith ?? []).some(id => isTheirs(id) || onTheirCards(id));
        if (e.contactIdentifier) {
          if (isTheirs(e.contactIdentifier)) return true;
          if (e.type === 'whatsapp') return onTheirCards(e.contactIdentifier);
          // As is a record named only by its number (gather.ts counts it for them too)
          if (namedByNumber(e) && onTheirCards(e.contactIdentifier)) return true;
          return !!selectedName && e.contactName?.toLowerCase() === selectedName;
        }
        // A WhatsApp chat with no number WhatsApp could tie it to isn't anyone's, nor is a call or
        // voicemail with no number at all (which the engine names "Unknown")
        if (e.type === 'whatsapp' || noCallerId(e)) return false;
        // An app's call, with a name but no identifier
        return !!selectedName && e.contactName?.toLowerCase() === selectedName;
      };
    }

    const inView = (e: TimelineEntry): boolean => {
      if (matchesContact ? !matchesContact(e) : deletedNote(e)) return false;

      if (fromMs || toMs) {
        if (!e.timestamp) return false; // undated entries can't be placed in a date range
        const ts = new Date(e.timestamp).getTime();
        if (fromMs && ts < fromMs) return false;
        if (toMs && ts > toMs) return false;
      }

      return terms.length === 0 || matchesTerms(searchText(e), terms);
    };

    // Nothing but the kinds chosen: every entry is in view, and the backup's
    // own totals stand (they count capped messages in full).
    if (!matchesContact && !fromMs && !toMs && terms.length === 0) {
      return { filteredEntries: allEntries.filter(e => types.has(e.type) && !deletedNote(e)), counts: totals };
    }

    // In someone's stream, Photos are the photos sent in your chats with them:
    // with Photos ticked, a text or WhatsApp message that carries one shows
    // even when its own kind isn't ticked.
    const photosOn = !!matchesContact && types.has('photo');
    const c: Record<TimelineEntryType, number> = {
      message: 0, whatsapp: 0, call: 0, photo: 0, voicemail: 0, note: 0, browser: 0,
    };
    const out: TimelineEntry[] = [];
    for (const e of allEntries) {
      if (!inView(e)) continue;
      c[e.type]++;
      const photos = matchesContact ? photosIn(e) : 0;
      c.photo += photos;
      if (types.has(e.type) || (photosOn && photos > 0)) out.push(e);
    }
    return { filteredEntries: out, counts: c };
  }, [allEntries, filters, allContacts, identifierGroupMap, totals]);

  const setFilters = useCallback((patch: Partial<TimelineFilters>) => {
    setFiltersState(prev => ({ ...prev, ...patch }));
  }, []);

  const everyEntry = useMemo(() => allEntries.filter(e => !deletedNote(e)), [allEntries]);

  return {
    allEntries,
    filteredEntries,
    everyEntry,
    allContacts,
    counts,
    totals,
    totalFiltered: filteredEntries.length,
    loading: index.loading,
    loadingTypes: index.loadingTypes,
    errors: index.errors,
    messageCap: index.messageCap,
    whatsappCap: index.whatsappCap,
    filters,
    setFilters,
    loadAllMessages: index.loadAllMessages,
    refresh: index.refresh,
  };
}
