/**
 * Save everything: every kind of data in a backup, into one new folder, with no format to pick
 * (in-app report OE-293: someone saved three data bundles, and "many things" were left out).
 *
 * It calls the saves the screens use, one kind after another, and gives each its folder. The
 * formats are the ones that keep the most: chats as web pages with every file beside them,
 * photos and recordings as they are. What it will save, and the room that takes, come from the
 * engine (python/everything_plan.py), which counts what those saves write.
 *
 * One kind failing doesn't stop the rest. A full drive, or one that's gone, does: everything
 * after would fail the same way. The smallest kinds go first, so that then the photos are what's
 * missing and not the contacts. "Start here.html" (startHere.ts) is written again after each kind,
 * so a folder whose save was cut short, by a flat battery even, still says what it holds.
 */
import { exportFolder, sidecarCall } from './ipc';
import { gigabytes } from './backupSetup';
import { openBackupOf } from './backupCaches';
import type { PhotoExportResult } from './photoCounts';
import { missingItems, type HowTo, type MissingData } from './missingData';
import { partsOfSave } from './saving';
import {
  checkEngineResult, contactsToCsv, contactsToVcard, plural, saveBrowserHistory, saveCalendar, saveCalls, saveConversations,
  saveFiles, saveNotes, savePodcasts, saveVoiceMemos, saveWhatsAppChats, type ContactRecord, type SavedKind, type SaveInto, type SaveResult,
} from './saveData';
import { alsoWords } from './alsoSaved';
import { someUnread } from './unreadable';
import { startHere, type StartKind, type StartLink } from './startHere';
import type { VoicemailSaveResult } from './voicemailSave';
import type { WhatsAppChatsResult } from '../types/whatsapp';

/** The kinds of data, named as "Save one kind" names them (ExportPanel.tsx) and as their feedback area. */
export type EverythingKind =
  | 'messages' | 'whatsapp' | 'photos' | 'contacts' | 'calls' | 'voicemail' | 'voice_memos' | 'calendar' | 'notes'
  | 'files' | 'browser_history' | 'podcasts';

/** What the engine's plan_everything says of one kind (python/everything_plan.py). */
export interface PlannedKind {
  kind: EverythingKind;
  count?: number;
  /** How many of them the main page's number leaves out, such as hidden photos (alsoSaved.ts). */
  also?: number;
  /** About how much room its files take; null when that can't be told, and it's little. */
  bytes?: number | null;
  /** In the backup, but it can't be read: why. */
  problem?: string;
  /** Beside the count, when only some of it could be read. */
  incomplete?: string;
  /** With `problem`: the iPhone kept it out of the backup, so it isn't that it couldn't be read (WhatsApp's chats). */
  left_out?: boolean;
  chats?: number;
  not_in_backup?: number;
  missing_from_folder?: number;
  live?: number;
  followed?: number;
}

interface KindInfo {
  /** Its name in the window and on the page, and its folder's. */
  label: string;
  /** "12,192 messages in 97 conversations" */
  words: (count: number, planned: PlannedKind) => string;
  /** How long one takes to save, beside a message. */
  effort: number;
  /** For the page: what its files are, and how to open them. */
  about: string;
}

const n = (count: number) => count.toLocaleString();
const things = (one: string, many?: string) => (count: number) => plural(count, one, many);
const chatsOf = (one: string) => (count: number, { chats }: PlannedKind) => `${plural(count, 'message')} in ${plural(chats ?? 0, one)}`;

