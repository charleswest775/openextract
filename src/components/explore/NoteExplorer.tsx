import { Fragment, useState, useEffect, useMemo } from 'react';
import { sidecarCall } from '../../lib/ipc';
import { NoteIcon } from '../shared/Icons';
import OrganicLoader from '../shared/OrganicLoader';
import { formatDate } from '../../lib/dates';
import PageHeader from '../shared/PageHeader';
import EmptyState from '../shared/EmptyState';
import { ReportProblemButton } from '../shared/Feedback';
import SomeUnreadable from '../shared/SomeUnreadable';
import SaveDialog, { ConversationModeChoice, FORMATS, SaveButton, SaveButtons } from '../shared/SaveDialog';
import { useListKeys } from '../../hooks/useListKeys';
import { useSaid } from '../../hooks/useSaid';
import { useSaveAction } from '../../hooks/useSaveAction';
import { plural, saveNote, saveNotes, type NotesFormat } from '../../lib/saveData';
import { alsoWords } from '../../lib/alsoSaved';
import { thatMatch } from '../../lib/chatDates';
import { noteDates } from '../../lib/notes';
import { matches } from '../../lib/search';
import Highlight from '../shared/Highlight';

// Notes start with their title, so the list's preview skips it.
function preview(note: { title: string; body: string }): string {
  const body = note.body || '';
  return note.title && body.startsWith(note.title) ? body.slice(note.title.length).trim() : body;
}

interface Note {
  note_id: number | string;
  title: string;
  body: string;
  created: string;
  modified: string;
  /** In the iPhone's Recently Deleted folder (absent from engines before it was told). */
  is_deleted?: boolean;
  /** Locked in Notes: its title is listed, its text is encrypted, so its body is empty. */
  is_locked?: boolean;
  /** The iPhone's folder it's in; null in the standard one and in Recently Deleted. */
  folder?: string | null;
}

/** The tag a note in Recently Deleted has, in the list and above the open note. */
function DeletedTag() {
  return <span className="px-2 py-0.5 rounded-full bg-sand text-xs text-text-secondary whitespace-nowrap">Recently Deleted</span>;
}

/** The tag a note locked in Notes has. In-app report OE-286: locked notes showed as blank. */
function LockedTag() {
  return <span className="px-2 py-0.5 rounded-full bg-sand text-xs text-text-secondary whitespace-nowrap">Locked</span>;
}

interface Props {
  udid: string;
  /** What the top search box holds; the list shows only notes that match. */
  query: string;
  /** Open this note instead of the newest one. */
  openNoteId?: number | string | null;
}

