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
  'notes', 'voicemail', 'podcasts', 'voice_memos', 'calendar', 'browser_history', 'record_recovery', 'export',
] as const;
export type Screen = typeof SCREENS[number];

const SCREEN_NAMES: Record<Screen, string> = {
  backups: 'the list of backups', create_backup: 'Back up my iPhone',
  home: 'the backup', dashboard: 'Backup details', people: 'People', timeline: 'Timeline', year: 'Year',
  messages: 'Messages', whatsapp: 'WhatsApp', photos: 'Photos', contacts: 'Address book', calls: 'Calls',
  notes: 'Notes', voicemail: 'Voicemail', podcasts: 'Podcasts', voice_memos: 'Voice Memos', calendar: 'Calendar',
  browser_history: 'Web history', record_recovery: 'Recover deleted', export: 'Save to computer',
};

/** Kinds of data a save can be of. */
export const KINDS = [
  'conversation', 'conversations', 'photos', 'voicemails', 'calls', 'notes', 'contacts', 'bundle', 'person',
  'browser_history', 'whatsapp_chat', 'whatsapp_chats', 'podcasts', 'voice_memos', 'calendar',
  'recovered_messages', 'timeline', 'file',
] as const;
export type Kind = typeof KINDS[number];

const KIND_NAMES: Record<Kind, string> = {
  conversation: 'a conversation', conversations: 'conversations', photos: 'photos', voicemails: 'voicemails',
  calls: 'calls', notes: 'notes', contacts: 'contacts', bundle: 'a data bundle', person: 'one person',
  browser_history: 'web history', whatsapp_chat: 'a WhatsApp chat', whatsapp_chats: 'WhatsApp chats',
  podcasts: 'podcasts', voice_memos: 'voice memos', calendar: 'calendar events',
  recovered_messages: 'recovered messages', timeline: 'the Timeline', file: 'a file',
};

export const FORMATS = ['pdf', 'csv', 'txt', 'html', 'json', 'vcf', 'ics', 'xlsx', 'md', 'zip', 'files'] as const;
export type Format = typeof FORMATS[number];

/** Counts an entry can carry, and how they read. */
export const COUNTS = {
  selected: 'chosen',
  saved: 'saved',
  already_there: 'already in the folder',
  not_in_backup: 'not in the backup',
  missing_from_folder: 'missing from the backup folder',
  failed: 'failed',
  results: 'found',
  backups: 'backups',
  iphones: 'iPhones',
  missing: 'files missing from the backup folder',
  parts: 'parts',
} as const;
export type CountKey = keyof typeof COUNTS;