/** Every kind, in the order the window and the page list them. */
export const EVERYTHING: Record<EverythingKind, KindInfo> = {
  messages: {
    label: 'Messages', words: chatsOf('conversation'), effort: 1,
    about: 'A web page for each conversation, newest message first. Its photos, videos and other files are in the folder beside it with the same name.',
  },
  whatsapp: {
    label: 'WhatsApp', words: chatsOf('chat'), effort: 1,
    about: 'A web page for each chat, newest message first. Its photos, videos and voice messages are in the folder beside it with the same name.',
  },
  photos: {
    label: 'Photos and videos', words: things('photo or video', 'photos and videos'), effort: 60,
    about: 'All in one folder. Hidden photos are with the rest.',
  },
  contacts: {
    label: 'Contacts', words: things('contact'), effort: 0,
    about: 'Contacts.vcf has every contact card in one file: import it at contacts.google.com or icloud.com/contacts, or into any address book. Contacts.csv is the same list as a spreadsheet.',
  },
  calls: {
    label: 'Calls', words: things('call'), effort: 0,
    about: 'Who, when and how long, as a web page and as a spreadsheet.',
  },
  voicemail: {
    label: 'Voicemail', words: things('voicemail'), effort: 200,
    about: "A web page with a player for each voicemail. The recordings are beside it, as MP3s and as the iPhone's own files.",
  },
  voice_memos: {
    label: 'Voice Memos', words: things('recording'), effort: 60,
    about: 'The recordings, and a spreadsheet that lists them.',
  },
  calendar: {
    label: 'Calendar', words: things('event'), effort: 0,
    about: 'A file for each calendar, to import into Google Calendar, Outlook or Apple Calendar.',
  },
  notes: { label: 'Notes', words: things('note'), effort: 0, about: 'Every note on one web page.' },
  files: {
    label: 'Files', words: things('file'), effort: 60,
    about: 'What was under On My iPhone in the Files app, in the same folders.',
  },
  browser_history: { label: 'Web history', words: things('page visit'), effort: 0, about: 'Every page visited, on one web page.' },
  podcasts: {
    label: 'Podcasts', words: things('podcast'), effort: 0,
    about: 'Spreadsheets of the shows and their episodes, and a list of the shows followed that other podcast apps can import.',
  },
};

const LISTED = Object.keys(EVERYTHING) as EverythingKind[];

/** The order they're saved in: the ones that take the most room last, so a drive that fills up loses the least. */
export const SAVE_ORDER: EverythingKind[] = [
  'contacts', 'calls', 'calendar', 'notes', 'browser_history', 'podcasts', 'voicemail', 'messages', 'whatsapp', 'voice_memos', 'files', 'photos',
];

/** Said in the window and on the page, so "everything" isn't taken for more than it is. */
export const NOT_READ = "OpenExtract can't read Health data, Reminders, saved passwords or what's inside most other apps.";

// ── What there is to save ────────────────────────────────────────────────────

/** What a backup has to save, and whose it is. */
export interface EverythingPlan {
  iphone?: string | null;
  ios?: string | null;
  backed_up?: string | null;
  encrypted: boolean;
  kinds: PlannedKind[];
  /** Kinds the iPhone kept out, wholly or in part, because the backup isn't encrypted. */
  left_out?: EverythingKind[];
}

/**
 * What there is to save, a kind at a time: once it isn't `wanted` any more no other is asked for, and a save started
 * after that doesn't wait behind the count. Photos, which take longest, come last. null when it wasn't wanted to the end.
 */
export async function planEverything(udid: string, wanted: () => boolean = () => true): Promise<EverythingPlan | null> {
  const parts: EverythingPlan[] = [];
  for (const kind of [...LISTED.filter(k => k !== 'photos'), 'photos']) {
    if (!wanted()) return null;
    parts.push(await sidecarCall<EverythingPlan>('plan_everything', { udid, kind }));
  }
  const of = <T,>(list: (part: EverythingPlan) => T[] | undefined) => parts.flatMap(part => list(part) ?? []);
  const kinds = of(part => part.kinds), leftOut = of(part => part.left_out);
  return { ...parts[0], kinds: LISTED.flatMap(kind => kinds.filter(k => k.kind === kind)), left_out: LISTED.filter(kind => leftOut.includes(kind)) };
}

/** Whether there's something of it to save. Recordings with no audio in the backup can still be listed. */
export const canSave = (k: PlannedKind): boolean => !k.problem && ((k.count ?? 0) > 0 || (k.kind === 'voice_memos' && (k.not_in_backup ?? 0) > 0));

/** What of them the main page's number leaves out, when it's all of them being said: a save that missed some can't tell which. */
const also = (k: PlannedKind, count: number) => (count === k.count ? alsoWords(k.kind, k.also, count) : '');

/** "12,192 messages in 97 conversations", "210 photos and videos, with 5 hidden" */
export function countWords(k: PlannedKind, count = k.count ?? 0): string {
  return EVERYTHING[k.kind].words(count, k) + also(k, count);
}

/** As the window says it before the save: "9 calls. Some couldn't be read" */
export const plannedWords = (k: PlannedKind): string => (k.count ? countWords(k) : 'A list of the recordings') + (k.incomplete ? `. ${someUnread(k.kind)}` : '');

