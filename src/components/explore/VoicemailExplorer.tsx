import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type Ref } from 'react';
import BenzAMRRecorder from 'benz-amr-recorder';
import { ChevronDown } from 'lucide-react';
import { exportFolder, sidecarCall } from '../../lib/ipc';
import { VoicemailIcon } from '../shared/Icons';
import OrganicLoader from '../shared/OrganicLoader';
import { formatDate } from '../../lib/dates';
import { displayName } from '../../lib/people';
import { ReportProblemButton } from '../shared/Feedback';
import PageHeader from '../shared/PageHeader';
import EmptyState from '../shared/EmptyState';
import SomeUnreadable from '../shared/SomeUnreadable';
import MissingFilesNote from '../shared/MissingFilesNote';
import MissedVoicemails from '../shared/MissedVoicemails';
import { VOICEMAIL_HOW_TO, missingVoicemails, voicemailLine, type MissingData } from '../../lib/missingData';
import PickCircle from '../shared/PickCircle';
import { SaveButtons, type SaveScope } from '../shared/SaveDialog';
import { clickPicks, pickedWords, usePicks } from '../../hooks/usePicks';
import { useGrowingList } from '../../hooks/useGrowingList';
import { useItemKeys } from '../../hooks/useItemKeys';
import { useSaveAction } from '../../hooks/useSaveAction';
import { useFoundRow } from '../../hooks/useFoundRow';
import { checkEngineResult, plural } from '../../lib/saveData';
import { added, matches } from '../../lib/search';
import { voicemailSaveDetail, type VoicemailSaveResult } from '../../lib/voicemailSave';
import { recordingsOnlyNote, voicemailWhen } from '../../lib/voicemailRow';
import Highlight from '../shared/Highlight';

/** The list the Phone app shows a voicemail in. */
type Folder = 'voicemail' | 'spam' | 'deleted';

/** A ROWID in the main voicemail store, or "<account folder>.<ROWID>" for a per-account one. */
type VoicemailId = number | string;

interface Voicemail {
  id: VoicemailId;
  phone_number: string;
  contact_name: string;
  date_received: string;
  duration: number;
  is_read: boolean;
  transcript: string;
  folder?: Folder;
  /** false when the backup has no recording of it; an older engine doesn't say. */
  has_recording?: boolean;
  /** A recording with no entry in the iPhone's own list (OE-389), and its file's date when it has no other. */
  recording_only?: boolean;
  file_date?: string;
}

interface AudioInfo {
  data: string;
  mime_type: string;
  voicemail_id: VoicemailId;
}

const FOLDERS: { id: Folder; label: string; note?: string }[] = [
  { id: 'voicemail', label: 'Voicemail' },
  { id: 'spam', label: 'Spam', note: 'Voicemails the iPhone put in Spam.' },
  { id: 'deleted', label: 'Deleted', note: 'Voicemails deleted on the iPhone that are still in this backup.' },
];

const folderOf = (vm: Voicemail): Folder => vm.folder ?? 'voicemail';

interface PlayerState {
  isPlaying: boolean;
  isLoaded: boolean;
  duration: number;
  currentTime: number;
  error: string | null;
}

interface Props {
  udid: string;
  /** What the top search box holds; the list shows only voicemail that matches. */
  query: string;
  /** The voicemail a search found, as a timeline id ("voicemail:7"): opened and scrolled to. */
  selectId?: string;
  /** When the backup was made (the overview's last_backup), said above the list. */
  backupDate?: string | null;
  /** Voicemails the backup knows of but doesn't have (python/missing_data.py). */
  missing?: MissingData['voicemail'];
}

