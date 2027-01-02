import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import Dialog from './Dialog';
import { ExportIcon } from './Icons';
import PriceStep from './PriceStep';
import { priceStepDue, readSupportStatus, type SupportStatus } from '../../lib/payItForward';
import { waitingForPlace, watchSaves } from '../../lib/saving';

export interface SaveFormat<T extends string = string> {
  id: T;
  label: string;
  /** What the file is and what opens it, e.g. "PDF, opens anywhere and prints well". */
  detail: string;
}

/**
 * The formats every screen picks from, named by what people get. Every Save dialog
 * takes its list from here, never inline: the kind's own format first when it has one
 * (original files, audio, contact cards, podcast subscriptions), then the core formats
 * that apply, always in RECORD_FORMATS' order. scripts/save-formats.test.mjs checks it.
 */
export const FORMATS = {
  pdf: { id: 'pdf', label: 'Readable document', detail: 'PDF, opens anywhere and prints well' },
  html: { id: 'html', label: 'Web page', detail: 'HTML, opens in any browser' },
  // Excel first: people look for that word, and "CSV" means nothing to many of them
  csv: { id: 'csv', label: 'Spreadsheet', detail: 'Opens in Excel, Numbers or Google Sheets (CSV)' },
  txt: { id: 'txt', label: 'Plain text', detail: 'TXT, opens in any text editor' },
  vcf: { id: 'vcf', label: 'Contact cards', detail: 'vCard, imports into Contacts or Google' },
  originals: { id: 'originals', label: 'Original files', detail: 'Copied as they are in the backup' },
  jpeg: {
    id: 'jpeg', label: 'JPEG photos',
    detail: 'Turns HEIC photos into JPEG, which opens on any computer. Videos and other files are copied as they are',
  },
  audio: { id: 'audio', label: 'Audio files', detail: 'One file per voicemail, plays in any music app' },
  opml: { id: 'opml', label: 'Podcast subscriptions', detail: 'OPML, imports into most podcast apps' },
  recordings: { id: 'recordings', label: 'Audio files', detail: 'One file per recording, as recorded' },
  ics: { id: 'ics', label: 'Calendar file', detail: 'iCalendar (.ics): imports into Calendar, Outlook or Google' },
  pictures: { id: 'pictures', label: 'Photos and videos only', detail: 'Each as a file of its own, without the messages' },
  bundle: {
    id: 'bundle', label: 'Data bundle (experimental)',
    detail: 'JSON files, copies of the files you tick, and a SHA-256 integrity check, in one folder',
  },
} as const;

/**
 * The core formats in the one order every dialog lists them: PDF, web page, spreadsheet,
 * plain text. The first is preselected. Screens that can't make one leave it out.
 */
export const RECORD_FORMATS: SaveFormat<'pdf' | 'html' | 'csv' | 'txt'>[] = [FORMATS.pdf, FORMATS.html, FORMATS.csv, FORMATS.txt];

/** What Messages and WhatsApp save as: the core formats, then the pictures alone (OE-326). */
export const CHAT_FORMATS: SaveFormat<'pdf' | 'html' | 'csv' | 'txt' | 'pictures'>[] = [...RECORD_FORMATS, FORMATS.pictures];

/**
 * What a Messages or WhatsApp save holds in a format, and leaves out, shown while it's picked. A PDF
 * has nothing to say: it leaves nothing out, as what a page can't show goes in a folder beside it.
 */
export const CHAT_FORMAT_NOTES: Partial<Record<'pdf' | 'html' | 'csv' | 'txt' | 'pictures', string>> = {
  html: 'Photos and videos show in the page, and every file goes in a folder beside it. Keep the two together when you move or share them.',
  csv: "One row for each message, with its date and who sent it. Photos and other files aren't saved: each has a label in its place.",
  txt: "The words of every message, with dates and names. Photos and other files aren't saved: each has a label in its place.",
  pictures: 'Every photo and video, sent or received, in one folder. Each file is named by who the chat is with, the date and who sent it.',
};

/**
 * What a busy Save button says: "Saving…" only once there's a folder to save into. Until then the
 * person is still being asked for one, and "Saving…" over an unchanged screen left people unsure
 * what was going on.
 */
function BusyLabel({ label }: { label: ReactNode }) {
  const waiting = useSyncExternalStore(watchSaves, waitingForPlace, waitingForPlace);
  return <>{waiting ? label : 'Saving…'}</>;
}