/** What of a kind the backup doesn't have, as the window says it before the save and the page after; '' for nothing. */
export function absentWords(k: PlannedKind): string {
  const away = k.not_in_backup ?? 0;
  if (!away) return '';
  if (k.kind === 'photos') return `${n(away)} ${k.count ? 'more ' : ''}${away === 1 ? 'photo or video is' : 'photos and videos are'} only in iCloud, not in this backup.`;
  return `${plural(away, 'recording')} ${away === 1 ? "isn't" : "aren't"} in this backup, and may be only in iCloud.`;
}

const countOf = (plan: EverythingPlan, kind: EverythingKind) => plan.kinds.find(k => k.kind === kind)?.count ?? 0;

/** "call history and web history": what the backup lacks for not being encrypted, or ''. An iPhone keeps these out of one that isn't. */
export function leftOutNames(plan: EverythingPlan): string {
  // Firefox keeps its own history, in a backup of either kind
  const names = { calls: 'call history', browser_history: countOf(plan, 'browser_history') ? "Safari's history" : 'web history' };
  return (plan.left_out ?? []).map(kind => names[kind as keyof typeof names]).join(' and ');
}

/** The same in sentences, for after the save, with what there is of it all the same; null for nothing. */
export function unencryptedWords(plan: EverythingPlan): string | null {
  const names = leftOutNames(plan);
  if (!names) return null;
  const calls = plan.left_out?.includes('calls') ? countOf(plan, 'calls') : 0;
  return `This backup isn't encrypted, so the iPhone left ${names.startsWith('Safari') ? '' : 'its '}${names} out of it. Only an encrypted backup has ${plan.left_out!.length > 1 ? 'them' : 'it'}.${
    calls === 1 ? ' The one call here is one that left a voicemail.' : calls ? ` The ${n(calls)} calls here are the ones that left a voicemail.` : ''}`;
}

/** What gets everything into a backup: what Back up my iPhone calls its choice (SetupCards.tsx). */
export const ENCRYPT_HOW = 'choose Encrypt backup';

/** A row of what the backup doesn't have: in the window before the save, grayed, under what it has. */
export interface MissingRow {
  kind: EverythingKind;
  /** "Web history", "12 voicemails" */
  label: string;
  why: string;
  /** The steps that bring it, or them, into the next backup, when there are some. */
  howTo?: HowTo;
  many?: boolean;
  /** Only an encrypted backup has it: how to make one is said once for all of these. */
  encrypted?: boolean;
  /** It's in the backup and couldn't be read, so it isn't listed with what the backup doesn't have. */
  unread?: boolean;
}

/**
 * What the window says isn't in the backup, before anything is saved: people in tests only found out
 * from the list after it. What an unencrypted backup lacks, kinds that are there but can't be saved, and
 * what the backup knows of but doesn't have (`missing`, as on its main page). Kinds the iPhone never
 * had aren't here.
 */
export function missingRows(plan: EverythingPlan, missing: MissingData | null): MissingRow[] {
  const { kinds } = plan;
  const calls = countOf(plan, 'calls');
  const firefox = countOf(plan, 'browser_history');
  const whole = 'Only an encrypted backup has it.';
  const why = {
    calls: !calls ? whole : `${calls === 1 ? 'The one call above is one' : `The ${n(calls)} calls above are the ones`} that left a voicemail. Only an encrypted backup has the rest.`,
    browser_history: firefox ? `The ${plural(firefox, 'page visit')} above ${firefox === 1 ? 'is' : 'are'} from Firefox. Only an encrypted backup has Safari's.` : whole,
  };
  const inCloud = kinds.find(k => k.kind === 'photos')?.not_in_backup ?? 0;
  const memos = kinds.find(k => k.kind === 'voice_memos');
  return [
    ...(plan.left_out ?? []).map((kind): MissingRow => ({ kind, label: kind === 'calls' ? 'Call history' : EVERYTHING[kind].label, why: why[kind as keyof typeof why], encrypted: true })),
    // In the backup, but not to be saved. Photos that are all in iCloud are said below, with how to get them
    ...kinds.filter(k => !canSave(k) && !(k.kind === 'photos' && inCloud)).map((k): MissingRow => ({
      kind: k.kind, label: EVERYTHING[k.kind].label,
      ...(k.problem && !k.left_out ? { unread: true, why: k.problem }
        : { why: `Can't be saved. ${k.problem ?? (absentWords(k) || "Its files are missing from the backup's folder.")}` }),
    })),
    // The save's own count of photos, which has the hidden ones too
    ...missingItems({ ...missing, photos: { missing: inCloud } }).map(({ kind, title, line, howTo, count }): MissingRow => ({ kind, label: title, why: line, howTo, many: count > 1 })),
    ...(memos && canSave(memos) && memos.not_in_backup ? [{ kind: memos.kind, label: EVERYTHING.voice_memos.label, why: absentWords(memos) }] : []),
  ];
}

