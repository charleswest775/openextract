/**
 * Shared pieces of "Save to this computer": writing text files the renderer builds,
 * and the file formats more than one screen produces.
 *
 * Every PDF is printed by Chromium (electron/pdfExport.ts): an engine save asks for its
 * print-ready page through exportMessagesPdf, a page built here goes through exportHtmlPdf.
 */
import { exportHtmlPdf, exportMessagesPdf, exportFolder, sidecarCall, type PdfExportMethod, type PdfSplit } from './ipc';
import { savePlaceAsked, savePlaceChosen } from './saving';
import { chatName, type MediaSource } from './whatsapp';
import { mediaSaveSummary, picturesSaved, type ChatMediaSaveResult, type ChatPicturesResult } from './chatMedia';
import { thatMatch, type ChatFilter, type DateFilter } from './chatDates';
import { voiceMemoSaveDetail } from './voiceMemos';
import { filesSaveDetail } from './files';
import { notesSaveDetail } from './notes';
import type { FilesExportResult } from '../types/files';
import { calendarSaveDetail } from './calendar';
import { CSV_BOM, formatTimeline, FORMAT_FILTERS, type ExportFormat } from './timelineExport';
import type { TimelineEntry, TimelineEntryType } from '../types/timeline';
import type { PodcastExportResult, PodcastSaveFormat } from '../types/podcasts';
import type { VoiceMemoExportResult, VoiceMemoSaveFormat } from '../types/voiceMemos';
import type { CalendarExportResult, CalendarSaveFormat } from '../types/calendar';

/** What a finished save reports in its notice. */
export interface SaveResult {
  title: string;
  detail?: string;
  /** The file or folder written, for "Show in folder". */
  path?: string;
  /** Something the person should read, such as why a PDF became several; keeps the notice up until dismissed. */
  note?: string;
  /** The note is only good to know: it may go with the card that follows the save, when the person goes on. */
  tip?: boolean;
  /** Save everything: how each kind of data went. */
  checklist?: SavedKind[];
  /**
   * Save everything, when it isn't all there: 'trouble' when something went wrong (the notice looks
   * like an error's), 'stopped' when the person stopped it. No card follows either.
   */
  unfinished?: 'trouble' | 'stopped';
}

/** One kind of data in Save everything's checklist. */
export interface SavedKind {
  label: string;
  /** "12,192 in 97 conversations", or why it wasn't saved. */
  text: string;
  /** Everything of it, all but some, or none. */
  state: 'saved' | 'partly' | 'not_saved';
  /** What of it couldn't be saved, or wasn't in the backup. */
  notes: string[];
}

/** Save everything gives each save its folder, so it isn't asked for, and hears what the engine said of it. */
export interface SaveInto {
  folder: string;
  /** What to call a folder the save makes for itself in there, where the engine lets it be chosen. */
  name?: string;
  heard: (result: any) => void;
}

const folderToSaveIn = (into?: SaveInto): Promise<string | null> => (into ? Promise.resolve(into.folder) : exportFolder());

/**
 * Engine export methods report some failures in their result instead of throwing:
 * { success: false, error }, { status: 'error', message }, a bare { error }, or
 * { error, empty_reason } when there was nothing to save (WhatsApp not in the backup).
 */
export function checkEngineResult<T>(result: T): T {
  const r = result as any;
  const failed = r && (r.success === false || r.status === 'error'
    || (r.error && (Object.keys(r).length === 1 || r.empty_reason)));
  if (failed) throw new Error(r.error || r.message || 'The export did not finish.');
  return result;
}

/** Ask where to save, then write `content` there. Resolves to the path, or null if cancelled. */
export async function saveTextFile(options: {
  title: string;
  defaultName: string;
  filter: { name: string; extensions: string[] };
  content: string | (() => Promise<string> | string);
}): Promise<string | null> {
  savePlaceAsked();
  const filePath = await window.openextract.saveFile({
    title: options.title,
    defaultPath: options.defaultName,
    filters: [options.filter],
  });
  if (!filePath) return null;
  savePlaceChosen();
  const content = typeof options.content === 'function' ? await options.content() : options.content;
  await window.openextract.writeFile(filePath, content);
  return filePath;
}

