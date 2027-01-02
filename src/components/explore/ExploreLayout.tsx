import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { sidecarCall } from '../../lib/ipc';
import type { RecentSession } from '../../lib/appState';
import { ArrowLeftIcon } from '../shared/Icons';
import SettingsDialog from '../shared/SettingsDialog';
import { useNicknames } from '../../hooks/useNicknames';
import { useBackupStats } from '../../hooks/useBackupStats';
import { BackupDaysProvider } from '../../hooks/useBackupDays';
import { useBackupIndex, useTimeline } from '../../hooks/useTimeline';
import { useScreenHeading } from '../../hooks/useScreenHeading';
import BackupDashboard from './BackupDashboard';
import MessageExplorer from './MessageExplorer';
import WhatsAppExplorer from './WhatsAppExplorer';
import PhotoExplorer from './PhotoExplorer';
import PhotosShowing from './PhotosShowing';
import ContactExplorer from './ContactExplorer';
import CallExplorer from './CallExplorer';
import NoteExplorer from './NoteExplorer';
import VoicemailExplorer from './VoicemailExplorer';
import PodcastExplorer from './PodcastExplorer';
import VoiceMemoExplorer from './VoiceMemoExplorer';
import FilesExplorer from './FilesExplorer';
import CalendarExplorer from './CalendarExplorer';
import BrowserHistoryExplorer from './BrowserHistoryExplorer';
import RecordRecoveryView from './RecordRecoveryView';
import ExportPanel from './ExportPanel';
import TimelineView from '../timeline/TimelineView';
import YearView, { DEFAULT_YEAR_SELECTION, YearSelection } from '../year/YearView';
import PeopleView from '../people/PeopleView';
import SearchBox from '../search/SearchBox';
import SearchResults from '../search/SearchResults';
import GoodToKnow, { goToBackup } from '../search/GoodToKnow';
import { DEFAULT_FILTERS, type TimelineEntry } from '../../types/timeline';
import type { FeedbackArea } from '../../lib/feedback';
import { useFeedback } from '../shared/Feedback';
import TitleBar from './TitleBar';
import HomeCrumb from './HomeCrumb';
import BackupHome from './BackupHome';
import BackupBanner from './BackupBanner';
import { answerOn } from '../../lib/goTo';
import { UNFINISHED_MESSAGE } from '../../lib/foundBackups';
import AskPanel, { type AskItems } from '../ask/AskPanel';
import { askApi } from '../../lib/ask';
import { missingFilesMessage, type BackupFilesCheck } from '../../lib/backupFiles';
import type { MissingData } from '../../lib/missingData';
import {
  availableData, missingKinds, sectionFor, SCOPED,
  type ExploreContext, type OpenOptions, type Tab,
} from './sections';

interface Props {
  udid: string;
  session: RecentSession | null;
  onBack: () => void;
  /** The backup stopped partway: say so above every screen, and offer a new backup. */
  unfinished?: boolean;
  onNewBackup?: () => void;
}

const FEEDBACK_AREAS = new Set<string>([
  'dashboard', 'people', 'timeline', 'year', 'messages', 'whatsapp', 'photos', 'contacts', 'calls', 'notes', 'voicemail',
  'podcasts', 'voice_memos', 'calendar', 'files', 'browser_history', 'record_recovery', 'export',
]);

/** The WhatsApp message a search result names ("whatsapp:<id>"), or null. */
function whatsappMessageId(select: OpenOptions['select']): number | null {
  if (select?.type !== 'whatsapp') return null;
  const id = Number(select.id.slice('whatsapp:'.length));
  return Number.isFinite(id) ? id : null;
}

/**
 * Everything inside an open backup: a home page of tiles, one screen per kind of
 * data, and one search box at the top. On a screen that has a list, the box
 * filters that list in place; elsewhere it searches the whole backup.
 */