// ── The room it needs ────────────────────────────────────────────────────────

export function roomNeeded(kinds: PlannedKind[]): number {
  return kinds.reduce((sum, k) => sum + (k.bytes ?? 0), 0);
}

/** Whether `free` bytes hold these, with a little to spare: files take up more on a drive than they measure. */
export function hasRoom(kinds: PlannedKind[], free: number | null | undefined): boolean {
  return free == null || roomNeeded(kinds) * 1.02 + 20e6 <= free;
}

/** "62 GB", "134 MB"; '' for less than a megabyte. */
export function sizeWords(bytes: number | null | undefined): string {
  if (!bytes || bytes < 1e6) return '';
  return bytes >= 1e9 ? gigabytes(bytes) : `${Math.round(bytes / 1e6)} MB`;
}

// ── The folder ───────────────────────────────────────────────────────────────

const LONGEST_NAME = 60;

/** "Maren's iPhone, saved Dec 31, 2026". The main process makes it safe for Windows (electron/newFile.ts). */
export function everythingFolderName(iphone: string, when = new Date()): string {
  const name = [...iphone.trim()].slice(0, LONGEST_NAME).join('').trim() || 'iPhone';
  return `${name}, saved ${when.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
}

/** `name` in `folder`, with the slashes that folder's path uses. */
function inFolder(folder: string, name: string): string {
  return `${folder.replace(/[\\/]+$/, '')}${folder.includes('\\') && !folder.includes('/') ? '\\' : '/'}${name}`;
}

const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

// ── Saving one kind ──────────────────────────────────────────────────────────

/** How one kind's save went, for the checklist and the page. */
interface Saved {
  /** "12,192 messages in 97 conversations" */
  text: string;
  /** The same beside its name in the checklist: "12,192 in 97 conversations". */
  short: string;
  /** What couldn't be saved, in sentences. */
  lost: string[];
  /** What of it the backup doesn't have. */
  absent: string[];
  /** Anything else to know of what was saved. */
  notes: string[];
  /** What to open, for the page: paths. */
  open: StartLink[];
  /** The rest, closed until asked for: every conversation. */
  more?: StartKind['more'];
}

interface Task {
  udid: string;
  /** The folder all of it goes in. */
  root: string;
  planned: PlannedKind;
}

const saved = (task: Task, count: number, rest: Partial<Saved> = {}): Saved => ({
  text: countWords(task.planned, count), short: n(count) + also(task.planned, count), lost: [], absent: [], notes: [], open: [], ...rest,
});

/** `sentence(count)` when there are any. */
const ifAny = (count: number | undefined, sentence: (count: number) => string): string[] => (count ? [sentence(count)] : []);
const were = (count: number) => (count === 1 ? 'was' : 'were');

/** Run one of the screens' saves in `folder` and hand back what the engine said of it. */
async function hear<T>(folder: string, save: (into: SaveInto) => Promise<unknown>, name?: string): Promise<T> {
  let said: any;
  await save({ folder, name, heard: result => { said = result; } });
  return said as T;
}

const link = (path: string, label = lastPart(path)): StartLink => ({ label, path });
/** "Karin Lindqvist" for ".../Karin Lindqvist.html" */
const pageLink = (path: string): StartLink => link(path, lastPart(path).replace(/\.[^.]+$/, ''));

interface ChatsSaved { files: string[]; message_count: number; failed_files?: number; missing_files?: number }

function chatsSaved(task: Task, result: ChatsSaved, chats: number, one: string): Saved {
  return {
    ...saved(task, result.message_count),
    text: EVERYTHING[task.planned.kind].words(result.message_count, { ...task.planned, chats: result.files.length }),
    short: `${n(result.message_count)} in ${plural(result.files.length, one)}`,
    lost: [
      ...ifAny(chats - result.files.length, c => `${plural(c, one)} couldn't be read.`),
      ...ifAny(result.failed_files, c => `${plural(c, 'file')} sent in them couldn't be copied. Each is marked where it would be.`),
    ],
    absent: ifAny(result.missing_files, c => `${plural(c, 'photo or file', 'photos and files')} sent in them ${c === 1 ? "isn't" : "aren't"} in this backup${
      task.planned.kind === 'whatsapp' ? `: most likely ${c === 1 ? 'it was' : 'they were'} never downloaded to the iPhone` : ', and may be only in iCloud'}. Each is marked where it would be.`),
    more: { label: `All ${plural(result.files.length, one)}`, links: result.files.map(pageLink) },
  };
}

