export {};
const fs = require('fs');

/**
 * The activity log: what someone did in OpenExtract, as actions and counts only. It
 * stays on this computer. Settings shows it in full and can clear it or turn it off,
 * and it leaves the computer only inside a feedback report or a thank-you, where the
 * person sees the exact words first and chooses to include them.
 *
 * Never content. That's kept by what an entry can hold, not by cleaning text after:
 * every field is a number, true/false, or a word from one of the lists below, and
 * safeEvent() drops anything else before an entry is written. There is no field
 * that takes free text, so a name, a message, a search or a folder can't get in.
 * scripts/activity-log.test.mjs tries to sneak them in.
 */

// ── What an entry can say ─────────────────────────────────────────────────

/** Screens. Same ids as the backup's tabs (src/components/explore/sections.ts), plus the app's own. */
export const SCREENS = [
  'backups', 'create_backup',
  'home', 'dashboard', 'people', 'timeline', 'year', 'messages', 'whatsapp', 'photos', 'contacts', 'calls',
  'notes', 'voicemail', 'podcasts', 'voice_memos', 'calendar', 'files', 'browser_history', 'record_recovery', 'export',
] as const;
export type Screen = typeof SCREENS[number];

/**
 * Lists within a screen: Voicemail's Voicemail, Spam and Deleted. A list tab opened is
 * an entry of its own, and counts per list go in `n` under the same names.
 */
export const LISTS = ['voicemail', 'spam', 'deleted'] as const;
export type List = typeof LISTS[number];

/** A list as the person saw its tab: "Looked at Deleted voicemails". */
const LIST_WORDS: Record<List, string> = { voicemail: 'Voicemail', spam: 'Spam voicemails', deleted: 'Deleted voicemails' };
/** A list as its tab is named. */
const LIST_NAMES: Record<List, string> = { voicemail: 'Voicemail', spam: 'Spam', deleted: 'Deleted' };

const SCREEN_NAMES: Record<Screen, string> = {
  backups: 'the list of backups', create_backup: 'Back up my iPhone',
  home: "the backup's main page", dashboard: 'Backup details', people: 'People', timeline: 'Timeline', year: 'Year',
  messages: 'Messages', whatsapp: 'WhatsApp', photos: 'Photos', contacts: 'Address book', calls: 'Calls',
  notes: 'Notes', voicemail: 'Voicemail', podcasts: 'Podcasts', voice_memos: 'Voice Memos', calendar: 'Calendar', files: 'Files',
  browser_history: 'Web history', record_recovery: 'Recover deleted', export: 'Save to computer',
};

/** Kinds of data a save can be of. */
export const KINDS = [
  'everything',
  'conversation', 'conversations', 'photos', 'voicemails', 'calls', 'notes', 'contacts', 'bundle', 'person',
  'browser_history', 'whatsapp_chat', 'whatsapp_chats', 'podcasts', 'voice_memos', 'calendar',
  'recovered_messages', 'timeline', 'file', 'chat_media', 'chat_pictures', 'phone_files',
] as const;
export type Kind = typeof KINDS[number];

/** What a save was of, one and many: "a conversation" / "3 conversations". */
const KIND_NOUNS: Record<Kind, [string, string]> = {
  everything: ['kind of data', 'kinds of data'],
  conversation: ['conversation', 'conversations'], conversations: ['conversation', 'conversations'],
  photos: ['photo', 'photos'], voicemails: ['voicemail', 'voicemails'], calls: ['call', 'calls'],
  notes: ['note', 'notes'], contacts: ['contact', 'contacts'], bundle: ['data bundle', 'data bundles'],
  person: ["person's history", "people's histories"], browser_history: ['web page visit', 'web page visits'],
  whatsapp_chat: ['WhatsApp chat', 'WhatsApp chats'], whatsapp_chats: ['WhatsApp chat', 'WhatsApp chats'],
  podcasts: ['podcast', 'podcasts'], voice_memos: ['voice memo', 'voice memos'],
  calendar: ['calendar event', 'calendar events'], recovered_messages: ['recovered message', 'recovered messages'],
  timeline: ['Timeline', 'Timelines'], file: ['file', 'files'],
  chat_media: ['file from a chat', 'files from chats'],
  chat_pictures: ['photo or video from chats, without the messages', 'photos and videos from chats, without the messages'],
  phone_files: ['file from the Files app', 'files from the Files app'],
};

export const FORMATS = ['pdf', 'csv', 'txt', 'html', 'json', 'vcf', 'ics', 'xlsx', 'md', 'zip', 'files', 'jpeg'] as const;
export type Format = typeof FORMATS[number];