/** The Save button every screen uses. It can't be clicked again while a save is on (`busy`). */
export function SaveButton({ onClick, disabled, busy, label = 'Save', room, primary = false, className = '' }: {
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  label?: ReactNode;
  /** Labels it can change to while someone picks what to save: it's as wide as the widest from the start. */
  room?: string[];
  primary?: boolean;
  className?: string;
}) {
  const words = (
    <>
      <ExportIcon size={18} />
      {busy ? <BusyLabel label={label} /> : label}
    </>
  );
  return (
    <button
      onClick={onClick}
      disabled={disabled || busy}
      className={`${primary ? 'hearth-primary-btn' : 'hearth-ghost-btn'} tabular-nums ${className}`}
    >
      {room ? (
        <span className="grid justify-items-center">
          {/* The icon's room and the words, drawn by CSS so nothing reads them out */}
          {[...new Set(room)].map(text => (
            <span key={text} aria-hidden="true" data-label={text} className="[grid-area:1/1] h-0 pl-[26px] invisible after:content-[attr(data-label)]" />
          ))}
          <span className="[grid-area:1/1] inline-flex items-center gap-2">{words}</span>
        </span>
      ) : words}
    </button>
  );
}

/** Which a list screen's save is for: what the screen shows, or everything (SaveButtons). */
export type SaveScope = 'shown' | 'all';

/**
 * A list screen's Save buttons. Save saves what the screen shows: the list or tab that's open,
 * the search, the filters and what's ticked (Charles's rule of 2026-12-03, after in-app report
 * OE-245, where Save on Recently Deleted saved every recording).
 *
 * Save all, which saves everything, is there only on the list the screen opens with (`opening`),
 * and only when that leaves something out (`narrowed`). Once something is searched, dated, ticked
 * or another list is picked, there's one button. Beside eleven voicemails a search had found,
 * people took "Save all" for those eleven and got all 300 (Charles, 2027-01-01). To save
 * everything after a search, they clear the search.
 *
 * Save says how many it saves (`what`), except where it's the only button on that first list.
 * It always holds the right end, with Save all on its left. Tab goes through them as they're seen.
 */
export function SaveButtons({ onSave, opening = true, narrowed = false, what, busy, busyScope = 'shown', disabled, label = 'Save', room, allLabel = 'Save all', allHint }: {
  onSave: (scope: SaveScope) => void;
  /** The screen's first list, with nothing searched, dated or ticked. */
  opening?: boolean;
  /** The screen shows less than everything there is. */
  narrowed?: boolean;
  /** What Save saves, in number: "11 voicemails". Not said while `disabled`, when that's none, or not known yet. */
  what?: string;
  busy?: boolean;
  /** Which button says "Saving…" while busy (BusyLabel says when); null for a save that isn't one of these. */
  busyScope?: SaveScope | null;
  /** Nothing shown to save (Save all stays, when there's more). */
  disabled?: boolean;
  /** Save's name when it says no number. */
  label?: string;
  /** The widest Save gets while things are being picked, so nothing beside it moves as the count grows. */
  room?: string[];
  allLabel?: ReactNode;
  /** Said on hover over Save all. */
  allHint?: string;
}) {
  const plain = opening && !narrowed;
  return (
    <div className="flex items-center gap-2" data-save-buttons>
      {opening && narrowed && (
        <span title={allHint}>
          <SaveButton onClick={() => onSave('all')} busy={busy && busyScope === 'all'} disabled={busy} label={allLabel} />
        </span>
      )}
      <SaveButton
        primary={!plain}
        onClick={() => onSave('shown')}
        busy={busy && busyScope === 'shown'}
        disabled={disabled || busy}
        label={what && !plain && !disabled ? `Save ${what}` : label}
        room={room}
      />
    </div>
  );
}

/**
 * One of several texts, in the room the longest of them needs, so nothing below it moves when
 * another takes its place. Three people in tests picked a format, the line under it came or went,
 * and their click on Save landed on nothing.
 */
export function Steady({ show, all, className = '' }: { show: string; all: string[]; className?: string }) {
  return (
    <span className={`grid ${className}`}>
      {[...new Set([show, ...all])].map(text => (
        <span key={text} aria-hidden={text !== show} className={`[grid-area:1/1] ${text === show ? '' : 'invisible'}`}>{text}</span>
      ))}
    </span>
  );
}

interface Props<T extends string> {
  /** e.g. "Save your conversation with Karin" */
  title: string;
  /** The titles it can change to while it's open (`choose`), so there's room for the longest. */
  titles?: string[];
  /** What to save, above the formats, on a screen that offers a choice (People). */
  choose?: React.ReactNode;
  formats: SaveFormat<T>[];
  initial?: T;
  /** The format picked and what hears of another, on a screen where what to save changes it too (People). */
  format?: T;
  onFormat?: (format: T) => void;
  /** A line at the end while that format is picked, e.g. what it leaves out. */
  notes?: Partial<Record<string, string>>;
  /** Shown under the formats, e.g. a "merged or separate files" choice; a function is given the format picked. */
  children?: React.ReactNode | ((format: T) => React.ReactNode);
  /** False while what's chosen can't be saved (nothing ticked). */
  canSave?: boolean;
  onSave: (format: T) => void;
  onCancel: () => void;
}

