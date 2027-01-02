"""
Notes adapter.

Delegates ``list_notes`` to ``ios_backup_core.extractors.notes.NoteExtractor``
and keeps openextract's export: one file per note, or every note asked for in
one file, as plain text, a web page, or the print-ready page Electron prints
to a PDF (record_document.py). A saved note's Created and Modified dates read
"Jul 5, 2024, 9:10 AM" in the computer's time zone (local_dates.py); the
library gives them in UTC.
"""


from typing import Optional

from ios_backup_core.extractors.notes import NoteExtractor as _CoreNoteExtractor

from export_progress import ExportProgress, ProgressCallback
from local_dates import readable_date
from record_document import (
    RecordDocument,
    Section,
    file_base,
    no_room_for,
    plural,
    unused_path,
    write_document,
)
from save_files import SaveStopped, make_folder, new_page

# 'pdf' is the old PDF drawn by reportlab in the engine, kept so older callers
# still work; the app prints 'pdf_source' with Chromium instead (one look with
# every other PDF, every alphabet and emoji, lines wrapped between words).
FORMATS = ("pdf_source", "html", "txt", "pdf")
MODES = ("separate", "merged")

# What a saved note in the iPhone's Recently Deleted folder says it is
RECENTLY_DELETED = "Recently Deleted"

# What a saved note that's locked in Notes says in place of its text, which a backup holds
# encrypted with the note's password (in-app report OE-286: such notes saved as blank)
LOCKED_NOTE = (
    "Locked in Notes. Its text is encrypted with the Notes password or the iPhone's passcode, so OpenExtract can't read it. "
    "To save it, open the note on the iPhone, unlock it, tap More, then Remove, and make a new backup."
)

# The one file a merged save writes ("Notes.txt", or "Notes (2).txt" beside an earlier one)
MERGED_NAME = "Notes"


def _folder(note: dict) -> str:
    """The iPhone's folder a note is in, as the Notes screen says it: "" for the standard one."""
    return RECENTLY_DELETED if note.get("is_deleted") else note.get("folder") or ""


def _deleted(notes: list) -> int:
    """How many of these are in the iPhone's Recently Deleted folder."""
    return sum(1 for n in notes if n.get("is_deleted"))