/** Counts an entry can carry. */
export const COUNTS = {
  selected: 'chosen',
  saved: 'saved',
  already_there: 'already in the folder',
  not_in_backup: "weren't in the backup",
  missing_from_folder: "were missing from the backup's folder",
  unreadable: "couldn't be read from the backup",
  failed: "couldn't be saved",
  results: 'found',
  backups: 'backups',
  iphones: 'iPhones',
  missing: "files missing from the backup's folder",
  parts: 'parts',
  voicemail: 'in Voicemail',
  spam: 'in Spam',
  deleted: 'in Deleted',
  no_recording: 'had no recording in the backup',
  not_converted: "couldn't be made into an MP3",
  kept_heic: "couldn't be made into a JPEG",
  messages: 'messages',
  // One person's history, kind by kind (with `messages`)
  whatsapp: 'WhatsApp messages',
  calls: 'calls',
  voicemails: 'voicemails',
  notes: 'shared notes',
  files_not_in_backup: "files weren't in the backup",
  files_failed: "files couldn't be read",
} as const;
export type CountKey = keyof typeof COUNTS;

export const EVENTS = [
  'app.started',      // the app opened
  'screen',           // a screen was opened (screen)
  'backups.listed',   // the list of backups was read (n.backups)
  'backup.opened',    // a backup was opened (model, ios, encrypted, gb)
  'backup.password',  // a backup password was tried (ok)
  'backup.checked',   // the backup's files were checked (n.missing)
  'voicemail.checked', // Voicemail's lists were counted (n.voicemail, n.spam, n.deleted, n.no_recording)
  'search',           // a search ran (screen, n.results); never what was searched for
  'saved',            // something was saved to the computer (kind, format, counts)
  'iphones.searched', // Back up my iPhone looked for iPhones (n.iphones)
  'backup.made',      // a backup of an iPhone ran (ok)
  'recovery.ran',     // Recover deleted ran (n.results)
  'backup.trashed',   // a backup was moved to the Trash (ok)
  'error',            // something failed (method); the error itself goes only in a report
  'app.error',        // OpenExtract itself hit an error (where)
] as const;
export type EventName = typeof EVENTS[number];

export const ERROR_PLACES = ['main', 'promise', 'window', 'window-gone', 'child-gone', 'not-responding', 'picker'] as const;
export type ErrorPlace = typeof ERROR_PLACES[number];

export interface ActivityEvent {
  /** When, in ms since 1970. */
  t: number;
  e: EventName;
  screen?: Screen;
  /** The list tab opened on the screen (Voicemail's Deleted). */
  list?: List;
  kind?: Kind;
  format?: Format;
  /** An engine method's name ("list_photos"): code, never data. */
  method?: string;
  where?: ErrorPlace;
  /** Hardware model, e.g. "iPhone14,2" (not the name someone gave the phone). */
  model?: string;
  /** iOS major version. */
  ios?: number;
  encrypted?: boolean;
  /** Backup size, whole GB. */
  gb?: number;
  ok?: boolean;
  /** How long it took, ms. */
  ms?: number;
  /** App version, e.g. "0.23.0". */
  version?: string;
  n?: Partial<Record<CountKey, number>>;
}

import { engineArea } from './engineAreas';

const METHOD_PATTERN = /^[a-z][a-z0-9_]*(?:[.:][a-z][a-z0-9_]*)?$/;
const MODEL_PATTERN = /^(?:iPhone|iPad|iPod)\d{1,2},\d{1,2}$/;
const VERSION_PATTERN = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;

const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === 'string' && (list as readonly string[]).includes(v);
const count = (v: unknown, max = 10_000_000): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? Math.round(v) : undefined;

/**
 * The entry with only what an entry may hold, or null if it isn't one. Everything the
 * log writes goes through here, including what's read back from its file.
 */
