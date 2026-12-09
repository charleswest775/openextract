"""A picture, drawing or scan in a note reads as a word on the Notes screen and in
every save, not as a stray symbol.

Notes keeps each attachment as U+FFFC (the object replacement character) in the
note's text. The engine used to pass that character on, so the Notes screen,
the PDF, the web page and the .txt all showed a box or an odd symbol where the
picture was. ios-backup-core now puts "[Picture]", "[Drawing]"... there.

Needs ios-backup-core's backupgen (to write the note): skipped without it.
"""

import importlib
import os
import random
import sqlite3
import sys
from datetime import datetime, timezone
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", ".."))
from corpus.synthetic import backupgen_root  # noqa: E402
from notes import NoteExtractor  # noqa: E402
from rpc_contract_support import skip_or_fail  # noqa: E402

A = "￼"


def _notestore(path):
    root = backupgen_root()
    if root is None:
        skip_or_fail("ios-backup-core's backupgen wasn't found; set OPENEXTRACT_IOS_BACKUP_CORE")
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))
    note_data = importlib.import_module("backupgen.writers.notes").note_data
    lines = [("Garden", None, None), (f"Roses in June {A}", None, None), (f"Plan {A}", None, None)]
    data = note_data(lines, datetime(2026, 6, 1, tzinfo=timezone.utc), random.Random(1),
                     (("P1", "public.heic"), ("D1", "com.apple.paper")))
    conn = sqlite3.connect(path)
    conn.executescript("""
        CREATE TABLE ZICCLOUDSYNCINGOBJECT (Z_PK INTEGER PRIMARY KEY, ZTITLE1 TEXT, ZSNIPPET TEXT,
            ZCREATIONDATE3 REAL, ZMODIFICATIONDATE1 REAL);
        CREATE TABLE ZICNOTEDATA (Z_PK INTEGER PRIMARY KEY, ZNOTE INTEGER, ZDATA BLOB);
    """)
    conn.execute("INSERT INTO ZICCLOUDSYNCINGOBJECT VALUES (1, 'Garden', NULL, 800000000.0, 800000000.0)")
    conn.execute("INSERT INTO ZICNOTEDATA (ZNOTE, ZDATA) VALUES (1, ?)", (data,))
    conn.commit()
    conn.close()


def test_a_note_with_a_picture_shows_and_saves_words(tmp_path):
    store = str(tmp_path / "NoteStore.sqlite")
    _notestore(store)
    ext = NoteExtractor()
    notes = ext._inner._parse_notestore(store)
    # What the Notes screen shows
    assert notes[0]["body"] == "Garden\nRoses in June [Picture]\nPlan [Drawing]"

    ext.local_tz = timezone.utc
    out = tmp_path / "saved"
    with mock.patch.object(ext, "list_notes", return_value={"notes": notes}):
        for fmt in ("txt", "html", "pdf_source"):
            result = ext.export_notes(None, [1], fmt, str(out))
            assert result["status"] == "ok", result
            saved = open(result["files"][0], encoding="utf-8").read()
            assert A not in saved, fmt
            assert "[Picture]" in saved and "[Drawing]" in saved, fmt