class NoteExtractor:
    """Adapter wrapping the ios-backup-core NoteExtractor."""

    # The time zone saved notes' dates are shown in; None is this computer's.
    local_tz = None

    def __init__(self):
        self._inner = _CoreNoteExtractor()

    def list_notes(self, backup) -> dict:
        return self._inner.list_notes(backup)

    # ── openextract-only: export ─────────────────────────────────────────────

    @staticmethod
    def _text(note) -> str:
        """The note as written, or for a locked note what it is and how to save it."""
        return LOCKED_NOTE if note.get("is_locked") else note.get("body") or ""

    def export_notes(self, backup, note_ids, format: str, output_dir: str, mode: str = "separate",
                     on_progress: Optional[ProgressCallback] = None):
        """Save notes into ``output_dir``: those in ``note_ids`` (every note when
        it's None), one file each ('separate') or all in one ('merged').

        format: 'txt', 'html', 'pdf_source' or 'pdf' (reportlab). Returns
        {status: 'ok', exported: [paths], files: [paths], count, recently_deleted}
        (how many of those saved are in Recently Deleted) plus, merged, file; an unknown format or mode is {error}; no matching note is
        {status: 'error', message}. Never overwrites a file. ``on_progress`` hears
        how many are done, when each gets its own file (export_progress.py).
        """
        fmt = str(format or "").lower()
        if fmt not in FORMATS:
            return {"error": f"Unsupported format: {format}"}
        if mode not in MODES:
            return {"error": f"Unsupported mode: {mode}"}

        all_notes_res = self.list_notes(backup)
        all_notes = all_notes_res.get("notes", []) if isinstance(all_notes_res, dict) else all_notes_res
        if note_ids is None:
            notes = list(all_notes)
        else:
            wanted = set(note_ids)
            notes = [n for n in all_notes if n["note_id"] in wanted]
        if not notes:
            unreadable = isinstance(all_notes_res, dict) and all_notes_res.get("error")
            return {"status": "error", "message": unreadable or "No matching notes found."}

        files: list = []
        try:
            make_folder(output_dir, no_room_for(fmt))
            if mode == "merged":
                files.append(self._write(notes, output_dir, MERGED_NAME, fmt, merged=True))
            else:
                progress = ExportProgress(on_progress, len(notes))
                for done, note in enumerate(notes):
                    progress.update(done, 0)
                    base = file_base(note.get("title"), f"Note_{note['note_id']}", 50)
                    files.append(self._write([note], output_dir, base, fmt))
        except SaveStopped as e:
            # No room, or the folder gone or not allowed: the notes saved before it are whole
            # (a PDF's pages are only staged, so none of those is saved yet)
            return {"status": "error", "message": str(e if fmt == "pdf_source" else e.after(len(files), "note"))}
        except ImportError:
            return {"status": "error", "message": "reportlab is required for PDF export."}
        except Exception as e:  # noqa: BLE001 - the save's failure is the answer
            return {"status": "error", "message": f"Export failed: {e}"}

        result = {"status": "ok", "exported": files, "files": files, "count": len(notes), "recently_deleted": _deleted(notes)}
        if mode == "merged":
            result["file"] = files[0]
        return result

    # ── Writers ──────────────────────────────────────────────────────────────

    def _dates(self, note) -> tuple:
        return (readable_date(note.get("created"), self.local_tz),
                readable_date(note.get("modified"), self.local_tz))

    def _write(self, notes: list, output_dir: str, base: str, fmt: str, merged: bool = False) -> str:
        if fmt == "txt":
            path = unused_path(output_dir, base, ".txt")
            with new_page(path) as f:  # named once whole, as every file a save writes
                f.write(("\n\n" + "-" * 60 + "\n\n").join(self._note_text(n) for n in notes))
            return path
        if fmt == "pdf":
            path = unused_path(output_dir, base, ".pdf")
            with new_page(path, binary=True) as f:
                self._write_reportlab_pdf(f, notes)
            return path
        return write_document(self._document(notes, merged), output_dir, base, fmt)

    def _note_text(self, note) -> str:
        """The plain-text layout every saved note has had (and the app's own
        notes file had): a header, a rule, then the note as written."""
        created, modified = self._dates(note)
        folder = f"Folder: {_folder(note)}\n" if _folder(note) else ""
        return (f"Title: {note['title']}\nCreated: {created}\nModified: {modified}\n{folder}"
                + "=" * 40 + "\n\n" + self._text(note))

    def _document(self, notes: list, merged: bool) -> RecordDocument:
        """One note: its title on top, its dates, its text. Several: "Notes",
        then each under its own title."""
        def body(note) -> str:
            # A note starts with its title, which is already the heading (the Notes screen skips it too)
            text = self._text(note)
            title = note.get("title") or ""
            return text[len(title):].lstrip("\n") if title and text.startswith(title) else text

        def dates(note) -> str:
            created, modified = self._dates(note)
            return " · ".join(filter(None, [f"Created {created}", f"Edited {modified}", _folder(note)]))

        if not merged:
            note = notes[0]
            return RecordDocument(title=note.get("title") or "Untitled", summary=dates(note),
                                  sections=[Section(text=body(note))])
        # The Notes screen counts only the others (stats.py)
        deleted = _deleted(notes)
        return RecordDocument(
            title="Notes",
            summary=plural(len(notes), "note") + (f", with {deleted:,} from {RECENTLY_DELETED}" if 0 < deleted < len(notes) else ""),
            sections=[Section(heading=n.get("title") or "Untitled", meta=dates(n), text=body(n)) for n in notes],
        )

    def _write_reportlab_pdf(self, out, notes: list) -> None:
        """The old engine-drawn PDF: Helvetica, one page or more per note, into ``out`` (a path or a file)."""
        from reportlab.lib.pagesizes import letter
        from reportlab.pdfgen import canvas

        c = canvas.Canvas(out, pagesize=letter)
        width, height = letter
        for i, note in enumerate(notes):
            if i:
                c.showPage()
            created, modified = self._dates(note)
            c.setFont("Helvetica-Bold", 14)
            c.drawString(50, height - 50, note["title"])

            c.setFont("Helvetica", 10)
            c.drawString(50, height - 70, f"Created: {created}")
            c.drawString(50, height - 85, f"Modified: {modified}")
            y = height - 120
            if _folder(note):
                c.drawString(50, height - 100, f"Folder: {_folder(note)}")
                y -= 15

            c.setFont("Helvetica", 11)
            for line in self._text(note).split("\n"):
                wrapped = [line[i:i + 80] for i in range(0, len(line) or 1, 80)]
                for wline in wrapped:
                    if y < 50:
                        c.showPage()
                        c.setFont("Helvetica", 11)
                        y = height - 50
                    c.drawString(50, y, wline)
                    y -= 15
        c.save()