export const EVENTS = [
  'app.started',      // the app opened
  'screen',           // a screen was opened (screen)
  'backups.listed',   // the list of backups was read (n.backups)
  'backup.opened',    // a backup was opened (model, ios, encrypted, gb)
  'backup.password',  // a backup password was tried (ok)
  'backup.checked',   // the backup's files were checked (n.missing)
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

export const ERROR_PLACES = ['main', 'promise', 'window', 'window-gone', 'child-gone', 'not-responding'] as const;
export type ErrorPlace = typeof ERROR_PLACES[number];

export interface ActivityEvent {
  /** When, in ms since 1970. */
  t: number;
  e: EventName;
  screen?: Screen;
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
  'pdf:page': 'timeline', write_file: 'file',
};

// The params that list what was chosen to save: only how many there are is kept.
const SELECTION_PARAMS = [
  'chat_ids', 'note_ids', 'call_ids', 'voicemail_ids', 'photo_ids', 'ids', 'memo_ids', 'episode_ids',
  'event_ids', 'message_ids', 'whatsapp_chat_ids', 'whatsapp_message_ids', 'contact_ids', 'visit_ids', 'files',
];

// Counts in a save's result, by the names the engine uses, and the count each becomes.
const RESULT_COUNTS: Record<string, CountKey> = {
  exported: 'saved', count: 'saved', copied: 'saved',
  already_there: 'already_there',
  not_in_backup: 'not_in_backup',
  missing_from_folder: 'missing_from_folder',
  errors: 'failed', failed: 'failed',
  parts: 'parts',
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
  return n;
}

function saveFormat(method: string, params: any): Format | undefined {
  if (method.startsWith('pdf:')) return 'pdf';
  if (method === 'export_photos' || method === 'export_voicemails' || method === 'export_voice_memos'
      || method === 'export_podcasts') return 'files';
  const f = typeof params?.format === 'string' ? params.format.toLowerCase() : undefined;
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
    for (const key of SELECTION_PARAMS) {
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

// ── Reading it ────────────────────────────────────────────────────────────

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

function seconds(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

function countsText(n: ActivityEvent['n'], skip: CountKey[] = []): string {
  if (!n) return '';
  return (Object.keys(COUNTS) as CountKey[])
    .filter(k => n[k] !== undefined && !skip.includes(k) && (n[k] !== 0 || k === 'saved'))
    .map(k => `${n[k]!.toLocaleString('en-US')} ${COUNTS[k]}`)
    .join(', ');
}

/** One entry in plain words, e.g. "Saved conversations as PDF: 3 chosen, 3 saved (4.2 s)". */
export function describeEvent(ev: ActivityEvent): string {
  const took = ev.ms !== undefined && ev.ms >= 1000 ? ` (${seconds(ev.ms)})` : '';
  switch (ev.e) {
    case 'app.started': return `Opened OpenExtract${ev.version ? ` ${ev.version}` : ''}`;
    case 'screen': return `Went to ${ev.screen ? SCREEN_NAMES[ev.screen] : 'a screen'}`;
    case 'backups.listed': return `Looked for backups: ${plural(ev.n?.backups ?? 0, 'backup')} found`;
    case 'backup.opened': {
      const facts = [
        ev.model, ev.ios !== undefined ? `iOS ${ev.ios}` : undefined,
        ev.encrypted === undefined ? undefined : ev.encrypted ? 'encrypted' : 'not encrypted',
        ev.gb !== undefined ? `${ev.gb} GB` : undefined,
      ].filter(Boolean);
      return `Opened a backup${facts.length ? ` (${facts.join(', ')})` : ''}${took}`;
    }
    case 'backup.password': return ev.ok ? 'Entered the backup password' : 'Entered a backup password that was wrong';
    case 'backup.checked':
      return ev.n?.missing
        ? `Checked the backup's files: ${plural(ev.n.missing, 'file')} missing from its folder${took}`
        : `Checked the backup's files: none missing${took}`;
    case 'search': return `Searched${ev.screen ? ` ${SCREEN_NAMES[ev.screen]}` : ''}: ${plural(ev.n?.results ?? 0, 'result')}${took}`;
    case 'saved': {
      const what = ev.kind ? KIND_NAMES[ev.kind] : 'something';
      const as = ev.format && ev.format !== 'files' ? ` as ${ev.format.toUpperCase()}` : '';
      if (ev.ok === false) return `Tried to save ${what}${as}, and it failed${took}`;
      const counts = countsText(ev.n);
      return `Saved ${what}${as}${counts ? `: ${counts}` : ''}${took}`;
    }
    case 'iphones.searched': return `Looked for iPhones to back up: ${plural(ev.n?.iphones ?? 0, 'iPhone')} found${took}`;
    case 'backup.made': return ev.ok === false ? `A backup of an iPhone failed${took}` : `Backed up an iPhone${took}`;
    case 'recovery.ran': return `Looked for deleted messages: ${plural(ev.n?.results ?? 0, 'found', 'found')}${took}`;
    case 'backup.trashed': return ev.ok === false ? 'Tried to move a backup to the Trash' : 'Moved a backup to the Trash';
    case 'error': return `Something failed${ev.method ? ` (${ev.method})` : ''}${took}`;
    case 'app.error': return `OpenExtract hit an error${ev.where ? ` (${ev.where})` : ''}`;
    default: return '';
  }
}

function localDay(t: number): string {
  return new Date(t).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

function localTime(t: number): string {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Entries as lines, newest last, with a line for each new day. Screens visited twice in a row are shown once. */
export function formatActivity(events: ActivityEvent[]): string {
  const lines: string[] = [];
  let day = '';
  let last = '';
  for (const ev of events) {
    const text = describeEvent(ev);
    if (!text || text === last) continue;
    last = text;
    const d = localDay(ev.t);
    if (d !== day) {
      day = d;
      lines.push(`${d}:`);
    }
    lines.push(`- ${localTime(ev.t)} ${text}`);
  }
  return lines.join('\n');
}

/**
 * For a thank-you: what OpenExtract was used for, added up, with no times. E.g.
 * "Over 3 days: opened 2 backups (iOS 18), saved conversations as PDF 3 times…".
 */
export function summarizeActivity(events: ActivityEvent[]): string {
  if (!events.length) return '';
  const days = new Set(events.map(e => localDay(e.t))).size;
  const tally = new Map<string, number>();
  const bump = (key: string, by = 1) => tally.set(key, (tally.get(key) ?? 0) + by);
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
      case 'saved':
        if (ev.ok === false) break;
        bump(`Saved ${ev.kind ? KIND_NAMES[ev.kind] : 'something'}${ev.format && ev.format !== 'files' ? ` as ${ev.format.toUpperCase()}` : ''}`);
        saved += ev.n?.saved ?? 0;
        break;
      case 'backup.made': if (ev.ok !== false) bump('Backed up an iPhone'); break;
      case 'recovery.ran': bump('Looked for deleted messages'); break;
      default: break;
    }
  }
  const lines = [`Over ${plural(days, 'day')}:`];
  for (const [what, times] of tally) {
    const extra = what === 'Opened a backup' && ios.size ? ` (iOS ${Array.from(ios).sort((a, b) => a - b).join(', ')})` : '';
    lines.push(`- ${what}${extra}${times > 1 ? ` ×${times}` : ''}`);
  }
  if (saved) lines.push(`- ${plural(saved, 'item')} saved in all`);
  return lines.join('\n');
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
