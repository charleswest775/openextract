import type { RecentSession } from '../../lib/appState';
import type { BackupStats, BackupStatsOverview } from '../../hooks/useBackupStats';
import type { BackupIndex } from '../../hooks/useTimeline';
import type { CalendarEvent } from '../../types/calendar';
import type { TimelineEntry, TimelineFilters } from '../../types/timeline';
import {
  LinesIcon, CameraIcon, ContactIcon, PeopleIcon, CallIcon, NoteIcon, VoicemailIcon, GlobeIcon, ClockIcon,
  YearIcon, ChartIcon, ExportIcon, RecoverIcon, WhatsAppIcon, PodcastIcon, VoiceMemoIcon, CalendarIcon,
  FileIcon,
} from '../shared/Icons';
import { podcastsUnreadable } from '../../lib/podcasts';
import { voiceMemosListed, voiceMemosUnreadable } from '../../lib/voiceMemos';
import { calendarShown, calendarUnreadable } from '../../lib/calendar';
import { filesListed } from '../../lib/files';
import { notesListed } from '../../lib/notes';
import { couldntRead } from '../../lib/unreadable';
import type { MissingData } from '../../lib/missingData';

/** Every screen inside a backup. */
export type Tab =
  | 'home' | 'dashboard' | 'people'
  | 'timeline' | 'year' | 'messages' | 'whatsapp' | 'photos' | 'contacts' | 'calls' | 'notes' | 'voicemail'
  | 'podcasts' | 'voice_memos' | 'calendar' | 'files' | 'browser_history' | 'record_recovery' | 'export';

export type Icon = typeof LinesIcon;

export interface Section {
  id: Tab;
  label: string;
  icon: Icon;
  /** The overview number that says whether the backup has this kind of data. */
  count?: (o: BackupStatsOverview) => number;
  /** Whether to show the section, when that isn't just count > 0. */
  shown?: (o: BackupStatsOverview) => boolean;
}

export const DETAILS: Section = { id: 'dashboard', label: 'Backup details', icon: ChartIcon };
export const TIMELINE: Section = { id: 'timeline', label: 'Timeline', icon: ClockIcon };
export const YEAR: Section = { id: 'year', label: 'Year', icon: YearIcon };
export const RECOVER: Section = { id: 'record_recovery', label: 'Recover deleted', icon: RecoverIcon };
export const SAVE: Section = { id: 'export', label: 'Save to computer', icon: ExportIcon };
export const PEOPLE: Section = {
  id: 'people', label: 'People', icon: PeopleIcon,
  count: o => o.total_messages + (o.total_whatsapp_messages ?? 0) + o.total_calls + o.total_voicemails,
};

/**
 * WhatsApp is in the backup but couldn't be read (damaged, or a version the
 * engine doesn't know). Its section still shows, with no number, so the
 * screen can say why and offer a report, rather than looking like there's no WhatsApp.
 */
export function whatsappUnreadable(o: BackupStatsOverview | null | undefined): boolean {
  return o?.whatsapp_status === 'error' || o?.whatsapp_status === 'unsupported_format';
}

/**
 * WhatsApp is on the iPhone, but its chats aren't in the backup (WhatsApp's own
 * end-to-end encrypted chat backup keeps them out). Its section shows, with no
 * number, so the screen can say why instead of looking like there's no WhatsApp.
 */
export function whatsappChatsLeftOut(o: BackupStatsOverview | null | undefined): boolean {
  return o?.whatsapp_status === 'chats_left_out';
}

/** Podcasts in the backup that couldn't be read: shown with no number, like WhatsApp. */
export { podcastsUnreadable };

/** Voice Memos or Calendar in the backup that couldn't be read: shown with no number, like Podcasts. */
export { voiceMemosUnreadable, calendarUnreadable };