export function safeEvent(raw: any): ActivityEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = count(raw.t, 8.64e15);
  if (t === undefined || !isOneOf(EVENTS, raw.e)) return null;
  const ev: ActivityEvent = { t, e: raw.e };
  if (isOneOf(SCREENS, raw.screen)) ev.screen = raw.screen;
  if (ev.screen === 'voicemail' && isOneOf(LISTS, raw.list)) ev.list = raw.list;
  if (isOneOf(KINDS, raw.kind)) ev.kind = raw.kind;
  if (isOneOf(FORMATS, raw.format)) ev.format = raw.format;
  if (isOneOf(ERROR_PLACES, raw.where)) ev.where = raw.where;
  if (typeof raw.method === 'string' && raw.method.length <= 40 && METHOD_PATTERN.test(raw.method)) ev.method = raw.method;
  if (typeof raw.model === 'string' && MODEL_PATTERN.test(raw.model)) ev.model = raw.model;
  if (typeof raw.version === 'string' && VERSION_PATTERN.test(raw.version)) ev.version = raw.version;
  const ios = count(raw.ios, 99);
  if (ios !== undefined) ev.ios = ios;
  const gb = count(raw.gb, 100_000);
  if (gb !== undefined) ev.gb = gb;
  const ms = count(raw.ms, 7 * 24 * 3600_000);
  if (ms !== undefined) ev.ms = ms;
  if (typeof raw.encrypted === 'boolean') ev.encrypted = raw.encrypted;
  if (typeof raw.ok === 'boolean') ev.ok = raw.ok;
  if (raw.n && typeof raw.n === 'object') {
    const n: Partial<Record<CountKey, number>> = {};
    for (const key of Object.keys(COUNTS) as CountKey[]) {
      const v = count(raw.n[key]);
      if (v !== undefined) n[key] = v;
    }
    if (Object.keys(n).length) ev.n = n;
  }
  return ev;
}

// ── From engine calls to entries ──────────────────────────────────────────

/** Saves: the engine method (or the main process's PDF handler) and the kind of data. */
const SAVE_KINDS: Record<string, Kind> = {
  export_conversation: 'conversation', export_conversations: 'conversations', export_photos: 'photos',
  export_voicemails: 'voicemails', export_calls: 'calls', export_notes: 'notes', export_contacts: 'contacts',
  export_bundle: 'bundle', export_person: 'person', export_browser_history: 'browser_history',
  export_whatsapp_chat: 'whatsapp_chat', export_whatsapp_chats: 'whatsapp_chats', export_podcasts: 'podcasts',
  export_voice_memos: 'voice_memos', export_calendar: 'calendar', export_recovered_messages: 'recovered_messages',
  'pdf:page': 'timeline', write_file: 'file', save_chat_media: 'chat_media', save_chat_pictures: 'chat_pictures', export_files: 'phone_files',
};

// The params that list what was chosen to save: only how many there are is kept.
const SELECTION_PARAMS = [
  'chat_ids', 'note_ids', 'call_ids', 'voicemail_ids', 'photo_ids', 'ids', 'memo_ids', 'episode_ids',
  'event_ids', 'message_ids', 'whatsapp_chat_ids', 'whatsapp_message_ids', 'contact_ids', 'visit_ids', 'recovery_ids', 'files',
  'attachment_ids', 'file_ids',
];

// Counts in a save's result, by the names the engine uses, and the count each becomes.
const RESULT_COUNTS: Record<string, CountKey> = {
  exported: 'saved', count: 'saved', copied: 'saved',
  already_there: 'already_there',
  not_in_backup: 'not_in_backup',
  missing_from_folder: 'missing_from_folder',
  unreadable: 'unreadable',
  errors: 'failed', failed: 'failed',
  parts: 'parts',
  no_recording: 'no_recording',
  not_converted: 'not_converted',
  kept_heic: 'kept_heic',
  // A conversation's save, and the files in it that it couldn't copy or draw (OE-393)
  message_count: 'messages', failed_files: 'files_failed', files_not_in_backup: 'files_not_in_backup',
};

function lengthOf(v: unknown): number | undefined {
  if (Array.isArray(v)) return v.length;
  if (v && typeof v === 'object') return Object.keys(v).length;
  return undefined;
}

/** Counts from a save's result: top-level numbers, and the ones nested a level down (bundle.py's per-kind counts) added up. */
function resultCounts(result: any): Partial<Record<CountKey, number>> {
  const n: Partial<Record<CountKey, number>> = {};
  const add = (key: CountKey, v: unknown) => {
    const c = count(v);
    if (c !== undefined) n[key] = (n[key] ?? 0) + c;
  };
  if (!result || typeof result !== 'object') return n;
  for (const [name, key] of Object.entries(RESULT_COUNTS)) {
    const v = result[name];
    if (typeof v === 'number') add(key, v);
    // "exported" is a list of files in some results (notes.py).
    else if (name === 'exported' && Array.isArray(v) && result.count === undefined) add(key, v.length);
  }
  // How many of each list a save held (voicemail.py: "lists": {"deleted": 205, …}).
  if (result.lists && typeof result.lists === 'object') {
    for (const list of LISTS) add(list, result.lists[list]);
  }
  return n;
}