export function csvEscape(value: string): string {
  const escaped = (value ?? '').replace(/"/g, '""').replace(/\n/g, ' ').replace(/\r/g, '');
  return `"${escaped}"`;
}

/** "1 contact", "45 contacts" */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

type KindWords = Record<TimelineEntryType, [one: string, many: string]>;

/** What each kind of event is called, one and many. "Events" told nobody whether their calls were in it. */
const KIND_WORDS: KindWords = {
  message: ['message', 'messages'], whatsapp: ['WhatsApp message', 'WhatsApp messages'], call: ['call', 'calls'],
  voicemail: ['voicemail', 'voicemails'], photo: ['photo or video', 'photos and videos'], note: ['note', 'notes'],
  browser: ['page visit', 'page visits'],
};

/** The same between you and one person: the photos sent in your chats, and the notes you share. */
export const PERSON_WORDS: KindWords = { ...KIND_WORDS, photo: ['photo', 'photos'], note: ['shared note', 'shared notes'] };

type KindCounts = Partial<Record<TimelineEntryType, number>>;

/** The kinds there are any of, in the order they're listed. */
export function kindsIn(counts: KindCounts): TimelineEntryType[] {
  return (Object.keys(KIND_WORDS) as TimelineEntryType[]).filter(kind => (counts[kind] ?? 0) > 0);
}

/** "3,876 messages, 14 calls and 1 note"; "" when there's none of anything. */
export function whatsIn(counts: KindCounts, words: KindWords = KIND_WORDS): string {
  return joinList(kindsIn(counts).map(kind => plural(counts[kind]!, ...words[kind])));
}

/** How many of each kind are in a list. */
export function countKinds(entries: TimelineEntry[]): KindCounts {
  const counts: KindCounts = {};
  for (const e of entries) counts[e.type] = (counts[e.type] ?? 0) + 1;
  return counts;
}

// ── Contacts ───────────────────────────────────────────────────────────────────

/** A postal address on a card, as list_contacts gives it: every part, "" where the card has none. */
export interface ContactAddress {
  /** "Home", "Work", or the card's own label ("" when it has none). */
  label: string;
  /** One or more lines. */
  street: string;
  sub_locality: string;
  city: string;
  sub_administrative_area: string;
  state: string;
  postal_code: string;
  country: string;
  country_code: string;
}

export interface ContactRecord {
  first_name: string;
  last_name: string;
  display_name: string;
  organization: string;
  phones: string[];
  emails: string[];
  note: string;
  /** "1984-07-09", or "--07-09" when the card has no year; null when it has no birthday. */
  birthday?: string | null;
  addresses?: ContactAddress[];
}

/** Birthdays the engine gives: "YYYY-MM-DD", or "--MM-DD" without a year (vCard writes both as they are). */
const BIRTHDAY = /^(?:\d{4}|-)-\d\d-\d\d$/;

function contactBirthday(c: ContactRecord): string {
  return c.birthday && BIRTHDAY.test(c.birthday) ? c.birthday : '';
}

function addressLines(a: Partial<ContactAddress>): string[] {
  return (a.street || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

/** An address on one line: "12 Sample Lane, Apt 3, Springfield, IL 62701, United States". */
export function formatAddress(a: Partial<ContactAddress>): string {
  const region = [a.state, a.postal_code].map(s => (s || '').trim()).filter(Boolean).join(' ');
  return [...addressLines(a), a.sub_locality, a.city, a.sub_administrative_area, region, a.country]
    .map(s => (s || '').trim()).filter(Boolean).join(', ');
}

/** The card's addresses that have something in them. */
function contactAddresses(c: ContactRecord): ContactAddress[] {
  return (c.addresses || []).filter(a => a && formatAddress(a));
}

/** The address book as a spreadsheet, with a byte-order mark so Excel reads it as UTF-8 (as every CSV the app saves). */
export function contactsToCsv(contacts: ContactRecord[]): string {
  const rows = ['"First Name","Last Name","Display Name","Organization","Phone Numbers","Email Addresses","Addresses","Birthday","Notes"'];
  for (const c of contacts) {
    const addresses = contactAddresses(c).map(a => (a.label ? `${a.label}: ` : '') + formatAddress(a));
    rows.push([
      c.first_name, c.last_name, c.display_name, c.organization,
      (c.phones || []).join('; '), (c.emails || []).join('; '), addresses.join('; '), contactBirthday(c), c.note,
    ].map(v => csvEscape(v || '')).join(','));
  }
  return CSV_BOM + rows.join('\n');
}

// vCard 3.0 text values escape backslash, comma, semicolon and newline.
function vcardText(value: string): string {
  return (value || '').replace(/\\/g, '\\\\').replace(/,/g, '\\,').replace(/;/g, '\\;').replace(/\r?\n/g, '\\n');
}

/** ADR's TYPE for Contacts' own Home and Work labels; any other label is written without one. */
function addressType(label: string): string {
  const name = (label || '').toLowerCase();
  return name === 'home' ? ';TYPE=HOME' : name === 'work' ? ';TYPE=WORK' : '';
}

/**
 * vCard 3.0's ADR: PO box; extended address; street; city; region; postal code; country.
 * A sub-locality (a district) is the street's last line, and a sub-administrative area
 * (a county) goes with the state.
 */
function vcardAddress(a: ContactAddress): string {
  const street = [...addressLines(a), (a.sub_locality || '').trim()].filter(Boolean).join('\n');
  const region = [a.sub_administrative_area, a.state].map(s => (s || '').trim()).filter(Boolean).join(', ');
  const parts = ['', '', street, (a.city || '').trim(), region, (a.postal_code || '').trim(), (a.country || '').trim()];
  return `ADR${addressType(a.label)}:${parts.map(vcardText).join(';')}`;
}

/** One .vcf holding every contact; Contacts, Outlook and Google Contacts all import it. */
export function contactsToVcard(contacts: ContactRecord[]): string {
  return contacts.map(c => {
    const lines = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `N:${vcardText(c.last_name)};${vcardText(c.first_name)};;;`,
      `FN:${vcardText(c.display_name || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.organization)}`,
    ];
    if (c.organization) lines.push(`ORG:${vcardText(c.organization)}`);
    const birthday = contactBirthday(c);
    if (birthday) lines.push(`BDAY:${birthday}`);
    for (const p of c.phones || []) lines.push(`TEL;TYPE=VOICE:${vcardText(p)}`);
    for (const e of c.emails || []) lines.push(`EMAIL;TYPE=INTERNET:${vcardText(e)}`);
    for (const a of contactAddresses(c)) lines.push(vcardAddress(a));
    if (c.note) lines.push(`NOTE:${vcardText(c.note)}`);
    lines.push('END:VCARD');
    return lines.join('\r\n');
  }).join('\r\n') + '\r\n';
}

/**
 * What a contact cards save says, since it's one file with every card in it: some programs that open
 * it show only the first card, and it looks as if the rest weren't saved (OE-348, OE-394). So it says
 * where to import it. It used to name those programs, and people with every card feared some were missing.
 */
function oneFileOfCards(count: number): string {
  return `All ${count.toLocaleString()} are in this one file. `
    + 'Import it at contacts.google.com or icloud.com/contacts, or open it on a Mac.';
}

/** Save contacts to one file the person names: contact cards or a spreadsheet. */
export async function saveContacts(contacts: ContactRecord[], format: 'vcf' | 'csv'): Promise<SaveResult | null> {
  const vcf = format === 'vcf';
  const path = await saveTextFile({
    title: 'Save contacts',
    defaultName: vcf ? 'Contacts.vcf' : 'Contacts.csv',
    filter: vcf ? { name: 'vCard', extensions: ['vcf'] } : { name: 'CSV', extensions: ['csv'] },
    content: vcf ? contactsToVcard(contacts) : contactsToCsv(contacts),
  });
  if (!path) return null;
  return { title: `Saved ${plural(contacts.length, 'contact')}`, path, ...(vcf && contacts.length > 1 ? { note: oneFileOfCards(contacts.length), tip: true } : {}) };
}

// ── Records: notes, calls, web history, recovered messages ─────────────────────

/** The core formats, in the order every Save dialog lists them (RECORD_FORMATS in SaveDialog.tsx). */
export type RecordFormat = 'pdf' | 'html' | 'csv' | 'txt';
/** Notes have no spreadsheet. */
export type NotesFormat = 'pdf' | 'html' | 'txt';

/**
 * Run an engine save in `format`: a PDF through Chromium (the engine writes the
 * print-ready page), anything else straight from the engine. Failures the engine
 * reports in its result are thrown.
 */
async function exportRecords(method: PdfExportMethod, params: Record<string, unknown>, format: RecordFormat): Promise<any> {
  return format === 'pdf'
    ? exportMessagesPdf(method, params)
    : checkEngineResult(await sidecarCall(method, { ...params, format }));
}

/** The one file a save wrote, however the engine or the PDF exporter named it. */
function savedFile(result: any): string | undefined {
  return result?.file ?? result?.files?.[0] ?? result?.exported?.[0];
}

/** Save one note into a folder the person picks. */
export async function saveNote(udid: string, note: { note_id: number | string; title: string }, format: NotesFormat): Promise<SaveResult | null> {
  const outputDir = await exportFolder();
  if (!outputDir) return null;
  const result = await exportRecords('export_notes', { udid, note_ids: [note.note_id], output_dir: outputDir }, format);
  return { title: `Saved "${note.title || 'Untitled'}"`, path: savedFile(result) ?? outputDir };
}

/**
 * Save several notes into a folder the person picks: those in `noteIds` (what the Notes
 * screen shows), or every note when it's left out; all in one file (Notes.pdf, .html or
 * .txt) or one file each. In-app report OE-279: the screen could only save one note.
 */
export async function saveNotes(
  udid: string,
  format: NotesFormat,
  opts: { noteIds?: (number | string)[]; mode?: 'merged' | 'separate'; into?: SaveInto } = {},
): Promise<SaveResult | null> {
  const outputDir = await folderToSaveIn(opts.into);
  if (!outputDir) return null;
  const mode = opts.mode ?? 'merged';
  const params: Record<string, unknown> = { udid, output_dir: outputDir, mode };
  if (opts.noteIds) params.note_ids = opts.noteIds;
  const result = await exportRecords('export_notes', params, format);
  opts.into?.heard(result);
  const files: string[] = result?.files ?? result?.exported ?? [];
  return {
    title: `Saved ${plural(result?.count ?? 0, 'note')}`,
    detail: notesSaveDetail(mode === 'merged' ? 'In one file' : `In ${plural(files.length, 'file')}`, result ?? {}),
    path: mode === 'merged' || files.length === 1 ? savedFile(result) ?? outputDir : outputDir,
  };
}

/** Save calls into a folder the person picks: every call, or with `callIds` just those (what the screen shows). */
export async function saveCalls(udid: string, format: RecordFormat, callIds?: string[], into?: SaveInto): Promise<SaveResult | null> {
  const outputDir = await folderToSaveIn(into);
  if (!outputDir) return null;
  const params: Record<string, unknown> = { udid, output_dir: outputDir };
  if (callIds) params.call_ids = callIds;
  const result = await exportRecords('export_calls', params, format);
  into?.heard(result);
  return { title: `Saved ${plural(result?.count ?? 0, 'call')}`, path: savedFile(result) ?? outputDir };
}

/** Save every page visit, from every browser, into a folder the person picks; with `visitIds`, just those (what the screen shows). */
export async function saveBrowserHistory(udid: string, format: RecordFormat, visitIds?: string[], into?: SaveInto): Promise<SaveResult | null> {
  const outputDir = await folderToSaveIn(into);
  if (!outputDir) return null;
  const params: Record<string, unknown> = { udid, output_dir: outputDir };
  if (visitIds) params.visit_ids = visitIds;
  const result = await exportRecords('export_browser_history', params, format);
  into?.heard(result);
  return { title: `Saved ${plural(result?.count ?? 0, 'page visit')}`, path: savedFile(result) ?? outputDir };
}

/** Save every recovered message, in one file, into a folder the person picks; with `recoveryIds`, only those conversations' (what the screen shows). */
export async function saveRecoveredMessages(udid: string, format: RecordFormat, recoveryIds?: string[]): Promise<SaveResult | null> {
  const outputDir = await exportFolder();
  if (!outputDir) return null;
  const params: Record<string, unknown> = { udid, output_dir: outputDir };
  if (recoveryIds) params.recovery_ids = recoveryIds;
  const result = await exportRecords('export_recovered_messages', params, format);
  return { title: `Saved ${plural(result?.message_count ?? 0, 'recovered message')}`, path: savedFile(result) ?? outputDir };
}

// ── Pages built here: the Timeline ─────────────────────────────────────────────

/**
 * The most Timeline events one PDF holds. Chromium prints the whole page at once:
 * 50,000 events printed reliably, 100,000 took ~4 GB, 200,000 crashed after minutes
 * (electron/pdfExport.ts has the backstop). The web page and the spreadsheet have no limit.
 */
export const MAX_PDF_EVENTS = 25_000;

/**
 * Write Timeline entries into `folder` as `<baseName>.<ext>`, the PDF printed by
 * Chromium. Never replaces a file ("<baseName> (2).<ext>"): the main process picks
 * the name, and this resolves to the file written. `title` heads the page and the text.
 * More events than a PDF holds are refused before the page is built.
 */
export async function writeTimeline(
  entries: TimelineEntry[],
  format: ExportFormat,
  folder: string,
  baseName: string,
  title?: string,
): Promise<string> {
  if (format === 'pdf') {
    if (entries.length > MAX_PDF_EVENTS) {
      throw new Error(`This is too much for one PDF: ${plural(entries.length, 'event')}, and one PDF holds up to ${MAX_PDF_EVENTS.toLocaleString()}. `
        + 'Narrow it down to a date range, a search or fewer kinds, or save it as a web page or spreadsheet, which have no limit.');
    }
    return (await exportHtmlPdf(formatTimeline(entries, 'pdf', { title }), folder, baseName)).file;
  }
  return window.openextract.writeNewFile(
    folder, baseName, FORMAT_FILTERS[format].extensions[0], formatTimeline(entries, format, { title }),
  );
}

// ── One person: everything with them, photos and files included ───────────────

/**
 * What export_person needs to save one person's history: their Messages
 * conversations and WhatsApp chats whole (a person's messages are whole chats,
 * as People matches them), and their calls and voicemails one by one. Messages
 * and WhatsApp chat ids are separate lists because the two databases' ids
 * collide. Call and voicemail ids stay text: they aren't always numbers
 * ("ft_3", "A-…7").
 */
export interface PersonExportSpec {
  display_name: string;
  chat_ids: number[];
  conversation_names: Record<number, string>;
  whatsapp_chat_ids: number[];
  whatsapp_names: Record<number, string>;
  call_ids: string[];
  voicemail_ids: string[];
  /** Shared notes, as list_notes gives their ids. */
  note_ids: string[];
  /** Only these sms.db messages from the chats, when given; else the whole chats. */
  message_ids?: number[];
  /** Only these ChatStorage messages from the WhatsApp chats, when given; else the whole chats. */
  whatsapp_message_ids?: number[];
}

/**
 * The save request for a person's stream, from the entries People shows for
 * them. A chat is saved whole (People may have read only its newest messages)
 * unless `onlyThese`: then only the messages shown, for when dates, a search
 * or Photos picked out some of them.
 */
export function personExportSpec(displayName: string, entries: TimelineEntry[], { onlyThese = false } = {}): PersonExportSpec {
  const spec: PersonExportSpec = {
    display_name: displayName, chat_ids: [], conversation_names: {},
    whatsapp_chat_ids: [], whatsapp_names: {}, call_ids: [], voicemail_ids: [], note_ids: [],
  };
  const calls = new Set<string>();
  const voicemails = new Set<string>();
  const notes = new Set<string>();
  const messages: number[] = [];
  const whatsapp: number[] = [];
  for (const e of entries) {
    const id = e.id.slice(e.id.indexOf(':') + 1);
    if (e.type === 'message' && e.message?.chatId != null) {
      const chat = e.message.chatId;
      if (!(chat in spec.conversation_names)) {
        spec.chat_ids.push(chat);
        spec.conversation_names[chat] = e.message.conversationName;
      }
      if (/^\d+$/.test(id)) messages.push(Number(id));
    } else if (e.type === 'whatsapp' && e.whatsapp) {
      const chat = e.whatsapp.chatId;
      if (!(chat in spec.whatsapp_names)) {
        spec.whatsapp_chat_ids.push(chat);
        spec.whatsapp_names[chat] = e.whatsapp.conversationName;
      }
      if (/^\d+$/.test(id)) whatsapp.push(Number(id));
    } else if (e.type === 'call' && id) {
      calls.add(id);
    } else if (e.type === 'voicemail' && id) {
      voicemails.add(id);
    } else if (e.type === 'note' && id) {
      notes.add(id);
    }
  }
  spec.call_ids = [...calls];
  spec.voicemail_ids = [...voicemails];
  spec.note_ids = [...notes];
  if (onlyThese) {
    spec.message_ids = messages;
    spec.whatsapp_message_ids = whatsapp;
  }
  return spec;
}

/** What a save of one person's history held, by the engine's counts: "3,876 messages, 14 calls and 1 shared note". */
function personSaved(result: any): string {
  return whatsIn(result?.counts ?? {}, PERSON_WORDS) || plural(result?.message_count ?? 0, 'item');
}

/**
 * For the notice: "3,876 messages and 2 voicemails, with 2 recordings and 5 photos and files", plus what couldn't be
 * saved. `titled`: the title already says how many of what.
 */
function personSaveDetail(result: any, titled: boolean): string | undefined {
  const media = result?.media;
  // `copied` has the voicemail recordings in it: someone who saved 11 voicemails was told of "11 photos and files"
  const recordings = media?.recordings ?? 0, others = (media?.copied ?? 0) - recordings;
  const copied = joinList([
    ...(recordings > 0 ? [plural(recordings, 'recording')] : []),
    ...(others > 0 ? [plural(others, 'photo or file', 'photos and files')] : []),
  ]);
  const files = copied && `with ${copied}`;
  const held = titled ? files.replace(/^w/, 'W') : [personSaved(result), files].filter(Boolean).join(', ');
  const notes: string[] = [];
  if (media?.not_in_backup) notes.push(`${plural(media.not_in_backup, 'file')} ${media.not_in_backup === 1 ? "wasn't" : "weren't"} in the backup`);
  if (media?.failed) notes.push(`${plural(media.failed, 'file')} couldn't be copied`);
  if (result?.not_converted) {
    const one = result.not_converted === 1;
    notes.push(`${plural(result.not_converted, 'voicemail recording')} couldn't be made into an MP3, so ${one ? "it's" : "they're"} saved only as the iPhone's own ${one ? 'file' : 'files'}`);
  }
  for (const why of Object.values(result?.errors ?? {})) if (typeof why === 'string') notes.push(why);
  return [held, ...notes].filter(Boolean).join('. ') || undefined;
}

/**
 * Save everything with one person into a folder the person picks: one file
 * (PDF, web page, spreadsheet or text) and a folder of every photo, video,
 * voice message, document and voicemail recording beside it. `title` is the notice's,
 * or makes it from what was saved ("12 messages").
 */
export async function savePerson(
  udid: string, spec: PersonExportSpec, format: RecordFormat, title: string | ((saved: string) => string),
): Promise<SaveResult | null> {
  const outputDir = await exportFolder();
  if (!outputDir) return null;
  const params = { udid, output_dir: outputDir, ...spec };
  const result: any = format === 'pdf'
    ? await exportMessagesPdf('export_person', params)
    : await sidecarCall('export_person', { ...params, format });
  // Nothing could be saved: { error, errors }
  if (result?.error) throw new Error(result.error);
  const titled = typeof title === 'function';
  return {
    title: titled ? title(personSaved(result)) : title,
    detail: personSaveDetail(result, titled),
    path: savedFile(result) ?? outputDir,
  };
}

// ── Conversations ──────────────────────────────────────────────────────────────

/** How chats are saved: the messages, in a core format, or only the photos and videos sent in them. */
export type ConversationFormat = RecordFormat | 'pictures';

interface ConversationRef {
  chat_id: number;
  display_name: string;
  chat_identifier: string;
}

/** A WhatsApp chat as list_whatsapp_chats gives it; its address is never shown, so no chat_identifier. */
interface WhatsAppChatRef {
  chat_id: number;
  display_name: string;
  handle?: string;
}

/** The engine methods that save one chat or several, and the PDF exporter's name for them. */
type ExportMethods =
  | { one: 'export_conversation'; many: 'export_conversations' }
  | { one: 'export_whatsapp_chat'; many: 'export_whatsapp_chats' };

const MESSAGES_EXPORT: ExportMethods = { one: 'export_conversation', many: 'export_conversations' };
const WHATSAPP_EXPORT: ExportMethods = { one: 'export_whatsapp_chat', many: 'export_whatsapp_chats' };

async function exportOne(methods: ExportMethods, params: Record<string, unknown>, format: RecordFormat): Promise<any> {
  return format === 'pdf'
    ? exportMessagesPdf(methods.one, params)
    : checkEngineResult(await sidecarCall(methods.one, { ...params, format }));
}

interface ManySaved {
  files: string[];
  message_count: number;
  /** Messages: the reactions written among them, which aren't messages. */
  reaction_count?: number;
  splits?: PdfSplit[];
  failed_files?: number;
  files_not_in_backup?: number;
  /** A web page's: files the backup doesn't have, each marked where it would be. */
  missing_files?: number;
  not_saved?: string[];
  not_saved_why?: string;
}

async function exportMany(methods: ExportMethods, params: Record<string, unknown>, format: RecordFormat): Promise<ManySaved> {
  const result: any = format === 'pdf'
    ? await exportMessagesPdf(methods.many, params)
    : checkEngineResult(await sidecarCall<{ files: string[]; message_count: number }>(methods.many, { ...params, format }));
  // Every file written, however the engine named them
  const files: string[] = Array.isArray(result?.files) ? result.files : result?.file ? [result.file] : [];
  return {
    files, message_count: result?.message_count ?? 0, reaction_count: result?.reaction_count,
    splits: result?.splits, failed_files: result?.failed_files,
    files_not_in_backup: result?.files_not_in_backup,
    not_saved: result?.not_saved, not_saved_why: result?.not_saved_why,
    missing_files: result?.missing_files,
  };
}

/**
 * What a PDF "Save all" says about the conversations it couldn't save (electron/pdfExport.ts
 * goes on past one that fails, OE-351): which, and what to do. Undefined when it saved them all.
 */
export function notSavedNote(notSaved: string[] | undefined, why: string | undefined, noun: 'conversation' | 'chat'): string | undefined {
  if (!notSaved?.length) return undefined;
  const n = notSaved.length;
  const names = n > 5 ? [...notSaved.slice(0, 3), `${(n - 3).toLocaleString()} more`] : notSaved;
  const which = `${plural(n, noun)} ${n === 1 ? "wasn't" : "weren't"} saved: ${joinList(names)}.`;
  return `${which} ${why ?? (n === 1
    ? 'Try it again on its own, or save it as a web page instead.'
    : 'Try them again on their own, or save them as web pages instead.')}`;
}

/** "12 conversations", or "10 of 12 conversations" when a "Save all" couldn't save them all. */
function savedOf(total: number, notSaved: string[] | undefined, noun: string): string {
  const missing = notSaved?.length ?? 0;
  return missing ? `${(total - missing).toLocaleString()} of ${plural(total, noun)}` : plural(total, noun);
}

/** A notice's notes, in order of what matters most, as one; undefined when there are none. */
function notes(...each: (string | undefined)[]): string | undefined {
  return each.filter(Boolean).join(' ') || undefined;
}

// ── Why a PDF save is several files ───────────────────────────────────────────

/** "2020, 2021 and 2022" */
function joinList(items: string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** An estimate to two figures: 6,321 -> "6,300". */
function roughly(n: number): string {
  if (n < 100) return Math.round(n).toLocaleString();
  const step = 10 ** (Math.floor(Math.log10(n)) - 1);
  return (Math.round(n / step) * step).toLocaleString();
}

/** "about 700 MB", "about 1.4 GB" */
function aboutSize(megabytes: number): string {
  if (megabytes >= 1000) return `about ${(Math.round(megabytes / 100) / 10).toLocaleString()} GB`;
  return `about ${roughly(Math.max(1, megabytes))} MB`;
}

/** "by year: 2020, 2021 and 2022", or "by date: Jan–Jun 2024 and Jul–Dec 2024" when a year was split by month. */
function byWhat(labels: string[]): string {
  const how = labels.every(l => /^\d{4}(–\d{4})?$/.test(l)) ? 'by year' : 'by date';
  if (labels.length > 6) return `${how} into ${labels.length} PDFs, ${labels[0]} to ${labels[labels.length - 1]}`;
  return `${how}: ${joinList(labels)}`;
}

const SMALLER_FILES = 'Smaller files are easier to open, share and print.';

/**
 * Why a PDF save came out as several files, for its notice (electron/pdfExport.ts
 * splits a conversation that would make too big a PDF). Undefined when nothing was split.
 */
export function pdfSplitNote(splits: PdfSplit[] | undefined, noun: 'conversation' | 'chat'): string | undefined {
  if (!splits?.length) return undefined;
  if (splits.length === 1) {
    const s = splits[0];
    const size = `${aboutSize(s.estimate.megabytes)} and ${roughly(s.estimate.pages)} pages`;
    const opening = s.name ? `Your ${noun} with ${s.name} would be one PDF of ${size}` : `One PDF of it all would be ${size}`;
    return `${opening}, so it's split ${byWhat(s.labels)}. ${SMALLER_FILES}`;
  }
  const each = splits.map(s => `${s.name ?? 'everything'} (${plural(s.labels.length, 'PDF')})`);
  const named = each.length > 4 ? [...each.slice(0, 3), `${each.length - 3} more`] : each;
  return `${splits.length} ${noun}s would each be too big as one PDF, so each is split by year: ${joinList(named)}. ${SMALLER_FILES}`;
}

/** { note } when there is one, so a notice without one has no note key at all. */
function noted(note: string | undefined): { note?: string } {
  return note ? { note } : {};
}

/**
 * What a web-page save says when some of its files couldn't be copied, so nobody takes
 * them for gone and deletes the backup. Undefined when every file was.
 */
function failedFilesNote(failed: number | undefined): string | undefined {
  if (!failed) return undefined;
  return failed === 1
    ? "1 file couldn't be copied from the backup and is marked where it appears. It may still be in the backup, so keep the backup."
    : `${plural(failed, 'file')} couldn't be copied from the backup and are marked where they appear. They may still be in the backup, so keep the backup.`;
}

/**
 * The same for a PDF: "[Image couldn't be read: IMG_1.HEIC]" on a page read as an error in the
 * PDF (OE-393). `inPdf` is false for the other formats.
 */
function failedNote(failed: number | undefined, inPdf: boolean): string | undefined {
  if (!failed || !inPdf) return failedFilesNote(failed);
  return failed === 1
    ? "1 photo or file couldn't be read from the backup, so the PDF has a label where it would be. It may still be in the backup, so keep the backup."
    : `${plural(failed, 'photo or file', 'photos and files')} couldn't be read from the backup, so the PDF has a label where each would be. They may still be in the backup, so keep the backup.`;
}

/** "1,204 messages", and how many of a PDF's photos and files the backup never had. */
function withMissingFiles(detail: string, missing: number | undefined): string {
  if (!missing) return detail;
  return `${detail}. ${plural(missing, 'photo or file', 'photos and files')} ${missing === 1 ? "isn't" : "aren't"} in this backup, so the PDF has a label where ${missing === 1 ? 'it' : 'each'} would be`;
}

/** A one-conversation save's notice already says whose it is. */
function unnamed(splits: PdfSplit[] | undefined): PdfSplit[] | undefined {
  return splits?.map(s => ({ ...s, name: null }));
}

/**
 * "1,417 messages and 23 reactions": what a save holds. A saved file keeps the reactions, so
 * the notice says both, and the messages are as many as every screen says there are.
 */
function messagesAnd(result: { message_count: number; reaction_count?: number }): string {
  const messages = plural(result.message_count, 'message');
  return result.reaction_count ? `${messages} and ${plural(result.reaction_count, 'reaction')}` : messages;
}

/** "1,204 messages", or "1,204 messages in 5 PDFs" when a save made several files. */
function messagesIn(result: { message_count: number; reaction_count?: number }, files: string[]): string {
  return files.length > 1 ? `${messagesAnd(result)} in ${plural(files.length, 'PDF')}` : messagesAnd(result);
}

/**
 * What a save of only a search's matches says, or null for a save that isn't one: it mustn't pass
 * for the whole conversation. "Saved 10 messages with Karin", "Only those that match “lilac”".
 */
function onlyMatches(only: ChatFilter): string | null {
  return only.message_ids && only.query ? thatMatch(only.query) : null;
}

/** The notice's title and detail for one chat saved: `whole` when it all was. */
function savedOne(
  whole: string, message: string, name: string, result: any, files: string[], only: ChatFilter,
): { title: string; detail?: string } {
  const matching = onlyMatches(only);
  if (result?.message_count == null) return { title: whole, detail: undefined };
  if (!matching) return { title: whole, detail: withMissingFiles(messagesIn(result, files), result.files_not_in_backup) };
  return {
    title: `Saved ${plural(result.message_count, message)} with ${name}`,
    detail: withMissingFiles(`Only those ${matching}${files.length > 1 ? `, in ${plural(files.length, 'PDF')}` : ''}`, result.files_not_in_backup),
  };
}

/**
 * Save one conversation into a folder the person picks; with `only`, just its messages from some
 * dates, or those a search found, as the screen has them (chatDates.ts).
 */
export async function saveConversation(
  udid: string, convo: ConversationRef, format: ConversationFormat, only: ChatFilter = {},
): Promise<SaveResult | null> {
  const outputDir = await exportFolder();
  if (!outputDir) return null;
  if (format === 'pictures') return savePictures(udid, 'messages', [{ chat_id: convo.chat_id, name: convo.display_name || convo.chat_identifier }], outputDir, only);
  const params = { udid, chat_id: convo.chat_id, output_dir: outputDir, display_name: convo.display_name, ...only };
  const result = await exportOne(MESSAGES_EXPORT, params, format);
  const files: string[] = result?.files ?? (result?.file ? [result.file] : []);
  const name = convo.display_name || convo.chat_identifier;
  return {
    ...savedOne(`Saved your conversation with ${name}`, 'message', name, result, files, only),
    path: files.length === 1 ? files[0] : outputDir,
    ...noted(notes(failedNote(result?.failed_files, format === 'pdf'), pdfSplitNote(unnamed(result?.splits), 'conversation'))),
  };
}

/** "6 conversations in 6 files", or of a search's matches: "Only those that match “lilac”, from 2 conversations in 2 files". */
function savedFrom(chats: string, files: number, only: ChatFilter): string {
  const matching = onlyMatches(only);
  return `${matching ? `Only those ${matching}, from ` : ''}${chats} in ${plural(files, 'file')}`;
}

/** Save several conversations, one file each ('separate') or all in one ('merged'). */
export async function saveConversations(
  udid: string,
  convos: ConversationRef[],
  format: ConversationFormat,
  mode: 'separate' | 'merged',
  only: ChatFilter = {},
  into?: SaveInto,
): Promise<SaveResult | null> {
  const outputDir = await folderToSaveIn(into);
  if (!outputDir) return null;
  if (format === 'pictures') {
    return savePictures(udid, 'messages', convos.map(c => ({ chat_id: c.chat_id, name: c.display_name || c.chat_identifier })), outputDir, only);
  }
  const conversationNames: Record<number, string> = {};
  for (const c of convos) conversationNames[c.chat_id] = c.display_name || c.chat_identifier;
  const params = {
    udid, chat_ids: convos.map(c => c.chat_id), conversation_names: conversationNames,
    output_dir: outputDir, mode, ...only,
  };
  const result = await exportMany(MESSAGES_EXPORT, params, format);
  into?.heard(result);
  return {
    title: `Saved ${messagesAnd(result)}`,
    detail: withMissingFiles(savedFrom(savedOf(convos.length, result.not_saved, 'conversation'), result.files.length, only), result.files_not_in_backup),
    path: result.files.length === 1 ? result.files[0] : outputDir,
    ...noted(notes(
      notSavedNote(result.not_saved, result.not_saved_why, 'conversation'),
      failedNote(result.failed_files, format === 'pdf'),
      pdfSplitNote(result.splits, 'conversation'),
    )),
  };
}

// WhatsApp chats save the same way through their own engine methods: a WhatsApp
// chat id is a different database's number, and the same number given to
// export_conversation would save somebody's text messages instead.

/** Save one WhatsApp chat into a folder the person picks. */
export async function saveWhatsAppChat(
  udid: string, chat: WhatsAppChatRef, format: ConversationFormat, only: ChatFilter = {},
): Promise<SaveResult | null> {
  const outputDir = await exportFolder();
  if (!outputDir) return null;
  if (format === 'pictures') return savePictures(udid, 'whatsapp', [{ chat_id: chat.chat_id, name: chatName(chat) }], outputDir, only);
  const params = { udid, chat_id: chat.chat_id, output_dir: outputDir, display_name: chat.display_name, ...only };
  const result = await exportOne(WHATSAPP_EXPORT, params, format);
  const files: string[] = result?.files ?? (result?.file ? [result.file] : []);
  const name = chatName(chat);
  return {
    ...savedOne(`Saved your WhatsApp chat with ${name}`, 'WhatsApp message', name, result, files, only),
    path: files.length === 1 ? files[0] : outputDir,
    ...noted(notes(failedNote(result?.failed_files, format === 'pdf'), pdfSplitNote(unnamed(result?.splits), 'chat'))),
  };
}

/** Save several WhatsApp chats, one file each ('separate') or all in one ('merged'). */
export async function saveWhatsAppChats(
  udid: string,
  chats: WhatsAppChatRef[],
  format: ConversationFormat,
  mode: 'separate' | 'merged',
  only: ChatFilter = {},
  into?: SaveInto,
): Promise<SaveResult | null> {
  const outputDir = await folderToSaveIn(into);
  if (!outputDir) return null;
  if (format === 'pictures') return savePictures(udid, 'whatsapp', chats.map(c => ({ chat_id: c.chat_id, name: chatName(c) })), outputDir, only);
  const conversationNames: Record<number, string> = {};
  for (const c of chats) conversationNames[c.chat_id] = chatName(c);
  const params = {
    udid, chat_ids: chats.map(c => c.chat_id), conversation_names: conversationNames,
    output_dir: outputDir, mode, ...only,
  };
  const result = await exportMany(WHATSAPP_EXPORT, params, format);
  into?.heard(result);
  return {
    title: `Saved ${plural(result.message_count, 'WhatsApp message')}`,
    detail: withMissingFiles(savedFrom(savedOf(chats.length, result.not_saved, 'chat'), result.files.length, only), result.files_not_in_backup),
    path: result.files.length === 1 ? result.files[0] : outputDir,
    ...noted(notes(
      notSavedNote(result.not_saved, result.not_saved_why, 'chat'),
      failedNote(result.failed_files, format === 'pdf'),
      pdfSplitNote(result.splits, 'chat'),
    )),
  };
}

// ── Chats' photos and videos, without the messages ─────────────────────────────

/** Which chats' photos and videos, named as in PersonExportSpec: Messages' ids and WhatsApp's overlap. */
type PicturesFrom = Partial<Pick<PersonExportSpec,
  'display_name' | 'chat_ids' | 'conversation_names' | 'whatsapp_chat_ids' | 'whatsapp_names' | 'message_ids' | 'whatsapp_message_ids'>>;

/**
 * Save every photo and video from some chats (with `dates`, only those sent in them) into one
 * folder inside the one picked: plain files, each named by its chat, the date and who sent it
 * (python/chat_media.py). The engine never writes over a file: saving again, or from more chats,
 * into the same folder copies only what isn't there yet. A save that couldn't go on throws,
 * saying how far it got.
 */
async function copyPictures(udid: string, from: PicturesFrom, outputDir: string, dates: DateFilter): Promise<ChatPicturesResult> {
  const result = await sidecarCall<ChatPicturesResult>('save_chat_pictures', { udid, ...from, output_dir: outputDir, ...dates });
  if (!result || result.error) throw new Error(result?.error || 'The save did not finish.');
  return result;
}

/** The photos and videos of the chats picked on Messages or WhatsApp. */
async function savePictures(
  udid: string, source: MediaSource, chats: { chat_id: number; name: string }[], outputDir: string, only: ChatFilter,
): Promise<SaveResult> {
  const ids = chats.map(c => c.chat_id);
  const names = Object.fromEntries(chats.map(c => [c.chat_id, c.name]));
  const { message_ids, query: _query, ...dates } = only;
  const result = await copyPictures(udid, source === 'whatsapp'
    ? { whatsapp_chat_ids: ids, whatsapp_names: names, ...(message_ids && { whatsapp_message_ids: message_ids }) }
    : { chat_ids: ids, conversation_names: names, ...(message_ids && { message_ids }) }, outputDir, dates);
  // "From 8 conversations" after saving 97 would read as if 89 had been left out
  const noun = source === 'whatsapp' ? 'chat' : 'conversation';
  const from = chats.length === 1 ? chats[0].name
    : result.chats === chats.length ? plural(result.chats, noun)
    : result.chats === 1 ? `the one ${noun} that has any` : `the ${plural(result.chats, noun)} that have any`;
  const matching = onlyMatches(only);
  return { ...picturesSaved(result, matching ? `messages ${matching}, ${chats.length === 1 ? 'with' : 'in'} ${from}` : from), path: result.folder ?? undefined };
}

/**
 * The photos and videos sent between you and one person, or in one group (People), from their
 * Messages and WhatsApp chats together, in a folder with their name. `entries` are what the page
 * has of theirs: which chats they are, and with `onlyThese` (a search picked them out), which messages.
 */
export async function savePersonPictures(
  udid: string, name: string, entries: TimelineEntry[], dates: DateFilter = {}, { onlyThese = false } = {},
): Promise<SaveResult | null> {
  const outputDir = await exportFolder();
  if (!outputDir) return null;
  const { chat_ids, whatsapp_chat_ids, message_ids, whatsapp_message_ids } = personExportSpec(name, entries, { onlyThese });
  // One name for all of it, whatever WhatsApp calls them, so their files sort together
  const named = (ids: number[]) => Object.fromEntries(ids.map(id => [id, name]));
  const result = await copyPictures(udid, {
    display_name: name, chat_ids, conversation_names: named(chat_ids), whatsapp_chat_ids, whatsapp_names: named(whatsapp_chat_ids),
    ...(onlyThese ? { message_ids, whatsapp_message_ids } : {}),
  }, outputDir, dates);
  return { ...picturesSaved(result, name), path: result.folder ?? undefined };
}

// ── A chat's files (the Media view) ────────────────────────────────────────────

/**
 * Save files from one Messages conversation or WhatsApp chat into a
 * "<chat> media" folder inside the one the person picks, under the names they
 * were sent with, each dated when it was sent. `attachmentIds`: the files the
 * Media view shows; without them, every file the chat has (Save all). The
 * engine never writes over a file: saving again into the same folder copies
 * only what isn't there yet. A save that couldn't go on (no room, a folder it
 * can't write to) throws, saying how far it got.
 */
export async function saveChatMedia(
  udid: string,
  source: MediaSource,
  chat: { chat_id: number; name: string },
  opts: { attachmentIds?: number[]; dates?: DateFilter } = {},
): Promise<SaveResult | null> {
  const outputDir = await exportFolder();
  if (!outputDir) return null;
  const params: Record<string, unknown> = {
    udid, source, chat_id: chat.chat_id, output_dir: outputDir, chat_name: chat.name,
  };
  if (opts.attachmentIds) Object.assign(params, { attachment_ids: opts.attachmentIds }, opts.dates);
  const result = await sidecarCall<ChatMediaSaveResult>('save_chat_media', params);
  if (!result || result.error) throw new Error(result?.error || 'The save did not finish.');
  const saved = result.exported - result.already_there;
  return {
    title: result.folder == null ? `Nothing saved from ${chat.name}`
      : saved === 0 && result.already_there > 0 ? `These files from ${chat.name} were already saved`
      : `Saved ${plural(saved, 'file')} from ${chat.name}`,
    detail: mediaSaveSummary(result),
    path: result.folder ?? outputDir,
  };
}

// ── Podcasts ───────────────────────────────────────────────────────────────────

/**
 * Save the podcasts into a folder the person picks: the followed shows as a
 * subscription list another podcast app imports (OPML), or every show and
 * episode as spreadsheets. With `shown`, only the shows and episodes the
 * screen shows. The engine writes the files and never overwrites one; nothing
 * to save comes back as { error, empty_reason } and is reported.
 */
export async function savePodcasts(
  udid: string,
  format: PodcastSaveFormat,
  shown?: { podcastIds: number[]; episodeIds: number[] },
  into?: SaveInto,
): Promise<SaveResult | null> {
  const outputDir = await folderToSaveIn(into);
  if (!outputDir) return null;
  const params: Record<string, unknown> = { udid, output_dir: outputDir, format };
  if (shown) {
    params.podcast_ids = shown.podcastIds;
    params.episode_ids = shown.episodeIds;
  }
  const result = checkEngineResult(await sidecarCall<PodcastExportResult>('export_podcasts', params));
  into?.heard(result);
  return {
    title: `Saved ${plural(result.count ?? 0, 'podcast')}`,
    detail: format === 'opml' ? 'Subscription list for another podcast app'
      : shown ? 'Spreadsheets of the shows and episodes shown' : 'Spreadsheets of the shows and their episodes',
    path: result.path ?? result.files?.[0] ?? outputDir,
  };
}

// ── Voice Memos ────────────────────────────────────────────────────────────────

/**
 * Save voice memos into a folder the person picks: the recordings as audio
 * files (with their transcripts and a spreadsheet, in a "Voice Memos" folder),
 * or only the spreadsheet. With `memoIds`, just those recordings: straight
 * into the folder (a screen's Save on one recording; `name` is what it's
 * called), or with `inFolder` in the "Voice Memos" folder (the screen's Save
 * of what it shows). The engine copies the files and never overwrites one;
 * nothing to save comes back as { error, empty_reason } and is reported.
 */
export async function saveVoiceMemos(
  udid: string,
  format: VoiceMemoSaveFormat,
  opts: { memoIds?: number[]; name?: string; inFolder?: boolean; into?: SaveInto } = {},
): Promise<SaveResult | null> {
  const outputDir = await folderToSaveIn(opts.into);
  if (!outputDir) return null;
  const params: Record<string, unknown> = { udid, output_dir: outputDir, format };
  if (opts.memoIds) params.memo_ids = opts.memoIds;
  if (opts.memoIds && opts.inFolder) params.in_folder = true;
  const result = checkEngineResult(await sidecarCall<VoiceMemoExportResult>('export_voice_memos', params));
  opts.into?.heard(result);
  const one = opts.memoIds?.length === 1 && opts.name;
  return {
    title: one ? `Saved "${opts.name}"` : `Saved ${plural(result.count ?? 0, 'voice memo')}`,
    detail: voiceMemoSaveDetail(result, format),
    path: result.path ?? result.files?.[0] ?? outputDir,
  };
}

// ── Files ──────────────────────────────────────────────────────────────────────

/**
 * Save files from the iPhone's Files app into a folder the person picks: a
 * "Files" folder with the iPhone's folders in it. With `fileIds`, just those:
 * straight into the folder (one file's Save; `name` is what it's called), or
 * with `inFolder` in the "Files" folder (the screen's Save of what it shows).
 * The engine never overwrites a file.
 */
export async function saveFiles(
  udid: string,
  opts: { fileIds?: string[]; name?: string; inFolder?: boolean; into?: SaveInto } = {},
): Promise<SaveResult | null> {
  const outputDir = await folderToSaveIn(opts.into);
  if (!outputDir) return null;
  const params: Record<string, unknown> = { udid, output_dir: outputDir };
  if (opts.fileIds) params.file_ids = opts.fileIds;
  if (opts.fileIds && opts.inFolder) params.in_folder = true;
  const result = checkEngineResult(await sidecarCall<FilesExportResult>('export_files', params));
  opts.into?.heard(result);
  return {
    title: opts.name ? `Saved "${opts.name}"` : `Saved ${plural(result.count ?? 0, 'file')}`,
    detail: filesSaveDetail(result, !!opts.name),
    path: result.path ?? result.files?.[0] ?? outputDir,
  };
}

// ── Calendar ───────────────────────────────────────────────────────────────────

/**
 * Save calendar events into a folder the person picks: calendar files (.ics,
 * one per calendar, in a folder) that Calendar, Outlook or Google import, or a
 * spreadsheet. With `calendarId`, only that calendar, as one file; with
 * `eventIds`, only those events (what the screen shows). The engine writes the
 * files and never overwrites one; nothing to save comes back as
 * { error, empty_reason } and is reported.
 */
export async function saveCalendar(
  udid: string,
  format: CalendarSaveFormat,
  opts: { calendarId?: number; eventIds?: number[]; into?: SaveInto } = {},
): Promise<SaveResult | null> {
  const outputDir = await folderToSaveIn(opts.into);
  if (!outputDir) return null;
  const params: Record<string, unknown> = { udid, output_dir: outputDir, format };
  if (opts.calendarId != null) params.calendar_id = opts.calendarId;
  if (opts.eventIds) params.event_ids = opts.eventIds;
  if (opts.into?.name) params.folder_name = opts.into.name;
  const result = checkEngineResult(await sidecarCall<CalendarExportResult>('export_calendar', params));
  opts.into?.heard(result);
  return {
    title: `Saved ${plural(result.count ?? 0, 'event')}`,
    detail: calendarSaveDetail(result, format, opts.calendarId != null),
    path: result.path ?? result.files?.[0] ?? outputDir,
  };
}