const SAVES: Record<EverythingKind, (task: Task) => Promise<Saved>> = {
  async messages(task) {
    const { conversations } = await sidecarCall<{ conversations: { chat_id: number; display_name: string; chat_identifier: string }[] }>('list_conversations', { udid: task.udid });
    const result = await hear<ChatsSaved>(inFolder(task.root, EVERYTHING.messages.label), into => saveConversations(task.udid, conversations, 'html', 'separate', {}, into));
    return chatsSaved(task, result, conversations.length, 'conversation');
  },

  async whatsapp(task) {
    const { conversations } = checkEngineResult(await sidecarCall<WhatsAppChatsResult>('list_whatsapp_chats', { udid: task.udid }));
    const result = await hear<ChatsSaved>(inFolder(task.root, EVERYTHING.whatsapp.label), into => saveWhatsAppChats(task.udid, conversations, 'html', 'separate', {}, into));
    return chatsSaved(task, result, conversations.length, 'chat');
  },

  // As Photos' Save all: every photo and video, hidden ones too, in one folder (PhotoExplorer.tsx)
  async photos(task) {
    const folder = inFolder(task.root, EVERYTHING.photos.label);
    const result = checkEngineResult(await sidecarCall<PhotoExportResult>('export_photos', {
      udid: task.udid,
      output_dir: folder,
      options: {
        include_videos: true, format: 'original', jpeg_quality: 90, folder_structure: 'flat', export_originals_if_edited: true,
        include_metadata_sidecar: false, album_id: '__library__',
      },
    }));
    const { live } = task.planned;
    return saved(task, result.exported, {
      lost: [
        ...ifAny(result.errors, c => `${plural(c, 'photo or video', 'photos and videos')} couldn't be copied.`),
        ...ifAny(result.originals_not_copied, c => `${plural(c, 'original')} of ${c === 1 ? 'an edited photo' : 'edited photos'} couldn't be copied.`),
        ...ifAny(result.missing_from_folder, c => `${plural(c, 'photo or video', 'photos and videos')} ${were(c)} missing from the backup's folder.`),
      ],
      absent: [
        absentWords({ ...task.planned, not_in_backup: result.not_in_backup }),
        ...ifAny(result.edits_not_in_backup, c => `${plural(c, 'edited photo')} ${were(c)} saved as ${c === 1 ? "it was taken, as the edit isn't" : "they were taken, as the edits aren't"} in this backup.`),
      ].filter(Boolean),
      notes: [
        ...ifAny(live, c => `${plural(c, 'Live Photo')} ${were(c)} saved as ${c === 1 ? 'a still picture' : 'still pictures'}, without the moving part.`),
        // Why there are more files than photos
        ...ifAny(result.originals, c => `${n(c)} ${c === 1 ? "was edited on the iPhone. It's as it looks there, and its original is beside it" : "were edited on the iPhone. They're as they look there, and their originals are beside them"} as ${c === 1 ? 'an extra file' : `${n(c)} extra files`}, with “(original)” in the name.`),
      ],
      open: [link(folder, 'Open the folder')],
    });
  },

  async contacts(task) {
    const { contacts } = await sidecarCall<{ contacts: ContactRecord[] }>('list_contacts', { udid: task.udid });
    const { openextract } = window;
    const folder = await openextract.everything.folder(task.root, EVERYTHING.contacts.label);
    const cards = await openextract.writeNewFile(folder, 'Contacts', 'vcf', contactsToVcard(contacts));
    const list = await openextract.writeNewFile(folder, 'Contacts', 'csv', contactsToCsv(contacts));
    return saved(task, contacts.length, { open: [link(cards), link(list)] });
  },

  async calls(task) {
    const folder = inFolder(task.root, EVERYTHING.calls.label);
    const page = await hear<{ count: number; file: string }>(folder, into => saveCalls(task.udid, 'html', undefined, into));
    const list = await hear<{ file: string }>(folder, into => saveCalls(task.udid, 'csv', undefined, into));
    return saved(task, page.count, { open: [link(page.file, 'Open the page'), link(list.file, 'Open the spreadsheet')] });
  },

  async voicemail(task) {
    const result = checkEngineResult(await sidecarCall<VoicemailSaveResult>('export_voicemails', {
      udid: task.udid, output_dir: task.root, folder_name: EVERYTHING.voicemail.label,
    }));
    return saved(task, result.exported, {
      absent: ifAny(result.no_recording, c => `${plural(c, 'voicemail')} ${c === 1 ? 'has' : 'have'} no recording in this backup, so only ${c === 1 ? 'its' : 'their'} details were saved.`),
      notes: ifAny(result.not_converted, c => `${plural(c, 'recording')} couldn't be made into an MP3, so ${c === 1 ? "it's" : "they're"} saved only as the iPhone's own ${c === 1 ? 'file' : 'files'}.`),
      open: result.file ? [link(result.file, 'Open the page')] : [],
    });
  },

  async voice_memos(task) {
    // With no recording's audio in the backup, only the list of them can be saved
    const audio = (task.planned.count ?? 0) > 0;
    const folder = audio ? task.root : inFolder(task.root, EVERYTHING.voice_memos.label);
    const result = await hear<{ count: number; path?: string } & Lost>(folder, into => saveVoiceMemos(task.udid, audio ? 'recordings' : 'csv', { into }));
    return saved(task, result.count, {
      lost: lostFiles(result, 'recording'),
      absent: [absentWords(task.planned)].filter(Boolean),
      ...(audio ? {} : { text: `A list of ${plural(result.count, 'recording')}`, short: `${n(result.count)} listed` }),
      open: result.path ? [link(result.path, audio ? 'Open the folder' : 'Open the list')] : [],
    });
  },

  async calendar(task) {
    const result = await hear<{ count: number; files: string[] }>(task.root, into => saveCalendar(task.udid, 'ics', { into }), EVERYTHING.calendar.label);
    return saved(task, result.count, { open: result.files.map(pageLink) });
  },

  async notes(task) {
    const result = await hear<{ count: number; file: string }>(inFolder(task.root, EVERYTHING.notes.label), into => saveNotes(task.udid, 'html', { into }));
    return saved(task, result.count, { open: [link(result.file, 'Open the page')] });
  },

  async files(task) {
    const result = await hear<{ count: number; path: string } & Lost>(task.root, into => saveFiles(task.udid, { into }));
    return saved(task, result.count, { lost: lostFiles(result, 'file'), open: [link(result.path, 'Open the folder')] });
  },

  async browser_history(task) {
    const result = await hear<{ count: number; file: string }>(inFolder(task.root, EVERYTHING.browser_history.label), into => saveBrowserHistory(task.udid, 'html', undefined, into));
    return saved(task, result.count, { open: [link(result.file, 'Open the page')] });
  },

  async podcasts(task) {
    const folder = inFolder(task.root, EVERYTHING.podcasts.label);
    const lists = await hear<{ count: number; files: string[] }>(folder, into => savePodcasts(task.udid, 'csv', undefined, into));
    // A subscription list needs a followed show with an address
    const followed = task.planned.followed ? await hear<{ files: string[] }>(folder, into => savePodcasts(task.udid, 'opml', undefined, into)) : null;
    return saved(task, lists.count, {
      absent: ["The episodes themselves aren't here: an iPhone never puts them in a backup."],
      open: [...lists.files, ...(followed?.files ?? [])].map(f => link(f)),
    });
  },
};