function saveFormat(method: string, params: any): Format | undefined {
  if (method.startsWith('pdf:')) return 'pdf';
  const f = typeof params?.format === 'string' ? params.format.toLowerCase() : undefined;
  // Photos: the originals, or HEIC ones made into JPEGs
  if (method === 'export_photos' && params?.options?.format === 'jpeg') return 'jpeg';
  // These save files, unless only a spreadsheet was asked for. A Voice Memos spreadsheet read
  // "Saved 168 voice memos" beside the audio files' save, as if both were recordings (OE-270).
  if (method === 'export_photos' || method === 'export_voicemails' || method === 'export_voice_memos'
      || method === 'export_podcasts') return f === 'csv' ? 'csv' : 'files';
  if (method === 'save_chat_media' || method === 'save_chat_pictures' || method === 'export_files') return 'files';
  return isOneOf(FORMATS, f) ? f : undefined;
}

export type CallOutcome = { ok: true; result: any } | { ok: false; error: string };

/**
 * What an engine call means for the activity log, or null if it's not worth a line
 * (thumbnails, pages of a list, …). Reads params and the result for counts, ids'
 * numbers and fixed words only; nothing else from them is kept.
 */
export function describeCall(method: string, params: any, outcome: CallOutcome, ms?: number): ActivityEvent | null {
  const t = Date.now();
  const ok = outcome.ok && !(outcome.result && typeof outcome.result === 'object'
    && typeof outcome.result.error === 'string' && outcome.result.error && !outcome.result.empty_reason);
  const result = outcome.ok ? outcome.result : null;

  const saveMethod = method.startsWith('pdf:') && method !== 'pdf:page' ? method.slice(4) : method;
  const kind = SAVE_KINDS[saveMethod];
  if (kind) {
    const n: Partial<Record<CountKey, number>> = ok ? resultCounts(result) : {};
    if (kind === 'person') {
      // The ids sent are chats, calls and voicemails mixed, so how many says nothing. What was saved
      // is the count of items, and `selected` is there only when the dates, a search or Photos
      // picked some of them out: "only the latest month was saved" could be either (OE-396).
      const items = n.messages;
      delete n.messages;
      const media = ok ? result?.media : undefined;
      const held = ok ? result?.counts : undefined;
      return safeEvent({
        t, e: 'saved', kind, format: saveFormat(method, params), ok, ms, method: ok ? undefined : method,
        n: {
          ...n, saved: items, selected: params?.message_ids || params?.whatsapp_message_ids ? items : undefined,
          messages: held?.message, whatsapp: held?.whatsapp, calls: held?.call, voicemails: held?.voicemail, notes: held?.note,
          files_not_in_backup: media?.not_in_backup, files_failed: media?.failed,
        },
      });
    }
    // What was chosen is chats, and what's counted is their photos: "460 of 97" would say nothing
    for (const key of kind === 'chat_pictures' ? [] : SELECTION_PARAMS) {
      const len = lengthOf(params?.[key]);
      if (len !== undefined) n.selected = (n.selected ?? 0) + len;
    }
    return safeEvent({ t, e: 'saved', kind, format: saveFormat(method, params), ok, ms, n, method: ok ? undefined : method });
  }

  if (!ok) {
    // Lookups that fail on their own often (a photo with no thumbnail) aren't worth a line.
    if (/thumbnail|offset|^ping$/.test(method)) return null;
    return safeEvent({ t, e: 'error', method, ms });
  }

  switch (method) {
    case 'list_backups':
      return safeEvent({ t, e: 'backups.listed', n: { backups: lengthOf(result?.backups) } });
    case 'open_backup': {
      if (result?.status === 'password_required') return null;
      const info = result?.info ?? {};
      const ios = typeof info.product_version === 'string' ? parseInt(info.product_version, 10) : undefined;
      return safeEvent({
        t, e: 'backup.opened', ms, model: info.product_type, ios, encrypted: info.encrypted,
        gb: typeof info.size_gb === 'number' ? info.size_gb : undefined,
      });
    }
    case 'validate_password':
      return safeEvent({ t, e: 'backup.password', ok: result?.valid !== false && result?.ok !== false });
    case 'check_backup_files':
      return safeEvent({ t, e: 'backup.checked', ms, n: { missing: result?.missing } });
    case 'check_voicemail': {
      // Counts per list, and how many of them have no recording in the backup (voicemail.py)
      const lists = result?.lists ?? {};
      const missing = result?.no_recording ?? {};
      const noRecording = LISTS.reduce((sum, list) => sum + (count(missing[list]) ?? 0), 0);
      return safeEvent({
        t, e: 'voicemail.checked', ms,
        n: { voicemail: lists.voicemail, spam: lists.spam, deleted: lists.deleted, no_recording: noRecording },
      });
    }
    case 'search_messages':
    case 'search_whatsapp_messages':
      return safeEvent({
        t, e: 'search', ms, screen: method === 'search_messages' ? 'messages' : 'whatsapp',
        n: { results: lengthOf(result?.results ?? result?.messages ?? result) },
      });
    case 'backup.list_devices':
      return safeEvent({ t, e: 'iphones.searched', ms, n: { iphones: lengthOf(result?.devices ?? result) } });
    case 'backup.start':
      return safeEvent({ t, e: 'backup.made', ok: true, ms });
    case 'recover_messages':
    {
      const byChat = result?.messages_by_conversation;
      const found = byChat && typeof byChat === 'object'
        ? Object.values(byChat).reduce((sum: number, list: any) => sum + (lengthOf(list) ?? 0), 0)
        : undefined;
      return safeEvent({ t, e: 'recovery.ran', ms, n: { results: found } });
    }
    default:
      return null;
  }
}

