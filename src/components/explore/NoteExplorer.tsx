import { useState, useEffect, useMemo } from 'react';
import { sidecarCall } from '../../lib/ipc';
import { NoteIcon } from '../shared/Icons';
import OrganicLoader from '../shared/OrganicLoader';
import { formatDate } from '../../lib/dates';
import PageHeader from '../shared/PageHeader';
import EmptyState from '../shared/EmptyState';
import SaveDialog, { ConversationModeChoice, FORMATS, SaveButton, SaveButtons, type SaveScope } from '../shared/SaveDialog';
import { useSaveAction } from '../../hooks/useSaveAction';
import { plural, saveNote, saveNotes, type NotesFormat } from '../../lib/saveData';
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
  const [selected, setSelected] = useState<Note | null>(null);
  // What the Save dialog is for: the open note, or the list (what it shows, or every note)
  const [choosing, setChoosing] = useState<SaveScope | 'one' | null>(null);
  const [saving, setSaving] = useState<SaveScope | 'one'>('one');
  const [mode, setMode] = useState<'merged' | 'separate'>('merged');
  const { busy, run } = useSaveAction('notes');

  useEffect(() => {
    loadNotes();
  }, [udid]);

  async function loadNotes() {
    setLoading(true);
    try {
      const result = await sidecarCall<{ notes: Note[] }>('list_notes', { udid });
      setNotes(result.notes);
      // Open on the asked-for note, else the newest rather than an empty pane
      setSelected(result.notes.find(n => n.note_id === openNoteId) ?? result.notes[0] ?? null);
    } finally {
      setLoading(false);
    }
  }

  const filtered = useMemo(() => notes.filter(n => matches(query, n.title, n.body)), [notes, query]);

  // Save saves the notes the list shows (the search); Save all, there while a search hides
  // some, every note (SaveButtons). Save note, above the open note, saves just that one.
  const narrowed = filtered.length < notes.length;
  const toSave = choosing === 'one' ? (selected ? [selected] : []) : choosing === 'shown' && narrowed ? filtered : notes;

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
    if (toSave === notes) return `Save all ${plural(notes.length, 'note')}`;
    return `Save ${plural(toSave.length, 'note')}`;
  }

  // A search that hides the open note opens the first one that matches
  useEffect(() => {
    if (selected && !filtered.includes(selected)) setSelected(filtered[0] ?? null);
  }, [filtered]);

  return (
    <div className="h-full flex flex-col">
      <PageHeader
        title="Notes"
        count={notes.length > 0 ? (query ? `${filtered.length.toLocaleString()} of ${plural(notes.length, 'note')}` : plural(notes.length, 'note')) : undefined}
        actions={(
          <SaveButtons
            onSave={setChoosing}
            narrowed={narrowed}
            busy={busy && saving !== 'one'}
            busyScope={saving === 'one' ? 'shown' : saving}
            disabled={filtered.length === 0 || (busy && saving === 'one')}
          />
        )}
      />
      <div className="flex-1 flex min-h-0">
        {/* Notes list */}
        <div className="w-[300px] flex-shrink-0 border-r border-rule overflow-y-auto">
          {loading && (
            <div className="flex justify-center py-8 text-accent">
              <OrganicLoader size={56} />
            </div>
          )}
          {filtered.map((note) => (
            <button
              key={note.note_id}
              onClick={() => setSelected(note)}
              aria-current={selected?.note_id === note.note_id ? 'true' : undefined}
              className={`w-full px-4 py-3 text-left border-b border-rule transition-colors ${
                selected?.note_id === note.note_id ? 'bg-accent-wash' : 'hover:bg-surface'
              }`}
            >
              <div className="text-sm font-medium text-text-primary truncate"><Highlight text={note.title || 'Untitled'} query={query} /></div>
              <div className="text-xs text-text-tertiary mt-0.5 flex items-center gap-1.5">
                {formatDate(note.modified)}
                {note.is_locked && <LockedTag />}
                {note.is_deleted && <DeletedTag />}
              </div>
              <div className="text-xs text-text-secondary line-clamp-2 mt-0.5"><Highlight text={preview(note)} query={query} around={30} /></div>
            </button>
          ))}
          {!loading && filtered.length === 0 && (
            <div className="text-center px-4 py-6 text-sm text-text-secondary">
              {query ? `No notes match "${query}"` : 'No notes in this backup'}
            </div>
          )}
        </div>

        {/* Note detail */}
        <div className="flex-1 flex flex-col min-w-0">
          {selected ? (
            <div className="flex-1 overflow-y-auto px-10 py-8">
              <div className="flex items-start justify-between gap-4 mb-1">
                <div className="text-sm text-text-tertiary flex items-center gap-2 pt-2">
                  Edited {formatDate(selected.modified)}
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
      </div>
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