interface Lost { missing_from_folder?: number; unreadable?: number; failed?: number }

function lostFiles(result: Lost, one: string): string[] {
  return [
    ...ifAny(result.missing_from_folder, c => `${plural(c, one)} ${were(c)} missing from the backup's folder.`),
    ...ifAny(result.unreadable, c => `${plural(c, one)} couldn't be read from the backup.`),
    ...ifAny(result.failed, c => `${plural(c, one)} couldn't be copied.`),
  ];
}

// ── Saving them all ──────────────────────────────────────────────────────────

/** What stops all of it, not one kind: no room, the backup or the engine gone, or the engine stuck on a call. */
const STOPS_ALL = new RegExp([
  "^There isn't enough space", // python/save_files.py, electron/newFile.ts: here, or to decrypt
  "^OpenExtract can't reach this backup now", // python/backup.py
  '^Sidecar exited', '^Python sidecar is not running', '^Part of OpenExtract is missing', '^Sidecar call timed out', '^OpenExtract is still busy with', // electron/sidecar.ts
].join('|'));

const NO_ROOM = /^There isn't enough space/;
const NOT_REACHED = 'Not saved: it stopped before this.';
/** The engine's words for what a save had done before it stopped (python/save_files.py, SaveStopped.after). */
const SOME_SAVED = /saved before that/;
const SWITCHED = 'Another backup of this iPhone was opened, so the rest of this one couldn\'t be saved.';