/**
 * Save everything, once it's over: how many kinds of data were ticked, saved and not. Each kind's own
 * save has its entry already; this one says they were one save. `ok` is false when it was cut short.
 */
export function everythingSaved(counts: any): ActivityEvent | null {
  return safeEvent({
    t: Date.now(), e: 'saved', kind: 'everything', ok: counts?.ok, ms: counts?.ms,
    n: { selected: counts?.selected, saved: counts?.saved, failed: counts?.failed },
  });
}

// ── Reading it ────────────────────────────────────────────────────────────
// In everyday words, as someone would tell a friend what they did. The window lays the
// entries out (src/lib/activity.ts); these are the sentences.

function n(count: number): string {
  return count.toLocaleString('en-US');
}

function noun(kind: Kind | undefined, count: number): string {
  const [one, many] = kind ? KIND_NOUNS[kind] : ['thing', 'things'];
  return count === 1 ? one : many;
}

/** "took 4 seconds", "took 2 minutes"; nothing under 2 seconds, which nobody notices. */
function took(ms: number | undefined): string {
  if (ms === undefined || ms < 2000) return '';
  if (ms < 90_000) return ` (took ${Math.round(ms / 1000)} seconds)`;
  const min = Math.round(ms / 60_000);
  return ` (took ${min} minute${min === 1 ? '' : 's'})`;
}

const FORMAT_WORDS: Partial<Record<Format, string>> = {
  pdf: 'as a PDF', csv: 'as a spreadsheet (CSV)', xlsx: 'as a spreadsheet', txt: 'as text', html: 'as a webpage',
  json: 'as data (JSON)', vcf: 'as contact cards', ics: 'as a calendar file', md: 'as Markdown', zip: 'as a zip file',
  jpeg: 'as JPEGs',
};

const TIMES = ['never', 'once', 'twice'];
function times(count: number): string {
  return TIMES[count] ?? `${n(count)} times`;
}

/** "found 1", "found 12", "didn't find any". */
function found(count: number | undefined, what?: [string, string]): string {
  if (!count) return what ? `didn't find any ${what[1]}` : "didn't find any";
  return what ? `found ${n(count)} ${count === 1 ? what[0] : what[1]}` : `found ${n(count)}`;
}

/** What happened to the rest of a save, one and many. */
const LEFT_OVER = {
  already_there: ['was already in the folder', 'were already in the folder'],
  not_in_backup: ["wasn't in the backup", "weren't in the backup"],
  missing_from_folder: ["was missing from the backup's folder", "were missing from the backup's folder"],
  unreadable: ["couldn't be read from the backup", "couldn't be read from the backup"],
  failed: ["couldn't be saved", "couldn't be saved"],
  no_recording: ['had no recording in the backup', 'had no recording in the backup'],
  not_converted: ["couldn't be made into an MP3", "couldn't be made into an MP3"],
  kept_heic: ["couldn't be made into a JPEG", "couldn't be made into a JPEG"],
  files_not_in_backup: ["file wasn't in the backup", "files weren't in the backup"],
  files_failed: ["file couldn't be read", "files couldn't be read"],
} as const;

/**
 * Which lists a save held: " from Deleted" for one, " (318 Voicemail, 14 Spam, 205 Deleted)"
 * for more, "" when the save didn't say.
 */
function listsWords(c: Partial<Record<CountKey, number>>): string {
  const held = LISTS.filter(list => c[list]);
  if (!held.length) return '';
  if (held.length === 1) return ` from ${LIST_NAMES[held[0]]}`;
  return ` (${held.map(list => `${n(c[list]!)} ${LIST_NAMES[list]}`).join(', ')})`;
}

