import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronDown } from 'lucide-react';
import { useNicknames } from '../../hooks/useNicknames';
import { useSaveAction } from '../../hooks/useSaveAction';
import {
  canSave, ENCRYPT_HOW, EVERYTHING, hasRoom, leftOutNames, missingRows, NOT_READ, placeForEverything, planEverything, plannedWords,
  roomNeeded, saveEverything, sizeWords, type EverythingKind, type EverythingPlan, type MissingRow,
} from '../../lib/saveEverything';
import { folderName } from '../../lib/backupSetup';
import type { MissingData } from '../../lib/missingData';
import { savePlaceChosen, savingEverything, watchSaves } from '../../lib/saving';
import {
  CalendarIcon, CallIcon, CameraIcon, ContactIcon, ExportIcon, FileIcon, GlobeIcon, LinesIcon, NoteIcon, PodcastIcon, VoiceMemoIcon,
  VoicemailIcon, WhatsAppIcon,
} from '../shared/Icons';
import Dialog from '../shared/Dialog';
import HowToSteps from '../shared/HowToSteps';
import { BACK_UP_LABEL } from '../home/HomeActions';

const ICONS: Record<EverythingKind, typeof LinesIcon> = {
  messages: LinesIcon, whatsapp: WhatsAppIcon, photos: CameraIcon, contacts: ContactIcon, calls: CallIcon, voicemail: VoicemailIcon,
  voice_memos: VoiceMemoIcon, calendar: CalendarIcon, notes: NoteIcon, files: FileIcon, browser_history: GlobeIcon, podcasts: PodcastIcon,
};

interface Props {
  udid: string;
  /** What the backup knows of but doesn't have, as its main page says it (ExploreContext). */
  notInBackup: MissingData | null;
  onNewBackup?: () => void;
  disabled?: boolean;
}

/** The Save everything button, wherever it is, and the window it opens. There's one such save at a time. */
export function SaveEverythingButton({ disabled, className = '', ...rest }: Props & { className?: string }) {
  const [open, setOpen] = useState(false);
  const running = useSyncExternalStore(watchSaves, savingEverything, savingEverything);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button onClick={() => setOpen(true)} disabled={disabled || running} className={`hearth-primary-btn ${className}`}>
        <ExportIcon size={18} />
        {running ? 'Saving everything…' : 'Save everything'}
      </button>
      {open && <SaveEverythingWindow {...rest} onClose={close} />}
    </>
  );
}

/** Save to computer's first card. */
export function SaveEverythingCard(props: Props) {
  return (
    <section aria-labelledby="save-everything" className="max-w-2xl hearth-card flex items-center gap-4 p-5" style={{ borderColor: 'var(--accent-line)' }}>
      <div className="flex-1 min-w-0">
        <h2 id="save-everything" className="text-lg font-medium text-text-primary">Save everything</h2>
        <p className="text-sm text-text-secondary mt-0.5">
          A copy to keep, in one new folder: every message, photo, recording and note in this backup, as files that open on any computer.
        </p>
      </div>
      <SaveEverythingButton {...props} className="flex-shrink-0" />
    </section>
  );
}

/** A folder that was chosen and hasn't the room. */
interface Place { folder: string; free: number | null }

/**
 * What will be saved, all of it ticked: untick photos when there's no room for them. Then the
 * folder is chosen ("What's this worth to you?" comes before that, as for any save), and a drive
 * without the room is said here, before anything is written. What the backup doesn't have comes
 * after what it has, grayed, and its first line names what only an encrypted backup would.
 */