export interface EverythingRequest {
  udid: string;
  plan: EverythingPlan;
  /** The kinds ticked. */
  chosen: EverythingKind[];
  /** The iPhone's nickname, when it has one. */
  nickname?: string;
  /** The folder chosen; everything goes in a new one inside it. */
  parent: string;
}

/**
 * What to say of it all: "Saved everything in this backup", or how much of it, and why not the rest.
 * `kinds` are the ones ticked, `all` how many the backup has, and `unread` whether any of it couldn't be read.
 */
function outcome(kinds: SavedKind[], all: number, unread: boolean, folder: string, stop: Stop | null): Pick<SaveResult, 'title' | 'detail' | 'unfinished'> {
  const chosen = kinds.length;
  const done = kinds.filter(k => k.state !== 'not_saved').length;
  const missing = kinds.filter(k => k.state === 'not_saved').map(k => k.label);
  const some = `Saved ${done} of ${plural(chosen, 'kind')} of data`;
  if (stop?.asked) return { unfinished: 'stopped', title: some, detail: `You stopped it after that. What was saved is in “${folder}”.` };
  if (stop) return { unfinished: 'trouble', title: `Stopped early: ${some.toLowerCase()}`, detail: `${stop.why} What was saved is in “${folder}”.` };
  if (missing.length) {
    return { unfinished: 'trouble', title: some, detail: `${missing.join(', ')} couldn't be saved. The rest is in “${folder}”.` };
  }
  const title = unread ? "Saved, but not everything could be read"
    : kinds.some(k => k.state === 'partly') ? "Saved, but some files couldn't be copied"
    : chosen === all ? 'Saved everything in this backup' : `Saved ${plural(done, 'kind')} of data`;
  return { title, detail: `In a new folder, “${folder}”. Open Start here.html in it to see what's there.` };
}

interface Stop { why: string; asked?: boolean }