export default function NoteExplorer({ udid, query, openNoteId }: Props) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(false);
  // Why none of the notes could be read, and why only some of them could
  const [error, setError] = useState<string | null>(null);
  const [incomplete, setIncomplete] = useState<string | null>(null);
  const [selected, setSelected] = useState<Note | null>(null);
  // What the Save dialog is for: the open note, or the notes the list shows
  const [choosing, setChoosing] = useState<'shown' | 'one' | null>(null);
  const [saving, setSaving] = useState<'shown' | 'one'>('one');
  const [mode, setMode] = useState<'merged' | 'separate'>('merged');
  const { busy, run } = useSaveAction('notes');
  const listKeys = useListKeys();

  useEffect(() => {
    loadNotes();
  }, [udid]);

  async function loadNotes() {
    setLoading(true);
    setError(null);
    setIncomplete(null);
    try {
      const result = await sidecarCall<{ notes: Note[]; error?: string; incomplete?: string }>('list_notes', { udid });
      setNotes(result.notes);
      setError(result.error ?? null);
      setIncomplete(result.incomplete ?? null);
      // Open on the asked-for note, else the newest rather than an empty pane
      setSelected(result.notes.find(n => n.note_id === openNoteId) ?? result.notes[0] ?? null);
    } catch (e) {
      setNotes([]);
      setError((e as Error)?.message || String(e));
    } finally {
      setLoading(false);
    }
  }

  const filtered = useMemo(() => notes.filter(n => matches(query, n.title, n.folder, n.body)), [notes, query]);
  // The number leaves out the notes in Recently Deleted, as on the main page and the Timeline; the list has them, tagged
  const kept = (list: Note[]) => list.filter(n => !n.is_deleted).length;
  const [total, shown] = useMemo(() => [kept(notes), kept(filtered)], [notes, filtered]);

  // Save saves the notes the list shows (SaveButtons). Save note, above the open note, just that one.
  const toSave = choosing === 'one' ? (selected ? [selected] : []) : filtered.length < notes.length ? filtered : notes;

  function save(format: NotesFormat) {
    const what = choosing;
    setChoosing(null);
    if (!what) return;
    setSaving(what);
    const list = toSave;
    // The engine writes every format; the PDF is printed by Chromium from its print-ready page
    if (list.length === 1) {
      const note = list[0];
      run(() => saveNote(udid, note, format));
    } else if (list.length > 1) {
      const noteIds = list === notes ? undefined : list.map(n => n.note_id);
      run(() => saveNotes(udid, format, { noteIds, mode }));
    }
  }

  function saveTitle(): string {
    if (choosing === 'one' || toSave.length === 1) return `Save "${toSave[0]?.title || 'Untitled'}"`;
    return `Save ${toSave === notes ? 'all ' : ''}${plural(toSave.length, 'note')}${alsoWords('notes', toSave.length - kept(toSave), toSave.length)}`;
  }

  // None when all that's listed is in Recently Deleted, which each one says
  const count = shown > 0 || (total > 0 && filtered.length === 0) ? (query ? `${shown.toLocaleString()} of ${plural(total, 'note')}` : plural(total, 'note')) : undefined;
  const noneMatch = query ? `No notes match "${query}"` : 'No notes in this backup';
  // What a screen reader says by itself: how many a search leaves, and which note is open, which stands after all the others
  const said = useSaid([
    [loading || error ? null : filtered.length === 0 ? noneMatch
      : !count ? `${plural(filtered.length, 'note')} in Recently Deleted` : query ? `${count} ${thatMatch(query)}` : count],
    [selected && `${selected.title || 'Untitled'} is open`, selected?.note_id],
  ]);

  // A search that hides the open note opens the first one that matches
  useEffect(() => {
    if (selected && !filtered.includes(selected)) setSelected(filtered[0] ?? null);
  }, [filtered]);

  return (
    <div className="h-full flex flex-col">
      <PageHeader
        title="Notes"
        count={count}
        actions={(
          <SaveButtons
            onSave={() => setChoosing('shown')}
            opening={!query}
            what={plural(filtered.length, 'note')}
            busy={busy}
            busyScope={saving === 'one' ? null : 'shown'}
            disabled={filtered.length === 0}
          />
        )}
      />
      <span role="status" className="sr-only">{said}</span>
      <SomeUnreadable words={incomplete} area="notes" />
      {error ? (
        <EmptyState
          icon={NoteIcon}
          title="Couldn't read the notes"
          detail={<>{error}<div><ReportProblemButton error={error} area="notes" className="mt-2" /></div></>}
        />
      ) : <div className="flex-1 flex min-h-0">
        {/* Notes list */}
        <div {...listKeys} className="w-[300px] flex-shrink-0 border-r border-rule overflow-y-auto">
          {loading && (
            <div className="flex justify-center py-8 text-accent">
              <OrganicLoader size={56} />
            </div>
          )}
          {filtered.map((note) => (
            <button
              key={note.note_id}
              data-list-row=""
              onClick={() => setSelected(note)}
              aria-current={selected?.note_id === note.note_id ? 'true' : undefined}
              className={`w-full px-4 py-3 text-left border-b border-rule transition-colors ${
                selected?.note_id === note.note_id ? 'bg-accent-wash' : 'hover:bg-surface'
              }`}
            >
              <div className="text-sm font-medium text-text-primary truncate"><Highlight text={note.title || 'Untitled'} query={query} /></div>
              <div className="text-xs text-text-tertiary mt-0.5 flex items-center gap-1.5">
                <span className="truncate">{formatDate(note.modified)}{note.folder && <> · <Highlight text={note.folder} query={query} /></>}</span>
                {note.is_locked && <LockedTag />}
                {note.is_deleted && <DeletedTag />}
              </div>
              <div className="text-xs text-text-secondary line-clamp-2 mt-0.5"><Highlight text={preview(note)} query={query} around={30} /></div>
            </button>
          ))}
          {!loading && filtered.length === 0 && (
            <div className="text-center px-4 py-6 text-sm text-text-secondary">
              {noneMatch}
            </div>
          )}
        </div>

        {/* Note detail */}
        <div className="flex-1 flex flex-col min-w-0">
          {selected ? (
            <div className="flex-1 overflow-y-auto px-10 py-8">
              {/* The dates go under Save note when there's no room beside it, and it stays in its corner */}
              <div className="flex flex-wrap-reverse items-center justify-end gap-x-4 gap-y-2 mb-1">
                <div className="mr-auto min-w-0 text-sm text-text-tertiary flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span>{noteDates(selected).split(' · ').map((date, i) => <Fragment key={date}>{i > 0 && ' '}<span className="whitespace-nowrap">{i > 0 && '· '}{date}</span></Fragment>)}</span>
                  {selected.is_locked && <LockedTag />}
                  {selected.is_deleted && <DeletedTag />}
                </div>
                <SaveButton
                  onClick={() => setChoosing('one')}
                  busy={busy && saving === 'one'}
                  disabled={busy}
                  label="Save note"
                />
              </div>
              {selected.is_deleted && (
                <p className="text-sm text-text-secondary mb-3">
                  Deleted on the iPhone, but still in its Recently Deleted folder when this backup was made.
                </p>
              )}
              <h2 className="text-2xl text-text-primary mb-5"><Highlight text={selected.title || 'Untitled'} query={query} /></h2>
              {selected.is_locked && (
                <p className="text-sm text-text-secondary mb-3" style={{ maxWidth: 680 }}>
                  This note is locked in Notes. Its text is encrypted with the Notes password or the iPhone's passcode, so OpenExtract can't
                  read it. To save it, open the note on the iPhone, unlock it, tap More, then Remove, and make a new backup.
                </p>
              )}
              <div
                className="whitespace-pre-wrap text-text-primary"
                style={{
                  fontFamily: 'Fraunces, Newsreader, Georgia, serif',
                  fontSize: 17,
                  lineHeight: 1.7,
                  maxWidth: 680,
                }}
              >
                <Highlight text={preview(selected)} query={query} />
              </div>
            </div>
          ) : (
            !loading && <EmptyState icon={NoteIcon} title="Pick a note to read it" />
          )}
        </div>
      </div>}
      {choosing && toSave.length > 0 && (
        <SaveDialog
          title={saveTitle()}
          formats={[FORMATS.pdf, FORMATS.html, FORMATS.txt]}
          onSave={save}
          onCancel={() => setChoosing(null)}
        >
          {toSave.length > 1 && <ConversationModeChoice mode={mode} onChange={setMode} noun="note" />}
        </SaveDialog>
      )}
    </div>
  );
}
