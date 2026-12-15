import { useEffect, useState } from 'react';
import { ExportIcon } from './Icons';
import PriceStep from './PriceStep';
import { priceStepDue, readSupportStatus, type SupportStatus } from '../../lib/payItForward';

export interface SaveFormat<T extends string = string> {
  id: T;
  label: string;
  /** What the file is and what opens it, e.g. "CSV, for Excel or Numbers". */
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
  csv: { id: 'csv', label: 'Spreadsheet', detail: 'CSV, for Excel, Numbers or Google Sheets' },
  txt: { id: 'txt', label: 'Plain text', detail: 'TXT, opens in any text editor' },
  vcf: { id: 'vcf', label: 'Contact cards', detail: 'vCard, imports into Contacts, Outlook or Google' },
  originals: { id: 'originals', label: 'Original files', detail: 'Copied as they are in the backup' },
  audio: { id: 'audio', label: 'Audio files', detail: 'One file per voicemail, plays in any music app' },
  opml: { id: 'opml', label: 'Podcast subscriptions', detail: 'OPML, imports into most podcast apps' },
  recordings: { id: 'recordings', label: 'Audio files', detail: 'One file per recording, as recorded' },
  ics: { id: 'ics', label: 'Calendar file', detail: 'iCalendar (.ics): imports into Calendar, Outlook or Google' },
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

/**
 * What a Messages or WhatsApp save leaves out in a format, shown while it's picked. A chat's
 * PDF draws its photos, but a video, voice message or document is only a picture or a label
 * there, and someone who saved a PDF found their videos missing (OE-322). A web page copies
 * every file beside it.
 */
export const CHAT_FORMAT_NOTES: Partial<Record<'pdf' | 'html' | 'csv' | 'txt', string>> = {
  pdf: 'A PDF shows photos, but not videos, voice messages or other files: each gets a picture or a label in its place. To keep them, save as a web page. Every file goes in a folder beside it, and videos play in it.',
};

/** The Save button every screen uses. */
export function SaveButton({ onClick, disabled, busy, label = 'Save', primary = false }: {
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  label?: string;
  primary?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled || busy}
      className={primary ? 'hearth-primary-btn' : 'hearth-ghost-btn'}
    >
      <ExportIcon size={18} />
      {busy ? 'Saving…' : label}
    </button>
  );
}

/** Which a list screen's save is for: what the screen shows, or everything (SaveButtons). */
export type SaveScope = 'shown' | 'all';

/**
 * A list screen's Save buttons. Save saves what the screen shows: the list or tab that's
 * open, the search and the filters. Save all, there only while the screen shows less than
 * everything (`narrowed`), saves everything. Charles's rule for every save (2026-12-03,
 * after in-app report OE-245, where Save on Recently Deleted saved every recording).
 * Each opens the screen's Save dialog, whose title says how many.
 */
export function SaveButtons({ onSave, narrowed, busy, busyScope = 'shown', disabled, label = 'Save' }: {
  onSave: (scope: SaveScope) => void;
  narrowed: boolean;
  busy?: boolean;
  /** Which button says "Saving…" while busy. */
  busyScope?: SaveScope;
  /** Nothing shown to save (Save all stays, when there's more). */
  disabled?: boolean;
  label?: string;
}) {
  return (
    <div className="flex items-center gap-2">
      <SaveButton onClick={() => onSave('shown')} busy={busy && busyScope === 'shown'} disabled={disabled || busy} label={label} />
      {narrowed && (
        <SaveButton onClick={() => onSave('all')} busy={busy && busyScope === 'all'} disabled={busy} label="Save all" />
      )}
    </div>
  );
}

/**
 * How far a long save has got: "Saving 1,234 of 5,678 photos and videos…" over
 * a bar, with what failed so far (e.g. "3 couldn't be copied") beside it.
 */
export function SaveProgress({ text, failures, percent, className = '' }: {
  text: string;
  failures?: string;
  /** 0 to 100 */
  percent: number;
  className?: string;
}) {
  return (
    <div className={className}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm text-text-secondary">{text}</span>
        {failures && <span className="text-xs text-text-tertiary flex-shrink-0">{failures}</span>}
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={text}
        className="mt-1.5 h-1.5 rounded-full overflow-hidden bg-sand"
      >
        <div className="h-full bg-accent rounded-full transition-all duration-500" style={{ width: `${Math.max(2, percent)}%` }} />
      </div>
    </div>
  );
}

interface Props<T extends string> {
  /** e.g. "Save your conversation with Karin" */
  title: string;
  formats: SaveFormat<T>[];
  initial?: T;
  /** A line under the formats while that format is picked, e.g. what it leaves out. */
  notes?: Partial<Record<string, string>>;
  /** Shown under the formats, e.g. a "merged or separate files" choice. */
  children?: React.ReactNode;
  /** False while what's chosen can't be saved (nothing ticked). */
  canSave?: boolean;
  onSave: (format: T) => void;
  onCancel: () => void;
}

/**
 * The one Save dialog: pick a format, then the system dialog asks where. On the first save of
 * a run it asks "What's this worth to you?" in between (PriceStep). The caller does the saving
 * and reports the result with a notice.
 */
export default function SaveDialog<T extends string>({ title, formats, initial, notes, children, canSave = true, onSave, onCancel }: Props<T>) {
  const [format, setFormat] = useState<T>(initial ?? formats[0].id);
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-6" onClick={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="save-dialog-title"
        className="w-full max-w-md rounded-2xl bg-surface border border-rule p-6 flex flex-col gap-4"
        style={{ boxShadow: '0 24px 48px rgba(30,26,22,0.22)' }}
        onClick={e => e.stopPropagation()}
      >
        {step === 'price' ? (
          <PriceStep onContinue={() => onSave(format)} onBack={() => setStep('format')} thanksSent={support?.thanksSent} />
        ) : (
          <>
            <h2 id="save-dialog-title" className="text-xl text-text-primary">{title}</h2>
            <div role="radiogroup" aria-label="Format" className="flex flex-col gap-2">
              {formats.map(f => {
                const on = f.id === format;
                return (
                  <label
                    key={f.id}
                    className={`flex items-center gap-3 px-4 py-3 rounded-xl border cursor-pointer transition-colors ${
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
            {notes?.[format] && <p className="text-xs text-text-secondary">{notes[format]}</p>}
            {children}
            <div className="flex items-center gap-3 pt-1">
              <span className="text-xs text-text-tertiary mr-auto">You'll choose where to save it next.</span>
              <button onClick={onCancel} className="hearth-ghost-btn">Cancel</button>
              <button onClick={save} className="hearth-primary-btn" disabled={!canSave} autoFocus>
                <ExportIcon size={18} />
                Save
              </button>
            </div>
          </>
        )}
      </div>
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