/** Save the kinds chosen, one after another, into a new folder. A kind that fails is said, and the rest still saved. */
export async function saveEverything(request: EverythingRequest): Promise<SaveResult> {
  const { udid, plan, chosen } = request;
  const planned = plan.kinds;
  const iphone = request.nickname || plan.iphone || 'iPhone';
  const { everything } = window.openextract;
  const began = Date.now();
  const backup = openBackupOf(udid);
  const parts = partsOfSave('export');
  const todo = SAVE_ORDER.flatMap(kind => planned.filter(k => k.kind === kind && chosen.includes(kind)));
  const results = new Map<EverythingKind, Saved>();
  const failed = new Map<EverythingKind, string>();
  let stop: Stop | null = null;

  const step = (i: number) => parts.on({
    label: EVERYTHING[todo[i].kind].label, n: i + 1, of: todo.length,
    before: efforts.slice(0, i).reduce((a, b) => a + b, 0) / total, share: efforts[i] / total,
  }, todo[i].kind);
  const efforts = todo.map(effortOf);
  const total = efforts.reduce((a, b) => a + b, 0);
  step(0); // from here on it's running, so it can't be started twice

  const absent = [unencryptedWords(plan)].filter((words): words is string => !!words);
  const root = await everything.folder(request.parent, everythingFolderName(iphone));
  const missed = await sidecarCall<MissingData>('check_missing', { udid }).then(m => m?.voicemail?.calls?.length ?? 0, () => 0);
  if (missed) absent.push(`${plural(missed, 'call')} left a voicemail that isn't in this backup.`);
  const writePage = (state: 'saving' | 'finished' | 'stopped') => everything.page(root, startHere({
    iphone, root, state, savedOn: new Date(began), backedUp: plan.backed_up, ios: plan.ios, notRead: NOT_READ, absent,
    kinds: planned.map((k): StartKind => {
      const { label, about } = EVERYTHING[k.kind];
      const result = results.get(k.kind);
      if (result) return { label, about, ...result };
      const left = chosen.includes(k.kind) ? failed.get(k.kind) ?? (state === 'saving' ? 'Not saved yet.' : NOT_REACHED)
        : k.problem ?? (canSave(k) ? 'Left out: it was unticked when this was saved.' : '');
      // A save that stopped partway keeps what it had saved
      const some = SOME_SAVED.test(left) ? [link(inFolder(root, label), 'Open the folder')] : [];
      return { label, left, open: some, absent: canSave(k) ? [] : [absentWords(k)].filter(Boolean) };
    }),
  }));
  await writePage('saving');

  for (const [i, k] of todo.entries()) {
    if (parts.stopAsked()) { stop = { why: '', asked: true }; break; }
    if (openBackupOf(udid) !== backup) { stop = { why: SWITCHED }; break; }
    step(i);
    try {
      const result = await SAVES[k.kind]({ udid, root, planned: k });
      results.set(k.kind, { ...result, lost: [...(k.incomplete ? [k.incomplete] : []), ...result.lost] });
    } catch (err: any) {
      const said = err?.message || String(err);
      const why = inWords(said);
      failed.set(k.kind, why);
      if (STOPS_ALL.test(said)) stop = { why: firstSentence(why) };
    }
    // The page also tells a drive that's full, or gone, from one kind's own trouble
    const state = stop ? 'stopped' : i === todo.length - 1 ? 'finished' : 'saving';
    const said: string = await writePage(state).then(() => '', err => err?.message || String(err));
    if (said && !stop) {
      stop = { why: said };
      // Gone partway through this kind: there's no telling what of it got there
      if (!NO_ROOM.test(said)) {
        results.delete(k.kind);
        failed.set(k.kind, said);
      }
    }
    if (stop) break;
  }
  if (stop) await writePage('stopped').catch(() => {}); // a full drive can have no room for it: the one before stays

  const kinds = planned.filter(k => todo.includes(k)).map((k): SavedKind => {
    const { label } = EVERYTHING[k.kind];
    const result = results.get(k.kind);
    if (!result) return { label, text: failed.get(k.kind) ?? NOT_REACHED, state: 'not_saved', notes: [] };
    return { label, text: result.short, state: result.lost.length ? 'partly' : 'saved', notes: [...result.lost, ...result.absent, ...result.notes] };
  });
  everything.done({ ok: !stop, ms: Date.now() - began, selected: todo.length, saved: results.size, failed: failed.size });
  // Kinds the backup has with nothing in them it could save: photos that are all in iCloud, a WhatsApp that can't be read
  const cannot = planned.filter(k => !canSave(k)).map((k): SavedKind =>
    ({ label: EVERYTHING[k.kind].label, text: k.problem ?? absentWords(k), state: 'not_saved', notes: [] }));
  const unread = planned.some(k => (k.problem && !k.left_out) || (k.incomplete && chosen.includes(k.kind)));
  return {
    ...outcome(kinds, planned.filter(k => canSave(k) || k.problem).length, unread, lastPart(root), stop),
    ...(absent.length ? { note: absent.join(' ') } : {}),
    path: root, checklist: [...kinds, ...cannot],
  };
}

/** The engine's trouble in words for people: how calls to it fail (electron/sidecar.ts) says nothing to them. */
function inWords(said: string): string {
  if (/^Sidecar call timed out/.test(said)) return "This took too long without getting any further, so it stopped there.";
  if (/^(Sidecar exited|Python sidecar is not running)/.test(said)) return 'The part of OpenExtract that reads backups stopped. Close OpenExtract, open it again and save again.';
  return said;
}

/** About how long a kind takes beside the others, for the bar: by its count, and the size of its files. */
function effortOf(k: PlannedKind): number {
  return 50 + (k.count ?? 0) * EVERYTHING[k.kind].effort + (k.bytes ?? 0) / 50_000;
}

/** "There isn't enough space to save here." of a longer explanation: the checklist has the rest. */
function firstSentence(words: string): string {
  return words.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? words;
}

/** Ask where to save (after "What's this worth to you?", when that's due), then how much room there is. */
export async function placeForEverything(): Promise<{ folder: string; free: number | null } | null> {
  const folder = await exportFolder();
  if (!folder) return null;
  const place = await window.openextract.backupPlace(folder).catch(() => null); // only the room there: never in the way
  return { folder, free: place?.freeBytes ?? null };
}