/** The kinds of data, in the order the home page lists them. */
export const DATA_SECTIONS: Section[] = [
  { id: 'messages', label: 'Messages', icon: LinesIcon, count: o => o.total_messages },
  {
    id: 'whatsapp', label: 'WhatsApp', icon: WhatsAppIcon, count: o => o.total_whatsapp_messages ?? 0,
    shown: o => (o.total_whatsapp_messages ?? 0) > 0 || whatsappUnreadable(o) || whatsappChatsLeftOut(o),
  },
  { id: 'photos', label: 'Photos', icon: CameraIcon, count: o => o.photos_in_backup },
  PEOPLE,
  { id: 'contacts', label: 'Address book', icon: ContactIcon, count: o => o.total_contacts },
  { id: 'calls', label: 'Calls', icon: CallIcon, count: o => o.total_calls },
  {
    // The count leaves out Recently Deleted, but notes there alone still show the section
    id: 'notes', label: 'Notes', icon: NoteIcon, count: o => o.total_notes,
    shown: o => notesListed(o) > 0,
  },
  { id: 'voicemail', label: 'Voicemail', icon: VoicemailIcon, count: o => o.total_voicemails },
  {
    id: 'podcasts', label: 'Podcasts', icon: PodcastIcon, count: o => o.total_podcasts ?? 0,
    shown: o => (o.total_podcasts ?? 0) > 0 || podcastsUnreadable(o),
  },
  {
    // The count leaves out Recently Deleted, but recordings there alone still show the section
    id: 'voice_memos', label: 'Voice Memos', icon: VoiceMemoIcon, count: o => o.total_voice_memos ?? 0,
    shown: o => voiceMemosListed(o) > 0 || voiceMemosUnreadable(o),
  },
  {
    // The count is the person's own events; holidays and subscriptions alone still show the section
    id: 'calendar', label: 'Calendar', icon: CalendarIcon, count: o => o.total_calendar_events ?? 0,
    shown: o => calendarShown(o),
  },
  {
    // The count leaves out Recently Deleted, but files there alone still show the section
    id: 'files', label: 'Files', icon: FileIcon, count: o => o.total_files ?? 0,
    shown: o => filesListed(o) > 0,
  },
  { id: 'browser_history', label: 'Web history', icon: GlobeIcon, count: o => o.total_web_visits ?? 0 },
];

export function sectionFor(tab: Tab): Section | undefined {
  return [DETAILS, TIMELINE, YEAR, RECOVER, SAVE, ...DATA_SECTIONS].find(s => s.id === tab);
}

/** How the top search box reads on a screen it filters in place. */
export interface Scope {
  /** What the empty box says. */
  placeholder: string;
  /** What the screen's list holds, as its count line says it: "Showing only page visits that match …" */
  items: string;
}

/**
 * Screens the top search box filters in place, and what it says there.
 * Everywhere else (home, Photos, Year, Save) it searches the whole backup.
 */
export const SCOPED: Partial<Record<Tab, Scope>> = {
  people: { placeholder: 'Search people', items: 'people' },
  contacts: { placeholder: 'Search the address book', items: 'cards' },
  messages: { placeholder: 'Search messages', items: 'conversations' },
  whatsapp: { placeholder: 'Search WhatsApp', items: 'WhatsApp chats' },
  calls: { placeholder: 'Search calls', items: 'calls' },
  notes: { placeholder: 'Search notes', items: 'notes' },
  voicemail: { placeholder: 'Search voicemail', items: 'voicemails' },
  podcasts: { placeholder: 'Search podcasts', items: 'podcasts' },
  voice_memos: { placeholder: 'Search voice memos', items: 'recordings' },
  calendar: { placeholder: 'Search calendar', items: 'events' },
  files: { placeholder: 'Search files', items: 'files' },
  browser_history: { placeholder: 'Search web history', items: 'page visits' },
  timeline: { placeholder: 'Search the timeline', items: 'events' },
  record_recovery: { placeholder: 'Search deleted messages', items: 'deleted messages' },
};