/**
 * The one Save dialog: pick a format, then the system dialog asks where. On the first save of
 * a run it asks "What's this worth to you?" in between (PriceStep). The caller does the saving
 * and reports the result with a notice.
 *
 * Save and Cancel are always on screen and never move, whatever is picked: the lines that change
 * keep the room of the longest (Steady), and in a window too short for all of it, what's above
 * the buttons scrolls.
 *
 * Only Cancel and Escape close it. A click beside it did too, and the save was gone without a word.
 */
export default function SaveDialog<T extends string>({
  title, titles = [], choose, formats, initial, format: given, onFormat, notes, children, canSave = true, onSave, onCancel,
}: Props<T>) {
  const [own, setOwn] = useState<T>(initial ?? formats[0].id);
  const format = given ?? own;
  const setFormat = onFormat ?? setOwn;
  // "What's this worth to you?" (PriceStep) comes between picking a format and saving, on the
  // first save of a run (priceStepDue). Save waits for the status if it isn't in yet, and goes
  // straight on if it can't be read: the step never stands between someone and their save.
  const [step, setStep] = useState<'format' | 'price'>('format');
  const [support, setSupport] = useState<SupportStatus | null>(null);
  useEffect(() => {
    let live = true;
    readSupportStatus().then(s => { if (live) setSupport(s); });
    return () => { live = false; };
  }, []);
  const save = async () => {
    const status = support ?? await readSupportStatus();
    if (!priceStepDue(status)) return onSave(format);
    // One ask a run: shown here, so no more in this run (the card after an export included).
    window.openextract?.support?.snooze?.();
    setStep('price');
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-6">
      <Dialog
        aria-labelledby="save-dialog-title"
        className={`w-full max-w-md max-h-full rounded-2xl bg-surface border border-rule flex flex-col ${step === 'price' ? 'p-6 overflow-y-auto' : 'overflow-hidden'}`}
        style={{ boxShadow: '0 24px 48px rgba(30,26,22,0.22)' }}
      >
        {step === 'price' ? (
          <PriceStep onContinue={() => onSave(format)} onBack={() => setStep('format')} thanksSent={support?.thanksSent} />
        ) : (
          <>
            <div data-save-choices className="flex-1 min-h-0 overflow-y-auto px-6 pt-6 pb-4 flex flex-col gap-4 [@media(max-height:800px)]:pt-5 [@media(max-height:800px)]:gap-3">
              <h2 id="save-dialog-title" className="text-xl text-text-primary"><Steady show={title} all={titles} /></h2>
              {choose}
              <div role="radiogroup" aria-label="Format" className="flex flex-col gap-2 [@media(max-height:800px)]:gap-1.5">
                {formats.map(f => {
                  const on = f.id === format;
                  return (
                    <label
                      key={f.id}
                      className={`flex items-center gap-3 px-4 py-3 [@media(max-height:800px)]:py-1 rounded-xl border cursor-pointer transition-colors ${
                        on ? 'border-accent bg-accent-wash' : 'border-rule hover:bg-elevated'
                      }`}
                    >
                      <input
                        type="radio"
                        name="save-format"
                        value={f.id}
                        checked={on}
                        onChange={() => setFormat(f.id)}
                        className="w-4 h-4 accent-[var(--accent)]"
                      />
                      <span className="flex flex-col">
                        <span className="text-sm font-medium text-text-primary">{f.label}</span>
                        <span className="text-xs text-text-secondary">{f.detail}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
              {typeof children === 'function' ? children(format) : children}
              {/* Last, so a format with nothing to say leaves no gap above what's asked about the files */}
              {notes && Object.keys(notes).length > 0 && (
                <p className="text-xs text-text-secondary"><Steady show={notes[format] ?? ''} all={Object.values(notes) as string[]} /></p>
              )}
            </div>
            <div className="flex-shrink-0 flex items-center gap-3 px-6 pt-3 pb-5 [@media(max-height:800px)]:border-t border-rule">
              <span className="text-xs text-text-tertiary mr-auto">You'll choose where to save it next.</span>
              <button onClick={onCancel} className="hearth-ghost-btn">Cancel</button>
              <button onClick={save} className="hearth-primary-btn" disabled={!canSave} autoFocus>
                <ExportIcon size={18} />
                Save
              </button>
            </div>
          </>
        )}
      </Dialog>
    </div>
  );
}

/** For saving several conversations: one file each, or all in one. */
export function ConversationModeChoice({ mode, onChange, noun = 'conversation' }: {
  mode: 'separate' | 'merged';
  onChange: (mode: 'separate' | 'merged') => void;
  /** What one file holds: "conversation" for Messages, "chat" for WhatsApp. */
  noun?: string;
}) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="text-sm font-medium text-text-primary mb-1">Files</legend>
      {([
        ['separate', `One file per ${noun}`],
        ['merged', 'Everything in one file'],
      ] as const).map(([id, label]) => (
        <label key={id} className="flex items-center gap-2.5 text-sm text-text-primary cursor-pointer">
          <input
            type="radio"
            name="save-mode"
            checked={mode === id}
            onChange={() => onChange(id)}
            className="w-4 h-4 accent-[var(--accent)]"
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}
