import { useCallback, useMemo, useState } from 'react';
import { nameBesideNickname } from '../../lib/nicknames';
import { useNicknames } from '../../hooks/useNicknames';
import NicknameDialog from '../shared/NicknameDialog';
import MissingDataCard from './MissingDataCard';
import { SaveEverythingButton } from './SaveEverything';
import AskAiNote from '../ai/AskAiNote';
import {
  ChartIcon, ChevronRightIcon, ClockIcon, YearIcon, ExportIcon, FolderIcon, NoteIcon, RecoverIcon, VoicemailIcon,
} from '../shared/Icons';
import { peopleIn } from '../people/gather';
import type { BackupIndex } from '../../hooks/useTimeline';
import { plural } from '../../lib/saveData';
import { photosHomeLine } from '../../lib/photoCounts';
import { podcastsHomeLine } from '../../lib/podcasts';
import { voiceMemosHomeLine } from '../../lib/voiceMemos';
import { filesHomeLine } from '../../lib/files';
import { notesHomeLine } from '../../lib/notes';
import { calendarHomeLine } from '../../lib/calendar';
import { COULDNT_READ, someUnread } from '../../lib/unreadable';
import {
  DATA_SECTIONS, NEVER_MISSING, calendarUnreadable, podcastsUnreadable, unreadSection, voiceMemosUnreadable, whatsappChatsLeftOut,
  whatsappUnreadable,
  type ExploreContext, type Icon, type Tab,
} from './sections';