function SaveEverythingWindow({ udid, notInBackup, onNewBackup, onClose }: Omit<Props, 'disabled'> & { onClose: () => void }) {
  const [plan, setPlan] = useState<EverythingPlan | null>(null);
  const [problem, setProblem] = useState('');
  const [unticked, setUnticked] = useState<Set<EverythingKind>>(new Set());
  const [small, setSmall] = useState<Place | null>(null);
  // Out of the way while the folder is chosen: the price step and the computer's own window are up
  const [away, setAway] = useState(false);
  const { run } = useSaveAction('export');
  const nickname = useNicknames()(udid);

  // Closing the window ends the count
  const open = useRef(true);
  const count = useCallback(() => {
    setProblem('');
    planEverything(udid, () => open.current).then(setPlan, err => setProblem(err?.message || String(err)));
  }, [udid]);
  useEffect(() => {
    open.current = true;
    count();
    return () => { open.current = false; };
  }, [count]);

  useEffect(() => {
    if (away) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [away, onClose]);

  const there = plan?.kinds.filter(canSave) ?? [];
  const chosen = there.filter(k => !unticked.has(k.kind));
  const fits = !small || hasRoom(chosen, small.free);
  const rows = plan ? missingRows(plan, notInBackup) : [];
  const unread = rows.filter(r => r.unread);
  const missing = rows.filter(r => !r.unread);
  const leftOut = plan ? leftOutNames(plan) : '';

  function toggle(kind: EverythingKind) {
    const next = new Set(unticked);
    if (!next.delete(kind)) next.add(kind);
    setUnticked(next);
  }

  /** `place`: a folder already chosen, once what's ticked fits in it or the person wants to try. */
  async function save(place?: Place) {
    setAway(true);
    await run(async () => {
      const into = place ?? await placeForEverything();
      if (!into) return null;
      if (place) savePlaceChosen();
      else if (!hasRoom(chosen, into.free)) {
        setSmall(into);
        return null;
      }
      onClose();
      return saveEverything({ udid, plan: plan!, chosen: chosen.map(k => k.kind), nickname, parent: into.folder });
    });
    setAway(false);
  }

  if (away) return null;
  const all = chosen.length === there.length;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-6">
      <Dialog
        aria-labelledby="save-everything-title"
        className="w-full max-w-lg max-h-full rounded-2xl bg-surface border border-rule flex flex-col"
        style={{ boxShadow: '0 24px 48px rgba(30,26,22,0.22)' }}
      >
        <div className="px-6 pt-6 pb-3">
          <h2 id="save-everything-title" className="text-xl text-text-primary">Save everything</h2>
          <p className="text-sm text-text-secondary mt-1">
            It all goes in one new folder, with a page called Start here that says what's in it. Untick anything you don't want.
          </p>
          {leftOut && (
            <p data-left-out className="text-sm text-text-primary mt-1.5">
              {leftOut[0].toUpperCase() + leftOut.slice(1)} {plan!.left_out!.length > 1 ? "aren't" : "isn't"} in this backup. The end of this list says how to get {plan!.left_out!.length > 1 ? 'them' : 'it'}.
            </p>
          )}
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto px-6">
          {problem ? (
            <p role="alert" className="text-sm text-text-primary py-2">
              {problem} <button onClick={count} className="text-accent hover:underline">Try again</button>
            </p>
          ) : !plan ? (
            <p role="status" className="text-sm text-text-secondary py-2">Counting what's in this backup…</p>
          ) : (
            <ul className="flex flex-col">
              {there.map(k => {
                const Icon = ICONS[k.kind];
                return (
                  <li key={k.kind} className="border-b border-border-default last:border-b-0">
                    <label className="flex items-center gap-3 py-2 cursor-pointer">
                      <input
                        type="checkbox"
                        value={k.kind}
                        checked={!unticked.has(k.kind)}
                        onChange={() => toggle(k.kind)}
                        className="w-4 h-4 flex-shrink-0 accent-[var(--accent)]"
                      />
                      <Icon size={20} className="text-accent flex-shrink-0" />
                      <span className="flex-1 min-w-0">
                        <span className="block text-sm font-medium text-text-primary">{EVERYTHING[k.kind].label}</span>
                        <span className="block text-xs text-text-secondary">{plannedWords(k)}</span>
                      </span>
                      <span className="text-xs text-text-tertiary flex-shrink-0">{sizeWords(k.bytes)}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {unread.length > 0 && <NotSaved rows={unread} unread />}
          {missing.length > 0 && <NotSaved rows={missing} onNewBackup={onNewBackup} />}
          {plan && <p className="text-xs text-text-secondary py-3">{NOT_READ} For those, keep the backup too.</p>}
        </div>
        <div className="px-6 pt-3 pb-6 border-t border-border-default flex flex-col gap-3">
          {small && !fits && (
            <p role="alert" className="text-sm text-text-primary">
              There isn't enough room in “{folderName(small.folder)}”: this needs about {sizeWords(roomNeeded(chosen))}, and{' '}
              {sizeWords(small.free) || 'less than 1 MB'} is free. Choose another drive, or untick what takes the most.{' '}
              <button onClick={() => save(small)} className="text-accent hover:underline">Save here anyway</button>
            </p>
          )}
          <div className="flex items-center gap-3">
            <span className="text-xs text-text-tertiary mr-auto">
              {sizeWords(roomNeeded(chosen)) && `About ${sizeWords(roomNeeded(chosen))}. `}
              {small ? fits && `There's room in “${folderName(small.folder)}”.` : "You'll choose where to save it next."}
            </span>
            <button onClick={onClose} className="hearth-ghost-btn">Cancel</button>
            <button
              onClick={() => save(small && fits ? small : undefined)}
              disabled={chosen.length === 0}
              className="hearth-primary-btn whitespace-nowrap"
              autoFocus
            >
              <ExportIcon size={18} />
              {small && !fits ? 'Choose another folder' : all ? 'Save everything' : `Save ${chosen.length} of ${there.length}`}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

/** What can't be saved, under what can: each with why and, when the backup doesn't have it, how to get it into the next one. */
function NotSaved({ rows, unread = false, onNewBackup }: { rows: MissingRow[]; unread?: boolean; onNewBackup?: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const lastEncrypted = rows.filter(r => r.encrypted).pop();
  const encrypted = rows.filter(r => r.encrypted).length;
  return (
    <section {...(unread ? { 'data-unreadable': true } : { 'data-not-in-backup': true })} className="mt-3 pt-3 border-t border-border-default">
      <h3 className="text-sm font-medium text-text-primary">{unread ? "Couldn't be read" : 'Not in this backup'}</h3>
      <ul className="flex flex-col">
        {rows.map(row => {
          const Icon = ICONS[row.kind];
          const id = `${row.kind}: ${row.label}`;
          const on = open === id;
          return (
            <li key={id} data-missing={row.kind} className="py-2 pl-7">
              <div className="flex items-start gap-3">
                <Icon size={20} className="text-text-tertiary flex-shrink-0 opacity-60" />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm text-text-tertiary">{row.label}</span>
                  <span className="block text-xs text-text-tertiary">{row.why}</span>
                </span>
                {row.howTo && (
                  <button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : id)} className="flex items-center gap-1 text-xs text-accent hover:underline whitespace-nowrap">
                    {on ? 'Hide' : row.many ? 'How to get them' : 'How to get it'}
                    <ChevronDown size={14} className={on ? 'rotate-180' : ''} />
                  </button>
                )}
              </div>
              {on && row.howTo && <HowToSteps howTo={row.howTo} className="mt-2 pl-8 text-xs text-text-secondary" />}
              {row === lastEncrypted && (
                <p className="mt-2 pl-8 text-xs text-text-secondary">
                  To get {encrypted > 1 ? 'these' : 'it'}, make a new backup with{' '}
                  {onNewBackup ? <button type="button" onClick={onNewBackup} className="text-accent hover:underline">{BACK_UP_LABEL}</button> : BACK_UP_LABEL}
                  {' '}and {ENCRYPT_HOW}.
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