/** Whether a kind of data is in the backup and couldn't be read: 'all' of it, 'some', or null. */
export function unreadSection(overview: BackupStatsOverview | null, id: Tab): 'all' | 'some' | null {
  return overview && couldntRead(overview, id, sectionFor(id)?.count?.(overview) ?? 0);
}

/** The data sections this backup has. Until the overview numbers arrive, all of them. One that couldn't be read says so. */
export function availableData(overview: BackupStatsOverview | null): Section[] {
  return DATA_SECTIONS.filter(s => {
    if (!overview || unreadSection(overview, s.id)) return true;
    if (s.shown) return s.shown(overview);
    return !s.count || s.count(overview) > 0;
  });
}

/** Kinds of data a backup without them isn't missing anything of: most iPhones never use them. */
export const NEVER_MISSING: Tab[] = ['people', 'whatsapp', 'podcasts', 'voice_memos', 'files'];

/**
 * Lower-case names of the kinds of data the backup has none of, e.g. ["photos", "web history"].
 * WhatsApp isn't one: most iPhones don't have it, so a backup without it isn't missing anything.
 * Podcasts, Voice Memos and Files aren't either: many iPhones never use those apps. Calendar is, but
 * only when no calendar has an event (holidays alone still show the section).
 */
export function missingKinds(overview: BackupStatsOverview | null): string[] {
  if (!overview) return [];
  return DATA_SECTIONS
    .filter(s => !NEVER_MISSING.includes(s.id) && !unreadSection(overview, s.id) && s.count && (s.shown ? !s.shown(overview) : s.count(overview) === 0))
    .map(s => s.label.toLowerCase());
}

/** "photos, calls and notes" */
export function listOf(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** What Photos opens on, when not on every photo: a kind from its Show menu, or an album by its name there. */
export interface PhotosFirst {
  kind?: 'video' | 'live_photo' | 'screenshot';
  album?: 'Favorites' | 'Hidden';
}

/** Where to land when opening a screen from somewhere else. */
export interface OpenOptions {
  /** Timeline filters to start from, e.g. one day or a search. */
  timeline?: Partial<TimelineFilters>;
  /** Messages: the conversation to open (an sms.db chat). */
  chatId?: number;
  /** WhatsApp: the chat to open (a ChatStorage chat; its ids overlap sms.db's, so never in chatId). */
  waChatId?: number;
  /** The record to show: the message, note, call, voicemail, photo or web visit a search found. */
  select?: TimelineEntry;
  /** People: who to open, by phone number or email. */
  person?: string;
  /** People: the dates to start their page on, e.g. a day opened from Year. */
  days?: { from: string; to: string };
  /** Photos: one kind of photo, or the Favorites or Hidden album, to show first. */
  photos?: PhotosFirst;
  /** Photos: the album to open, by its id in list_albums. */
  albumId?: string;
  /** Calendar: the event to show. */
  event?: CalendarEvent;
  /** The backup's main page: what isn't in the backup, further down on it. */
  leftOut?: boolean;
  /** Address book: the card to show. */
  contactId?: number;
  /** Keep what's in the search box, so the screen opens filtered to it. */
  keepQuery?: boolean;
}

/** What the explore shell gives the screens it draws. */
export interface ExploreContext {
  udid: string;
  session: RecentSession | null;
  stats: BackupStats | null;
  overview: BackupStatsOverview | null;
  /** Every record in the backup, read once and shared. */
  index: BackupIndex;
  /** The data sections this backup has. */
  data: Section[];
  missing: string[];
  activeTab: Tab;
  openTab: (tab: Tab, opts?: OpenOptions) => void;
  onBack: () => void;
  openSettings: () => void;
  /** The backup stopped partway (python/backup_status.py). */
  unfinished: boolean;
  /** What it knows of but doesn't have (python/missing_data.py); null until it's known, or when the backup itself is incomplete. */
  notInBackup: MissingData | null;
  onNewBackup?: () => void;
}