function monthYear(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

function range(from: string | null | undefined, to: string | null | undefined): string {
  const a = monthYear(from), b = monthYear(to);
  return a && b ? (a === b ? a : `${a} – ${b}`) : a || b;
}

// "About 4 min", "45 s"
function spoken(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m >= 1 ? `About ${m} min` : `${Math.round(seconds)} s`;
}

interface Tile {
  tab: Tab;
  icon: Icon;
  label: string;
  value?: number;
  line: string;
}

/**
 * The People tile's line: what a person's page there holds. It names no kinds:
 * messages, WhatsApp, calls, voicemail, photos and shared notes don't fit on the tile.
 */
export const PEOPLE_LINE = 'Everything with each person';

/**
 * The People tile's number, or undefined until it's the final one. People are
 * gathered from the chats, calls and voicemail and joined up by the address
 * book, so while the list of any of those is still to come the count can go down as well
 * as up: a card, or another chat, can show that two of them are one person (a
 * WhatsApp number on someone's card). The tile waits for all of them rather than
 * show a number it would take back. A kind that failed to load counts as read.
 */
export function peopleTileCount(index: Pick<BackupIndex, 'entries' | 'addressBook' | 'unread' | 'loadingTypes'>): number | undefined {
  return peopleIn(index)?.filter(p => !p.isGroup).length || undefined;
}

/**
 * The way into a backup: one large tile per kind of data with what's in it,
 * quiet tiles for what the backup lacks, the jobs people come to do, and the tools.
 */
export default function BackupHome({ ctx }: { ctx: ExploreContext }) {
  const { overview, stats } = ctx;
  const has = (tab: Tab) => ctx.data.some(s => s.id === tab);
  // In the backup, and read
  const reads = (tab: Tab) => has(tab) && unreadSection(overview, tab) !== 'all';
  const ownName = overview?.device_name ?? ctx.session?.name;
  const nickname = useNicknames()(ctx.udid);
  const [naming, setNaming] = useState(false);
  const closeNaming = useCallback(() => setNaming(false), []);
  const peopleCount = useMemo(() => peopleTileCount(ctx.index), [ctx.index]);

  const lines: Partial<Record<Tab, string>> = stats ? {
    messages: range(stats.messages.first_message_date, stats.messages.last_message_date),
    photos: photosHomeLine(stats.photos.by_kind) ?? range(stats.photos.earliest_date, stats.photos.latest_date),
    people: PEOPLE_LINE,
    contacts: 'Saved names, numbers and emails',
    // Those, in a backup that isn't encrypted: their length is the voicemail's
    calls: overview?.call_history_left_out ? 'Ones that left a voicemail' : stats.calls.total_duration_seconds > 0 ? `${spoken(stats.calls.total_duration_seconds)} of talking` : 'Who called, and when',
    notes: notesHomeLine(stats.overview, stats.notes.avg_length_chars),
    voicemail: stats.voicemails.total_duration_seconds > 0 ? `${spoken(stats.voicemails.total_duration_seconds)} of audio` : 'Messages people left',
    browser_history: 'Pages visited in Safari and Firefox',
  } : {};
  // WhatsApp's line comes from the overview: how many chats, or that it couldn't be read
  if (overview) {
    lines.whatsapp = overview.whatsapp_status === 'unsupported_format'
      ? "This WhatsApp version can't be read yet"
      : overview.whatsapp_status === 'error'
        ? "Couldn't be read: open it to see why"
        : whatsappChatsLeftOut(overview)
          ? 'Its chats aren\'t in this backup'
          : overview.total_whatsapp_chats ? plural(overview.total_whatsapp_chats, 'chat') : 'Chats, groups and calls';
    // Podcasts' too: the shows followed, or that it couldn't be read
    lines.podcasts = podcastsHomeLine(overview);
    // And Voice Memos' and Calendar's: how much there is, or that it couldn't be read
    lines.voice_memos = voiceMemosHomeLine(overview);
    lines.calendar = calendarHomeLine(overview);
    lines.files = filesHomeLine(overview);
  }
  // Said on the tile too: the card with the steps is further down (MissingDataCard)
  for (const { id } of ctx.data) {
    const unread = unreadSection(overview, id);
    if (unread) lines[id] = unread === 'all' ? COULDNT_READ : someUnread(id);
  }
  const leftOut = ctx.notInBackup?.voicemail?.calls.length ?? 0;
  if (leftOut > 0) lines.voicemail = leftOut === 1 ? "1 more isn't in this backup" : `${leftOut.toLocaleString()} more aren't in this backup`;

  const tiles: Tile[] = [
    ...ctx.data.map(s => ({
      tab: s.id, icon: s.icon, label: s.label,
      value: s.id === 'people' ? peopleCount
        // Not known, so no number, and never 0
        : unreadSection(overview, s.id) === 'all' ? undefined
        // An unreadable WhatsApp, or one whose chats aren't in the backup, has no number to show, only why
        : s.id === 'whatsapp' && (whatsappUnreadable(overview) || whatsappChatsLeftOut(overview)) ? undefined
        : s.id === 'podcasts' && podcastsUnreadable(overview) ? undefined
        // Unreadable, or only recordings in Recently Deleted: no number of them to show
        : s.id === 'voice_memos' && (voiceMemosUnreadable(overview) || !overview?.total_voice_memos) ? undefined
        // Only files or notes in Recently Deleted: likewise
        : s.id === 'files' && !overview?.total_files ? undefined
        : s.id === 'notes' && !overview?.total_notes ? undefined
        // Unreadable, or only holidays and subscriptions: no number of the person's own events to show
        : s.id === 'calendar' && (calendarUnreadable(overview) || !overview?.total_calendar_events) ? undefined
        : s.count && overview ? s.count(overview) : undefined,
      line: lines[s.id] ?? '',
    })),
    { tab: 'timeline', icon: ClockIcon, label: 'Timeline', line: 'Every event, newest first' },
    { tab: 'year', icon: YearIcon, label: 'Year', line: 'A year at a glance, day by day' },
  ];

  const why = (tab: Tab): string => {
    switch (tab) {
      case 'photos': return (overview?.photos_missing_from_folder ?? 0) > 0
        ? "Their files are missing from the backup's folder"
        : 'They may be only in iCloud';
      case 'calls': return overview && !overview.encrypted ? 'Only in encrypted backups' : 'None in this backup';
      case 'voicemail': return leftOut > 0
        ? `${plural(leftOut, 'call')} left one: see below`
        : 'Needs Visual Voicemail from the carrier';
      case 'calendar': return "No events in this iPhone's calendars";
      case 'browser_history': return overview && !overview.encrypted ? 'Only in encrypted backups' : 'No Safari or Firefox history found';
      default: return '';
    }
  };
  // WhatsApp, Podcasts and Voice Memos aren't listed as missing: many iPhones don't use them, so a backup without them lacks nothing
  const missing = overview
    ? DATA_SECTIONS.filter(s => !NEVER_MISSING.includes(s.id) && !has(s.id))
    : [];

  const tasks: { icon: Icon; label: string; tab: Tab }[] = [
    ...(reads('messages') ? [{ icon: ExportIcon, label: 'Save a conversation as a PDF', tab: 'messages' as Tab }] : []),
    ...(reads('voicemail') ? [{ icon: VoicemailIcon, label: 'Save every voicemail', tab: 'voicemail' as Tab }] : []),
    ...(has('photos') ? [{ icon: FolderIcon, label: 'Copy all photos to this computer', tab: 'photos' as Tab }] : []),
    ...(reads('notes') ? [{ icon: NoteIcon, label: 'Read and save your notes', tab: 'notes' as Tab }] : []),
  ].slice(0, 4);

  const tools: { icon: Icon; label: string; line: string; tab: Tab }[] = [
    ...(reads('messages') ? [{ icon: RecoverIcon, label: 'Recover deleted messages', line: 'Find messages deleted from the phone', tab: 'record_recovery' as Tab }] : []),
    { icon: ExportIcon, label: 'Save to this computer', line: 'Copy any kind of data out of the backup', tab: 'export' },
    { icon: ChartIcon, label: 'Backup details', line: 'Busiest days, top conversations, sizes', tab: 'dashboard' },
  ];

  const backedUp = overview?.last_backup
    ? new Date(overview.last_backup).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
    : null;
  const history = stats ? range(stats.messages.first_message_date, stats.messages.last_message_date) : '';

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-6xl mx-auto px-8 py-8 flex flex-col gap-6">
        <div>
          <div className="flex items-baseline gap-3 flex-wrap">
            <h1 className="text-4xl text-text-primary break-words min-w-0">{nickname ?? ownName}</h1>
            {ownName && (
              <button type="button" onClick={() => setNaming(true)} className="text-sm text-accent hover:underline">
                {nickname ? 'Change nickname' : 'Give it a nickname'}
              </button>
            )}
            <SaveEverythingButton udid={ctx.udid} notInBackup={ctx.notInBackup} onNewBackup={ctx.onNewBackup} className="ml-auto self-center flex-shrink-0" />
          </div>
          {naming && ownName && (
            <NicknameDialog udid={ctx.udid} ownName={ownName} nickname={nickname} onClose={closeNaming} />
          )}
          <p className="text-base text-text-secondary mt-2">
            {[nameBesideNickname(nickname, ownName), backedUp && (ctx.unfinished ? `Backup started ${backedUp} and didn't finish` : `Backed up ${backedUp}`), overview?.ios_version && `iOS ${overview.ios_version}`, history && `history from ${history}`]
              .filter(Boolean).join(' · ')}
          </p>
        </div>

        <AskAiNote />

        <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))' }}>
          {tiles.map(t => {
            const I = t.icon;
            return (
              <button
                key={t.tab}
                onClick={() => ctx.openTab(t.tab)}
                aria-label={t.value != null ? `${t.label}, ${t.value.toLocaleString()}` : t.label}
                className="hearth-card p-5 flex items-center gap-4 text-left hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] transition-colors min-h-[124px]"
              >
                <span className="w-14 h-14 rounded-2xl bg-accent-wash flex items-center justify-center flex-shrink-0">
                  <I size={30} className="text-accent" />
                </span>
                <span className="flex flex-col min-w-0">
                  {t.value != null && (
                    <span className="text-3xl text-text-primary tabular-nums leading-none mb-1" style={{ fontFamily: 'Fraunces, serif', fontWeight: 500 }}>
                      {t.value.toLocaleString()}
                    </span>
                  )}
                  <span className="text-base font-semibold text-text-primary">{t.label}</span>
                  {t.line && <span className="text-sm text-text-secondary line-clamp-2">{t.line}</span>}
                </span>
              </button>
            );
          })}
          {missing.map(s => {
            const I = s.icon;
            return (
              <div
                key={s.id}
                className="rounded-xl border border-dashed border-border-strong p-5 flex items-center gap-4 min-h-[124px]"
              >
                <span className="w-14 h-14 rounded-2xl bg-sand flex items-center justify-center flex-shrink-0">
                  <I size={30} className="text-text-tertiary" />
                </span>
                <span className="flex flex-col min-w-0">
                  <span className="text-base font-semibold text-text-secondary">{s.label}</span>
                  <span className="text-sm text-text-tertiary">Not in this backup</span>
                  {why(s.id) && <span className="text-sm text-text-secondary">{why(s.id)}</span>}
                </span>
              </div>
            );
          })}
        </div>

        <MissingDataCard data={ctx.notInBackup} onNewBackup={ctx.onNewBackup} />

        {tasks.length > 0 && (
          <div className="flex flex-col gap-3">
            <h2 className="text-base font-semibold text-text-primary">Common tasks</h2>
            <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))' }}>
              {tasks.map(task => {
                const I = task.icon;
                return (
                  <button
                    key={task.label}
                    onClick={() => ctx.openTab(task.tab)}
                    className="hearth-card px-4 py-4 flex items-center gap-3 text-left text-[15px] font-medium text-text-primary hover:bg-[var(--bg-elevated)] transition-colors"
                  >
                    <I size={24} className="text-accent" />
                    {task.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex flex-col gap-3">
          <h2 className="text-base font-semibold text-text-primary">Tools</h2>
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))' }}>
            {tools.map(tool => {
              const I = tool.icon;
              return (
                <button
                  key={tool.tab}
                  onClick={() => ctx.openTab(tool.tab)}
                  className="hearth-card px-4 py-4 flex items-center gap-3 text-left hover:bg-[var(--bg-elevated)] transition-colors"
                >
                  <I size={24} className="text-accent flex-shrink-0" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-[15px] font-medium text-text-primary">{tool.label}</span>
                    <span className="block text-sm text-text-secondary">{tool.line}</span>
                  </span>
                  <ChevronRightIcon size={18} className="text-text-tertiary flex-shrink-0" />
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