function formatTime(seconds: number) {
  if (isNaN(seconds) || !isFinite(seconds)) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export default function VoicemailExplorer({ udid, query, selectId, backupDate, missing }: Props) {
  const [voicemails, setVoicemails] = useState<Voicemail[]>([]);
  const [loading, setLoading] = useState(false);
  const [folder, setFolder] = useState<Folder>('voicemail');
  const [expanded, setExpanded] = useState<VoicemailId | null>(null);
  const [audioCache, setAudioCache] = useState<Record<string, AudioInfo>>({});
  const [playerStates, setPlayerStates] = useState<Record<string, PlayerState>>({});
  const { busy, run } = useSaveAction('voicemail');
  const [error, setError] = useState<string | null>(null);
  const [emptyReason, setEmptyReason] = useState<string | null>(null);
  const [incomplete, setIncomplete] = useState<string | null>(null);

  const playersRef = useRef<Record<string, BenzAMRRecorder>>({});
  const timersRef = useRef<Record<string, number>>({});

  useEffect(() => {
    loadVoicemails();
  }, [udid]);

  // Cleanup all players on unmount
  useEffect(() => {
    return () => {
      Object.values(timersRef.current).forEach(t => window.clearInterval(t));
      Object.values(playersRef.current).forEach(p => { try { p.stop(); } catch {} });
    };
  }, []);

  async function loadVoicemails() {
    setLoading(true);
    setError(null);
    setEmptyReason(null);
    setIncomplete(null);
    try {
      const res = await window.openextract.call('list_voicemails', { udid, include_deleted: true });
      if (!res.success) {
        setVoicemails([]);
        setError(res.error || 'Failed to load voicemails');
      } else if (res.data) {
        const list: Voicemail[] = res.data.voicemails || [];
        setVoicemails(list);
        // How the backup keeps voicemail, as counts, for the activity log and a report about
        // Voicemail (OE-342/343). Nothing waits for it, and nothing on the screen shows it.
        void window.openextract.call('check_voicemail', { udid }).catch(() => {});
        setEmptyReason(res.data.empty_reason ?? null);
        setIncomplete(res.data.incomplete ?? null);
        if (res.data.error) setError(res.data.error);
        // Opened from a search: play-ready, with its transcript showing
        const found = list.find(vm => `voicemail:${vm.id}` === selectId);
        if (found) {
          setFolder(folderOf(found));
          toggleExpand(found.id);
        }
      }
    } finally {
      setLoading(false);
    }
  }

  async function initPlayer(id: VoicemailId, audio: AudioInfo) {
    try {
      const binStr = atob(audio.data);
      const bytes = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);

      const blob = new Blob([bytes], { type: audio.mime_type });
      const amr = new BenzAMRRecorder();
      await amr.initWithBlob(blob);

      playersRef.current[id] = amr;
      setPlayerStates(prev => ({
        ...prev,
        [id]: { isPlaying: false, isLoaded: true, duration: amr.getDuration(), currentTime: 0, error: null },
      }));

      amr.onPlay(() => {
        setPlayerStates(prev => ({ ...prev, [id]: { ...prev[id], isPlaying: true } }));
        timersRef.current[id] = window.setInterval(() => {
          setPlayerStates(prev => ({
            ...prev,
            [id]: { ...prev[id], currentTime: playersRef.current[id]?.getCurrentPosition() || 0 },
          }));
        }, 100);
      });
      amr.onPause(() => {
        setPlayerStates(prev => ({ ...prev, [id]: { ...prev[id], isPlaying: false } }));
        if (timersRef.current[id]) { window.clearInterval(timersRef.current[id]); delete timersRef.current[id]; }
      });
      const onStop = () => {
        setPlayerStates(prev => ({ ...prev, [id]: { ...prev[id], isPlaying: false, currentTime: 0 } }));
        if (timersRef.current[id]) { window.clearInterval(timersRef.current[id]); delete timersRef.current[id]; }
      };
      amr.onStop(onStop);
      amr.onEnded(onStop);
    } catch (err: any) {
      console.error('Failed to initialize AMR player:', err);
      setPlayerStates(prev => ({
        ...prev,
        [id]: { isPlaying: false, isLoaded: false, duration: 0, currentTime: 0, error: 'Unable to load audio' },
      }));
    }
  }

  async function toggleExpand(id: VoicemailId) {
    // Stop any currently playing audio when collapsing or switching
    if (expanded !== null && playersRef.current[expanded]) {
      try { playersRef.current[expanded].stop(); } catch {}
    }

    if (expanded === id) {
      setExpanded(null);
      return;
    }
    setExpanded(id);

    if (!audioCache[id]) {
      const res = await window.openextract.call('get_voicemail_audio', { udid, voicemail_id: id });
      if (res.success && res.data?.data) {
        setAudioCache(prev => ({ ...prev, [id]: res.data }));
        await initPlayer(id, res.data);
      } else {
        // OE-85: a voicemail listed in voicemail.db whose audio file isn't in the backup
        const reason = res.data?.error || res.error || "Couldn't load this voicemail's audio.";
        setPlayerStates(prev => ({
          ...prev,
          [id]: { isPlaying: false, isLoaded: false, duration: 0, currentTime: 0, error: reason },
        }));
      }
    } else if (!playersRef.current[id]) {
      await initPlayer(id, audioCache[id]);
    }
  }

  function togglePlay(id: VoicemailId) {
    const player = playersRef.current[id];
    if (!player) return;
    if (player.isPlaying()) {
      player.pause();
    } else {
      player.play();
    }
  }

  // Save saves the voicemails picked, else what the screen shows (the list open, the search); Save all every voicemail,
  // spam and deleted too (SaveButtons). Before, Save all on Voicemail saved the deleted ones.
  const [savingScope, setSavingScope] = useState<SaveScope>('shown');

  function handleSave(scope: SaveScope) {
    const ids = scope === 'all' ? undefined
      : selecting ? inFolder.map(vm => String(vm.id)).filter(id => picked.has(id))
        : narrowed ? shown.map(vm => String(vm.id)) : undefined;
    setSavingScope(scope);
    run(async () => {
      const outputDir = await exportFolder();
      if (!outputDir) return null;
      const result = checkEngineResult(await sidecarCall<VoicemailSaveResult>(
        'export_voicemails', ids ? { udid, output_dir: outputDir, voicemail_ids: ids } : { udid, output_dir: outputDir },
      ));
      return {
        title: `Saved ${plural(result.exported, 'voicemail')}`,
        detail: voicemailSaveDetail(result),
        path: result.file ?? result.path ?? outputDir,
      };
    });
  }

  const counts = useMemo(() => {
    const c: Record<Folder, number> = { voicemail: 0, spam: 0, deleted: 0 };
    for (const vm of voicemails) c[folderOf(vm)] += 1;
    return c;
  }, [voicemails]);

  const inFolder = useMemo(() => voicemails.filter(vm => folderOf(vm) === folder), [voicemails, folder]);

  const shown = useMemo(
    () => inFolder.filter(vm => `voicemail:${vm.id}` === selectId
      || matches(query, vm.contact_name, vm.phone_number, vm.transcript, added('voicemail'))),
    [inFolder, query, selectId],
  );
  const narrowed = shown.length < voicemails.length;

  // The picks stay when a search hides them; those of the other lists (spam, deleted) go
  const { picked, selecting, pick } = usePicks(`${udid} ${folder}`, () => shown.map(vm => String(vm.id)));

  // Drawn a part at a time as you scroll, as the address book's cards are. Another search: back to the top.
  // Left scrolled down, the list had its first matches out of sight above.
  const found = shown.findIndex(vm => `voicemail:${vm.id}` === selectId);
  const list = useGrowingList(shown.length, query, { atLeast: found + 20 });
  const foundRow = useFoundRow(query);
  const keys = useItemKeys(list.scrollRef);

  // A voicemail opened low in the window had its player and its words out of sight below, as if nothing had
  // happened. Not while it loads: that's shorter. The whole row, so that one too tall to fit starts with its name.
  const openPart = useRef<HTMLDivElement>(null);
  const openPlayer = expanded === null ? undefined : playerStates[expanded];
  const openIsThere = !!openPlayer && (openPlayer.isLoaded || !!openPlayer.error);
  useEffect(() => {
    if (openIsThere) openPart.current?.parentElement?.scrollIntoView({ block: 'nearest' });
  }, [expanded, openIsThere]);

  function chooseFolder(next: Folder) {
    if (next === folder) return;
    if (expanded !== null && playersRef.current[expanded]) {
      try { playersRef.current[expanded].stop(); } catch {}
    }
    setExpanded(null);
    setFolder(next);
    window.openextract?.activity?.screen('voicemail', next);
  }

  // A click on a voicemail opens it, or picks it once one is picked, or with Shift, Cmd or Ctrl held.
  // The same two functions every time, so only the rows that change are drawn again
  const latest = useRef({ click(_vm: Voicemail, _e: MouseEvent) {}, togglePlay });
  latest.current = { click: (vm, e) => (clickPicks(selecting, e) ? pick(String(vm.id), e.shiftKey) : void toggleExpand(vm.id)), togglePlay };
  const click = useCallback((vm: Voicemail, e: MouseEvent) => latest.current.click(vm, e), []);
  const play = useCallback((id: VoicemailId) => latest.current.togglePlay(id), []);

  const folderTabs = FOLDERS.filter(f => f.id === 'voicemail' || counts[f.id] > 0);
  const folderNote = [FOLDERS.find(f => f.id === folder)?.note, recordingsOnlyNote(inFolder)].filter(Boolean).join(' ');
  const missingLine = voicemailLine(missing);
  const noun = folder === 'voicemail' ? 'voicemail' : folder === 'spam' ? 'spam voicemail' : 'deleted voicemail';

  return (
    <div className="h-full flex flex-col">
      <PageHeader
        title="Voicemail"
        count={inFolder.length > 0
          ? (query ? `${shown.length} of ${plural(inFolder.length, noun)}` : plural(inFolder.length, noun))
          : undefined}
        actions={
          <SaveButtons
            onSave={handleSave}
            opening={folder === 'voicemail' && !query && !selecting}
            narrowed={narrowed}
            what={selecting ? pickedWords(picked.size) : plural(shown.length, 'voicemail')}
            busy={busy}
            busyScope={savingScope}
            disabled={!selecting && shown.length === 0}
          />
        }
      />
      {!loading && folderTabs.length > 1 && (
        <div className="px-6 py-3 border-b border-rule">
          <div role="group" aria-label="Which voicemails" className="inline-flex rounded-full border border-rule bg-surface p-0.5">
            {folderTabs.map(f => (
              <button
                key={f.id}
                type="button"
                aria-pressed={folder === f.id}
                onClick={() => chooseFolder(f.id)}
                className={`px-3.5 py-1 rounded-full text-sm transition-colors ${
                  folder === f.id ? 'bg-accent-wash text-accent font-medium' : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                {f.label} <span className="tabular-nums">{counts[f.id].toLocaleString()}</span>
              </button>
            ))}
          </div>
          {folderNote && <div className="mt-2 text-sm text-text-tertiary">{folderNote}</div>}
        </div>
      )}
      {/* A backup holds what was on the iPhone the day it was made. In-app report OE-291 looked
          for the newest voicemails in a backup older than them, and nothing said its date. */}
      {!loading && voicemails.length > 0 && backupDate && formatDate(backupDate) && (
        <p className="px-6 py-2 text-xs text-text-tertiary border-b border-rule">
          From the backup made {formatDate(backupDate)}. Voicemails that came in after that aren't in it.
        </p>
      )}
      <SomeUnreadable words={incomplete} area="voicemail" />
      <div ref={list.scrollRef} {...keys} className="flex-1 overflow-y-auto">
        {!loading && missingLine && (
          <MissingFilesNote
            className="px-6 py-3 text-sm text-text-secondary border-b border-rule"
            line={missingLine} howTo={VOICEMAIL_HOW_TO} one={missingVoicemails(missing) === 1}
          >
            <MissedVoicemails calls={missing?.calls ?? []} />
          </MissingFilesNote>
        )}
        {loading && (
          <div className="flex justify-center py-12 text-accent">
            <OrganicLoader size={72} />
          </div>
        )}
        {!loading && voicemails.length === 0 && (
          error ? (
            <EmptyState
              icon={VoicemailIcon}
              title="Couldn't read the voicemail"
              detail={<>{error}<div><ReportProblemButton error={error} area="voicemail" className="mt-2" /></div></>}
            />
          ) : (
            <EmptyState
              icon={VoicemailIcon}
              title="No voicemails in this backup"
              detail={emptyReason === 'not_in_backup'
                ? 'iPhones only keep voicemail when the carrier supports Visual Voicemail.'
                : undefined}
            />
          )
        )}
        {!loading && voicemails.length > 0 && inFolder.length === 0 && (
          <EmptyState
            icon={VoicemailIcon}
            title="No voicemails in this list"
            detail="This backup's voicemails are under Spam or Deleted."
          />
        )}
        {!loading && inFolder.length > 0 && shown.length === 0 && (
          <EmptyState icon={VoicemailIcon} title={`No voicemail matches "${query}"`} detail="Try a name, a number or a word they said." />
        )}
        {shown.slice(0, list.shown).map(vm => (
          <Row
            key={vm.id}
            vm={vm}
            query={query}
            found={`voicemail:${vm.id}` === selectId ? foundRow : undefined}
            open={expanded === vm.id}
            part={openPart}
            player={expanded === vm.id ? playerStates[vm.id] : undefined}
            read={expanded === vm.id && !!audioCache[vm.id]}
            picked={picked.has(String(vm.id))}
            selecting={selecting}
            onPick={pick}
            onClick={click}
            onPlay={play}
          />
        ))}
        {/* More come as you scroll */}
        <div ref={list.sentinelRef} />
      </div>
    </div>
  );
}

/** One voicemail: the circle that picks it, its caller, and once it's open its player and its words. */
const Row = memo(function Row({ vm, query, found, open, part, player: ps, read, picked, selecting, onPick, onClick, onPlay }: {
  vm: Voicemail;
  query: string;
  /** Brings the one a search opened into view. */
  found: Ref<HTMLDivElement> | undefined;
  open: boolean;
  /** What opens under it. */
  part: Ref<HTMLDivElement>;
  player: PlayerState | undefined;
  /** Its recording was read from the backup. */
  read: boolean;
  picked: boolean;
  selecting: boolean;
  onPick: (id: string, shift: boolean) => void;
  onClick: (vm: Voicemail, e: MouseEvent) => void;
  onPlay: (id: VoicemailId) => void;
}) {
  const progress = ps && ps.duration > 0 ? (ps.currentTime / ps.duration) * 100 : 0;
  const name = displayName(vm.contact_name, vm.phone_number);
  // These stay as they were when the first one is picked, which every row hears of
  const when = useMemo(() => voicemailWhen(vm), [vm]);
  const face = useMemo(() => (
    <>
      <span className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 ${
        vm.is_read ? 'bg-sand text-text-secondary' : 'bg-accent-wash text-accent'
      }`}>
        <VoicemailIcon size={22} />
      </span>
      <div className="flex-1 min-w-0">
        <div className="text-base font-medium text-text-primary">
          <Highlight text={name} query={query} />
          {!vm.is_read && <span className="ml-2 text-xs font-medium text-accent">Unheard</span>}
        </div>
        <div className="text-sm text-text-secondary">
          {when}
          {vm.has_recording === false && <span className="text-text-tertiary"> · No recording in this backup</span>}
        </div>
      </div>
      <ChevronDown size={20} className={`text-text-tertiary transition-transform ${open ? 'rotate-180' : ''}`} />
    </>
  ), [vm, query, open]);
  return (
    <div ref={found} data-list-item={open ? 'open' : ''} className={`border-b border-rule ${picked || found ? 'bg-accent-wash' : ''}`}>
      <div className={`flex items-center pl-4 transition-colors ${picked ? '' : 'hover:bg-surface'}`}>
        <PickCircle name={`${name}, ${when}`} on={picked} onPick={shift => onPick(String(vm.id), shift)} />
        <button
          onClick={e => onClick(vm, e)}
          aria-expanded={selecting ? undefined : open}
          aria-pressed={selecting ? picked : undefined}
          className="flex-1 min-w-0 pl-2 pr-6 py-3.5 flex items-center gap-4 text-left focus-visible:-outline-offset-2"
        >
          {face}
        </button>
      </div>
      {open && (
        <div ref={part} className="pl-[120px] pr-6 pb-4">
          {ps?.error && (
            <div className="text-sm text-apple-error mb-2">{ps.error}</div>
          )}
          {ps && !ps.isLoaded && !ps.error && (
            <div className="text-sm text-gray-500 animate-pulse flex items-center h-10 px-2">Loading audio...</div>
          )}
          {!ps && read && (
            <div className="text-sm text-gray-500 animate-pulse flex items-center h-10 px-2">Loading audio...</div>
          )}
          {ps?.isLoaded && (
            <div className="flex items-center gap-3 bg-sand rounded-full px-3 py-2 w-full max-w-md mb-2">
              <button
                onClick={() => onPlay(vm.id)}
                className="w-10 h-10 flex items-center justify-center rounded-full bg-accent hover:bg-accent-hover text-white flex-shrink-0 transition-colors shadow-sm"
                aria-label={ps.isPlaying ? 'Pause' : 'Play'}
              >
                {ps.isPlaying ? (
                  <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                  </svg>
                ) : (
                  <svg className="w-5 h-5 ml-0.5" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                )}
              </button>
              <span className="text-xs font-mono text-gray-600 tabular-nums w-10 text-right shrink-0">
                {formatTime(ps.currentTime)}
              </span>
              <div className="flex-1 h-2 bg-gray-300 rounded-full overflow-hidden relative">
                <div
                  className="absolute top-0 left-0 h-full bg-accent transition-all duration-100 ease-linear"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <span className="text-xs font-mono text-gray-500 tabular-nums w-10 text-left shrink-0">
                {formatTime(ps.duration)}
              </span>
            </div>
          )}
          {vm.transcript && (
            <div className="border-l-2 border-accent-line pl-3 py-1">
              <div className="text-xs text-text-tertiary mb-1">Transcript</div>
              <div className="text-sm text-text-primary italic"><Highlight text={vm.transcript} query={query} /></div>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