export default function ExploreLayout({ udid, session, onBack, unfinished = false, onNewBackup }: Props) {
  // Ask, in builds that carry it: a panel beside the screens. It opens by itself, quietly (it starts and
  // sends nothing until it's used), until someone closes it; after that, only from the title bar.
  const nickname = useNicknames();
  const ask = askApi();
  const [canAsk, setCanAsk] = useState(false);
  const [askOpen, setAskOpen] = useState<false | 'quiet' | 'asked for'>(false);
  const [askUsed, setAskUsed] = useState(false);
  useEffect(() => {
    let live = true;
    ask?.available().then(async ok => {
      const open = !!ok && await ask.panelOpen();
      if (!live) return;
      setCanAsk(!!ok);
      if (open) setAskOpen(cur => cur || 'quiet');
    }).catch(() => {});
    return () => { live = false; };
  }, [ask]);
  const showAskPanel = (open: boolean) => {
    setAskOpen(open ? 'asked for' : false);
    if (!open) setAskUsed(false);
    ask?.setPanelOpen(open).catch(() => {});
  };
  const [activeTab, setActiveTab] = useState<Tab>('home');
  // What the active screen opens on: a day, a conversation, the record a search found
  const [target, setTarget] = useState<OpenOptions>({});
  // Kept here so coming back from a day finds the same year, types and person.
  const [yearSelection, setYearSelection] = useState<YearSelection>(DEFAULT_YEAR_SELECTION);
  const { openFeedback } = useFeedback();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const backupStats = useBackupStats(udid);
  const overview = backupStats.stats?.overview ?? null;

  // Every record, read once for search, People and the Timeline
  const index = useBackupIndex(udid);

  // ── The search box ──────────────────────────────────────────────────────
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  // The "in Notes" tag was removed: search the whole backup from this screen
  const [everywhere, setEverywhere] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsKey = useRef<((e: React.KeyboardEvent<HTMLInputElement>) => void) | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);

  const scope = everywhere ? undefined : SCOPED[activeTab];
  // The tag names the screen the same way the breadcrumb beside it does
  const scopeLabel = scope ? sectionFor(activeTab)?.label ?? null : null;
  const searchingAll = query !== '' && !scopeLabel;
  const screenQuery = scopeLabel ? query : '';

  function changeText(next: string) {
    // Clearing the box after searching everywhere brings the screen's tag back
    if (next === '' && everywhere) setEverywhere(false);
    setText(next);
    if (next === '') setQuery('');
  }

  const openTab = useCallback((tab: Tab, opts: OpenOptions = {}) => {
    setTarget(opts);
    setActiveTab(tab);
    setEverywhere(false);
    if (!(opts.keepQuery && SCOPED[tab])) {
      setText('');
      setQuery('');
    }
  }, []);
  const goHome = useCallback(() => openTab('home'), [openTab]);
  const screenRef = useRef<HTMLDivElement>(null);
  useScreenHeading(screenRef, [activeTab, target, searchingAll]);
  // The main page, opened on what isn't in the backup (MissingDataCard), which is further down it
  useEffect(() => {
    if (activeTab === 'home' && target.leftOut) document.querySelector('[data-missing-data]')?.scrollIntoView({ block: 'center' });
  }, [activeTab, target]);
  // For the activity log: which screen of the backup is showing (the tab ids are the log's own).
  useEffect(() => { window.openextract?.activity?.screen(activeTab); }, [activeTab]);
  // A message in the Timeline opens in its own thread, at that message (kept the same between renders, so cards don't redraw)
  const openMessageAt = useCallback((entry: TimelineEntry) => openTab('messages', { select: entry }), [openTab]);
  const openWhatsAppAt = useCallback((entry: TimelineEntry) => openTab('whatsapp', { select: entry }), [openTab]);
  const openPersonAt = useCallback((person?: string) => openTab('people', person ? { person } : {}), [openTab]);
  // The items Ask's answers cite, found in the index by the ids the Timeline uses (only once Ask is used).
  const askRecords = useMemo(() => (askUsed ? new Map(index.entries.map(e => [e.id, e])) : null), [askUsed, index.entries]);
  const askItems = useMemo<AskItems | null>(() => (askRecords ? {
    udid,
    find: (key: string) => askRecords.get(key) ?? null,
    reading: index.loading,
    onOpenMessage: openMessageAt,
    onOpenWhatsApp: openWhatsAppAt,
    openTab,
  } : null), [askRecords, udid, index.loading, openMessageAt, openWhatsAppAt, openTab]);

  // Cmd+K (Ctrl+K) from anywhere
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The whole-backup results, filtered from the shared index
  const results = useTimeline(index);
  const { setFilters } = results;
  useEffect(() => {
    if (searchingAll) setFilters({ ...DEFAULT_FILTERS, types: new Set(DEFAULT_FILTERS.types), searchQuery: query });
  }, [searchingAll, query, setFilters]);

  useEffect(() => setYearSelection(DEFAULT_YEAR_SELECTION), [udid]);

  // Whether the backup's folder has every file it lists (OE-102). Asked once the backup is
  // open, so opening doesn't wait for it to read the whole folder.
  const [filesCheck, setFilesCheck] = useState<BackupFilesCheck | null>(null);
  useEffect(() => {
    setFilesCheck(null);
    let current = true;
    sidecarCall<BackupFilesCheck>('check_backup_files', { udid })
      .then(result => { if (current) setFilesCheck(result); })
      .catch(() => {});
    return () => { current = false; };
  }, [udid]);
  // A backup that didn't finish is missing files too; its own message says why.
  const bannerMessage = unfinished ? UNFINISHED_MESSAGE : missingFilesMessage(filesCheck);

  // What the backup knows of but doesn't have, with how to get it (python/missing_data.py). Not for a
  // backup that lost files of its own: the banner is about those, and these steps wouldn't help.
  const [missingData, setMissingData] = useState<MissingData | null>(null);
  useEffect(() => {
    setMissingData(null);
    let current = true;
    sidecarCall<MissingData>('check_missing', { udid })
      .then(result => { if (current) setMissingData(result); })
      .catch(() => {});
    return () => { current = false; };
  }, [udid]);
  const notInBackup = bannerMessage ? null : missingData;

  const ctx: ExploreContext = {
    udid,
    session,
    stats: backupStats.stats,
    overview,
    index,
    data: availableData(overview),
    missing: missingKinds(overview),
    activeTab,
    openTab,
    onBack,
    openSettings: () => setSettingsOpen(true),
    unfinished,
    notInBackup,
    onNewBackup,
  };

  // "Delete" typed on a screen filters its list, and used to find nothing and say nothing of why
  const answer = scopeLabel && query ? answerOn(activeTab, query, goToBackup(ctx)) : null;

  // A screen opened from a search result remounts on the new record
  const select = target.select;
  const selectKey = select?.id ?? '';

  function renderSection(tab: Tab) {
    switch (tab) {
      case 'home':
        return <BackupHome ctx={ctx} />;
      case 'dashboard':
        return <BackupDashboard udid={udid} {...backupStats} onNavigate={t => openTab(t as Tab)} />;
      case 'people':
        return (
          <PeopleView
            key={`${target.person ?? ''}|${target.days?.from ?? ''}|${target.days?.to ?? ''}`}
            ctx={ctx}
            query={screenQuery}
            person={target.person}
            days={target.days}
          />
        );
      case 'timeline':
        return (
          <TimelineView
            key={target.timeline ? JSON.stringify({ ...target.timeline, types: [...(target.timeline.types ?? [])] }) : 'everything'}
            udid={udid}
            index={index}
            startingFilters={target.timeline}
            query={screenQuery}
            onOpenPerson={openPersonAt}
            onOpenWhatsApp={openWhatsAppAt}
            onOpenMessage={openMessageAt}
          />
        );
      case 'year':
        return (
          <YearView
            udid={udid}
            selection={yearSelection}
            onSelectionChange={setYearSelection}
            onOpenDay={filters => filters.contactIdentifier
              // Someone picked: that day on their page in People, where everything with one person is
              ? openTab('people', { person: filters.contactIdentifier, days: { from: filters.dateFrom ?? '', to: filters.dateTo ?? '' } })
              : openTab('timeline', { timeline: filters })}
          />
        );
      case 'messages':
        return (
          <MessageExplorer
            key={`chat-${target.chatId ?? select?.message?.chatId ?? ''}-${selectKey}`}
            udid={udid}
            index={index}
            query={screenQuery}
            openChatId={target.chatId ?? select?.message?.chatId ?? null}
            openMessageId={select?.type === 'message' ? Number(select.id.slice('message:'.length)) : null}
            onOpenPerson={openPersonAt}
          />
        );
      case 'whatsapp':
        // WhatsApp's chat and message ids are its own (they overlap sms.db's): never chatId or 'message:'
        return (
          <WhatsAppExplorer
            key={`wa-${target.waChatId ?? select?.whatsapp?.chatId ?? ''}-${selectKey}`}
            udid={udid}
            index={index}
            query={screenQuery}
            openChatId={target.waChatId ?? (select?.type === 'whatsapp' ? select.whatsapp?.chatId : undefined) ?? null}
            openMessageId={whatsappMessageId(select)}
          />
        );
      case 'photos':
        return (
          <PhotosShowing first={target.photos}>
            <PhotoExplorer key={target.albumId ?? selectKey} udid={udid} albumId={target.albumId} open={select?.type === 'photo' ? select : undefined} />
          </PhotosShowing>
        );
      case 'contacts':
        return (
          <ContactExplorer
            key={target.contactId ?? ''}
            ctx={ctx}
            query={screenQuery}
            openContactId={target.contactId}
          />
        );
      case 'calls':
        return <CallExplorer key={selectKey} udid={udid} query={screenQuery} selectId={select?.type === 'call' ? select.id : undefined} />;
      case 'notes':
        return (
          <NoteExplorer
            key={`note-${select?.note?.noteId ?? ''}`}
            udid={udid}
            query={screenQuery}
            openNoteId={select?.note?.noteId ?? null}
          />
        );
      case 'voicemail':
        return (
          <VoicemailExplorer
            key={selectKey}
            udid={udid}
            query={screenQuery}
            selectId={select?.type === 'voicemail' ? select.id : undefined}
            backupDate={overview?.last_backup || null}
            missing={notInBackup?.voicemail}
          />
        );
      case 'podcasts':
        return <PodcastExplorer udid={udid} query={screenQuery} />;
      case 'voice_memos':
        return <VoiceMemoExplorer udid={udid} query={screenQuery} />;
      case 'files':
        return <FilesExplorer udid={udid} query={screenQuery} />;
      case 'calendar':
        return <CalendarExplorer key={target.event?.id ?? ''} udid={udid} query={screenQuery} found={target.event} />;
      case 'browser_history':
        return (
          <BrowserHistoryExplorer
            key={selectKey}
            udid={udid}
            query={screenQuery}
            selectId={select?.type === 'browser' ? select.id : undefined}
          />
        );
      case 'record_recovery':
        return <RecordRecoveryView udid={udid} query={screenQuery} whatsapp={ctx.data.some(s => s.id === 'whatsapp')} />;
      case 'export':
        return <ExportPanel udid={udid} overview={overview} notInBackup={notInBackup} onNewBackup={onNewBackup} />;
    }
  }

  const atHome = activeTab === 'home' && !searchingAll;
  const section = sectionFor(activeTab);
  const deviceName = nickname(udid) ?? overview?.device_name ?? session?.name ?? 'This backup';

  const left = atHome ? (
    <button
      onClick={onBack}
      title="Close this backup and go back to your backups"
      className="hearth-ghost-btn !px-3 !py-1.5"
    >
      <ArrowLeftIcon size={18} />
      All backups
    </button>
  ) : (
    <HomeCrumb onHome={goHome} homeName={deviceName} current={searchingAll ? 'Search results' : section?.label} />
  );

  const area = searchingAll ? 'search' : FEEDBACK_AREAS.has(activeTab) ? activeTab : 'general';

  return (
    <div className="h-screen flex flex-col bg-base">
      <TitleBar
        left={left}
        center={
          <SearchBox
            inputRef={inputRef}
            text={text}
            onText={changeText}
            scope={scopeLabel}
            onClearScope={() => setEverywhere(true)}
            placeholder={scope ? scope.placeholder : 'Search messages, WhatsApp, notes, calls, voicemail, people…'}
            // Not while the results are still those of the words before
            onKey={e => searchingAll && text.trim() === query && resultsKey.current?.(e)}
          />
        }
        onLogo={goHome}
        onHelp={() => openFeedback({ area: area as FeedbackArea })}
        onSettings={() => setSettingsOpen(true)}
        onAsk={canAsk && ask ? () => showAskPanel(!askOpen) : undefined}
        askOpen={!!askOpen}
      />
      {bannerMessage && <BackupBanner key={udid} message={bannerMessage} onNewBackup={onNewBackup} />}
      {scope && query && (
        <div className="flex-shrink-0 px-6 py-2 border-b border-rule bg-accent-wash flex items-center gap-3 text-sm">
          <span className="text-text-secondary">
            Showing only {scope.items} that match <span className="font-medium text-text-primary">“{query}”</span>
          </span>
          <button onClick={() => setEverywhere(true)} className="text-accent font-medium hover:underline">
            Search all of {deviceName} →
          </button>
        </div>
      )}
      {answer && (
        <div data-answer={answer.id} role="status" className="flex-shrink-0 px-6 py-3 border-b border-rule">
          <GoodToKnow answer={answer} onOpen={({ tab, opts }) => (tab === 'settings' ? setSettingsOpen(true) : tab && openTab(tab, opts))} />
        </div>
      )}
      <div className="flex-1 flex min-h-0">
        <div ref={screenRef} className="flex-1 overflow-hidden min-w-0">
          <BackupDaysProvider udid={udid} ready={overview !== null}>
            {searchingAll
              ? <SearchResults ctx={ctx} timeline={results} query={query} keyRef={resultsKey} />
              : renderSection(activeTab)}
          </BackupDaysProvider>
        </div>
        {askOpen && canAsk && ask && (
          <AskPanel key={udid} api={ask} udid={udid} backupDir={session?.backupDir} deviceName={deviceName}
            hasCalendar={(overview?.total_calendar_events ?? 0) > 0}
            quiet={askOpen === 'quiet'} onStart={() => setAskUsed(true)}
            items={askItems} onClose={() => showAskPanel(false)} />
        )}
      </div>
      {settingsOpen && <SettingsDialog onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