/** "318 in Voicemail, 14 in Spam and 205 in Deleted". */
function listCounts(c: Partial<Record<CountKey, number>>): string {
  const parts = LISTS.map(list => `${n(c[list] ?? 0)} in ${LIST_NAMES[list]}`);
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** What one person's history can hold, one and many. */
const PERSON_KINDS: [CountKey, string, string][] = [
  ['messages', 'message', 'messages'], ['whatsapp', 'WhatsApp message', 'WhatsApp messages'], ['calls', 'call', 'calls'],
  ['voicemails', 'voicemail', 'voicemails'], ['notes', 'shared note', 'shared notes'],
];

function savedSentence(ev: ActivityEvent): string {
  if (ev.kind === 'everything') return everythingSentence(ev);
  const as = ev.format && FORMAT_WORDS[ev.format] ? ` ${FORMAT_WORDS[ev.format]}` : '';
  if (ev.ok === false) {
    return `Tried to save ${ev.kind ? KIND_NOUNS[ev.kind][1] : 'something'}${as}, but it didn't work${took(ev.ms)}`;
  }
  const c = ev.n ?? {};
  const extras = (Object.keys(LEFT_OVER) as (keyof typeof LEFT_OVER)[])
    .filter(k => c[k])
    .map(k => `${n(c[k]!)} ${LEFT_OVER[k][c[k] === 1 ? 0 : 1]}`);
  const rest = `${extras.length ? `; ${extras.join(', ')}` : ''}${took(ev.ms)}`;
  // One person's history: the count is the messages, calls and so on in it, not people. A log
  // from 0.27.6 or earlier has only `selected`, which counted ids: "Saved 40 people's
  // histories" was one person's (OE-396).
  if (ev.kind === 'person') {
    const what = c.saved !== undefined && c.selected !== undefined ? "part of a person's history" : "a person's history";
    const kinds = PERSON_KINDS.filter(([key]) => c[key]).map(([key, one, many]) => `${n(c[key]!)} ${c[key] === 1 ? one : many}`);
    // Without the counts by kind (0.27.6 and earlier), only how many in all
    const held = kinds.length ? `${kinds.slice(0, -1).join(', ')}${kinds.length > 1 ? ' and ' : ''}${kinds[kinds.length - 1]}`
      : c.saved ? `${n(c.saved)} ${c.saved === 1 ? 'item' : 'items'}` : '';
    return `Saved ${what}${as}${held ? `, with ${held}` : ''}${rest}`;
  }
  const held = c.messages ? `, with ${n(c.messages)} ${c.messages === 1 ? 'message' : 'messages'}` : '';
  const saved = c.saved;
  const chosen = c.selected;
  let what: string;
  if (saved !== undefined && chosen !== undefined && chosen !== saved) what = `${n(saved)} of ${n(chosen)} ${noun(ev.kind, chosen)}`;
  else if (saved !== undefined) what = `${n(saved)} ${noun(ev.kind, saved)}`;
  else if (chosen !== undefined) what = `${n(chosen)} ${noun(ev.kind, chosen)}`;
  else what = ev.kind === 'timeline' ? 'the Timeline' : ev.kind === 'conversation' ? 'a conversation'
    : ev.kind === 'whatsapp_chat' ? 'a WhatsApp chat' : ev.kind ? `${KIND_NOUNS[ev.kind][1]}` : 'a file';
  return `Saved ${what}${listsWords(c)}${as}${held}${rest}`;
}

/** "Saved everything: 9 kinds of data (took 3 minutes)", "Saved everything: 8 of 9 kinds of data; 1 couldn't be saved". */
function everythingSentence(ev: ActivityEvent): string {
  const { saved = 0, selected = saved, failed } = ev.n ?? {};
  const which = `${saved === selected ? n(saved) : `${n(saved)} of ${n(selected)}`} ${noun('everything', selected)}`;
  if (ev.ok === false) return `Started to save everything, and it stopped after ${which}${took(ev.ms)}`;
  return `Saved everything: ${which}${failed ? `; ${n(failed)} couldn't be saved` : ''}${took(ev.ms)}`;
}

const APP_TROUBLE: Partial<Record<ErrorPlace, string>> = {
  main: 'OpenExtract ran into a problem',
  'window-gone': "OpenExtract's window stopped working",
  'not-responding': 'OpenExtract stopped responding for a while',
  picker: "The window for choosing a folder or file didn't open",
};

/** One entry as a sentence, e.g. "Saved 2 of 3 conversations as a PDF (took 4 seconds)". */
export function describeEvent(ev: ActivityEvent): string {
  switch (ev.e) {
    case 'app.started': return `Opened OpenExtract${ev.version ? ` ${ev.version}` : ''}`;
    case 'screen':
      if (ev.list) return `Looked at ${LIST_WORDS[ev.list]}`;
      return `Looked at ${ev.screen ? SCREEN_NAMES[ev.screen] : 'a screen'}`;
    case 'backups.listed': return `Looked for backups and ${found(ev.n?.backups)}`;
    case 'backup.opened': {
      const facts = [
        ev.ios !== undefined ? `iOS ${ev.ios}` : undefined,
        ev.encrypted === undefined ? undefined : ev.encrypted ? 'encrypted' : 'not encrypted',
        ev.gb !== undefined ? `${n(ev.gb)} GB` : undefined,
      ].filter(Boolean);
      const phone = ev.model?.startsWith('iPad') ? 'an iPad' : 'an iPhone';
      return `Opened a backup of ${phone}${facts.length ? ` (${facts.join(', ')})` : ''}${took(ev.ms)}`;
    }
    case 'backup.password': return ev.ok ? 'Unlocked the backup with its password' : "Typed a backup password that didn't work";
    case 'backup.checked':
      return ev.n?.missing
        ? `Checked the backup: ${n(ev.n.missing)} of its files weren't in its folder${took(ev.ms)}`
        : `Checked the backup: nothing missing${took(ev.ms)}`;
    case 'voicemail.checked': {
      const c = ev.n ?? {};
      if (!LISTS.some(list => c[list])) return `Counted voicemails: none in this backup${took(ev.ms)}`;
      const none = c.no_recording
        ? `; ${n(c.no_recording)} ${c.no_recording === 1 ? 'has' : 'have'} no recording in the backup` : '';
      return `Counted voicemails: ${listCounts(c)}${none}${took(ev.ms)}`;
    }
    case 'search': return `Searched${ev.screen ? ` ${SCREEN_NAMES[ev.screen]}` : ''} and ${found(ev.n?.results)}${took(ev.ms)}`;
    case 'saved': return savedSentence(ev);
    case 'iphones.searched':
      return ev.n?.iphones ? `Looked for an iPhone to back up and ${found(ev.n.iphones, ['iPhone', 'iPhones'])}${took(ev.ms)}`
        : `Looked for an iPhone to back up, but didn't find one${took(ev.ms)}`;
    case 'backup.made': return ev.ok === false ? `Backing up an iPhone didn't finish${took(ev.ms)}` : `Backed up an iPhone${took(ev.ms)}`;
    case 'recovery.ran': return `Looked for deleted messages and ${found(ev.n?.results)}${took(ev.ms)}`;
    case 'backup.trashed': return ev.ok === false ? 'Tried to move a backup to the Trash' : 'Moved a backup to the Trash';
    case 'error': {
      const area = ev.method ? engineArea(ev.method) : null;
      return area ? `Something went wrong in ${area}` : 'Something went wrong behind the scenes';
    }
    case 'app.error': return (ev.where && APP_TROUBLE[ev.where]) || 'OpenExtract hit a snag';
    default: return '';
  }
}

/** Entries where something went wrong, which the window marks. */
export function isTrouble(ev: ActivityEvent): boolean {
  return ev.e === 'error' || ev.e === 'app.error' || ev.ok === false;
}

/** An entry as the window shows it: when, the sentence, and whether something went wrong. */
export interface ActivityItem {
  t: number;
  text: string;
  trouble?: boolean;
}

/** Entries as sentences, oldest first. The same sentence twice in a row (a screen opened again) shows once. */
export function activityItems(events: ActivityEvent[]): ActivityItem[] {
  const items: ActivityItem[] = [];
  let last = '';
  for (const ev of events) {
    const text = describeEvent(ev);
    if (!text || text === last) continue;
    last = text;
    items.push(isTrouble(ev) ? { t: ev.t, text, trouble: true } : { t: ev.t, text });
  }
  return items;
}

function localDay(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/**
 * For a thank-you: what OpenExtract was used for, added up, with no times, e.g.
 * { days: 3, lines: ["Opened a backup twice (iOS 18)", "Saved conversations as a PDF 3 times", …] }.
 */
export function summarizeActivity(events: ActivityEvent[]): { days: number; lines: string[] } {
  if (!events.length) return { days: 0, lines: [] };
  const days = new Set(events.map(e => localDay(e.t))).size;
  const tally = new Map<string, number>();
  const bump = (key: string) => tally.set(key, (tally.get(key) ?? 0) + 1);
  const ios = new Set<number>();
  let saved = 0;
  for (const ev of events) {
    switch (ev.e) {
      case 'backup.opened':
        bump('Opened a backup');
        if (ev.ios !== undefined) ios.add(ev.ios);
        break;
      case 'screen':
        if (ev.screen && !['backups', 'home'].includes(ev.screen)) bump(`Looked at ${SCREEN_NAMES[ev.screen]}`);
        break;
      case 'search': bump('Searched'); break;
      case 'saved': {
        if (ev.ok === false) break;
        // Each kind it saved is counted on its own
        if (ev.kind === 'everything') { bump('Saved everything'); break; }
        const as = ev.format && FORMAT_WORDS[ev.format] ? ` ${FORMAT_WORDS[ev.format]}` : '';
        bump(`Saved ${ev.kind === 'timeline' ? 'the Timeline' : ev.kind ? KIND_NOUNS[ev.kind][1] : 'files'}${as}`);
        saved += ev.n?.saved ?? 0;
        break;
      }
      case 'backup.made': if (ev.ok !== false) bump('Backed up an iPhone'); break;
      case 'recovery.ran': bump('Looked for deleted messages'); break;
      default: break;
    }
  }
  const lines: string[] = [];
  for (const [what, count] of tally) {
    const extra = what === 'Opened a backup' && ios.size ? ` (iOS ${Array.from(ios).sort((a, b) => a - b).join(' and ')})` : '';
    lines.push(`${what}${count > 1 ? ` ${times(count)}` : ''}${extra}`);
  }
  if (saved) lines.push(`Saved ${n(saved)} ${saved === 1 ? 'thing' : 'things'} in all`);
  return { days, lines };
}

// ── Keeping it ────────────────────────────────────────────────────────────

export const KEEP_DAYS = 30;
export const MAX_ENTRIES = 3000;

/**
 * The log on disk: one JSON entry per line in `filePath`, at most KEEP_DAYS old and
 * MAX_ENTRIES long. Turning it off clears it and stops new entries.
 */
export class ActivityLog {
  private events: ActivityEvent[] | null = null;
  private appended = 0;

  constructor(private filePath: string, private isEnabled: () => boolean) {}

  get enabled(): boolean {
    return this.isEnabled();
  }

  private load(): ActivityEvent[] {
    if (this.events) return this.events;
    let text = '';
    try {
      text = fs.readFileSync(this.filePath, 'utf-8');
    } catch {
      // No log yet.
    }
    const parsed: ActivityEvent[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const ev = safeEvent(JSON.parse(line));
        if (ev) parsed.push(ev);
      } catch {
        // A line cut short when the app was stopped.
      }
    }
    this.events = this.trimmed(parsed);
    if (this.events.length !== parsed.length) this.rewrite();
    return this.events;
  }

  private trimmed(events: ActivityEvent[]): ActivityEvent[] {
    const since = Date.now() - KEEP_DAYS * 24 * 3600_000;
    return events.filter(e => e.t >= since).slice(-MAX_ENTRIES);
  }

  private rewrite(): void {
    try {
      const events = this.events ?? [];
      fs.writeFileSync(this.filePath, events.map(e => JSON.stringify(e)).join('\n') + (events.length ? '\n' : ''));
    } catch {
      // Can't write: the log just isn't kept.
    }
  }

  /** Adds an entry, if the log is on and it's one the log may hold. */
  record(raw: ActivityEvent | null): void {
    if (!raw || !this.enabled) return;
    const ev = safeEvent(raw);
    if (!ev) return;
    const events = this.load();
    events.push(ev);
    try {
      fs.appendFileSync(this.filePath, JSON.stringify(ev) + '\n');
    } catch {
      // Can't write: kept for this run only.
    }
    // Trim now and then rather than on every entry.
    if (++this.appended >= 200 || events.length > MAX_ENTRIES + 200) {
      this.appended = 0;
      this.events = this.trimmed(events);
      this.rewrite();
    }
  }

  /** Every entry kept, oldest first; or the ones since `since` (ms). */
  list(since = 0): ActivityEvent[] {
    return this.load().filter(e => e.t >= since);
  }

  /** The last `max` entries. */
  recent(max: number): ActivityEvent[] {
    return this.load().slice(-max);
  }

  clear(): void {
    this.events = [];
    try {
      fs.rmSync(this.filePath, { force: true });
    } catch {
      // Already gone, or can't be removed: it's empty in the app either way.
    }
  }
}
