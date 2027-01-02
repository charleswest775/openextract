"""
Every save, when the drive it's saving to fills up (OE-329), whatever it saves.

In-app report OE-329: a Photos save to a full drive said "Saved 30 photos;
3,912 couldn't be saved". Only running out of room to decrypt stopped a save;
running out of room in the folder was counted as one more photo that couldn't
be saved, thousands of times over. Charles's rule (2026-12-17): it doesn't
matter what is being saved, every save stops cleanly then, in one plain "no
room" message that says how many were saved before it.

What must hold for each save, run here through the engine's JSON-RPC handler
against generated backups, with the drive filling part of the way into a file:

  * it stops: nothing more is tried once the drive is full;
  * it says so in plain words (save_files.NO_ROOM, or NO_ROOM_FOR_PDF for a
    PDF's page, which is made on this computer) and how many it saved before
    that, never "[Errno 28]" or a count of files that couldn't be saved;
  * no file is left cut short, under its own name or any other.

test_every_save_has_a_full_drive_case walks the engine's method table, so a
new save can't be added without a case here, and without the rule
(save_files.stops_save) it fails that case.
"""

from __future__ import annotations

import errno
import inspect
import io
import os
import re
import stat
import sys
from contextlib import redirect_stdout
from dataclasses import dataclass, field
from functools import cached_property
from pathlib import Path
from typing import Callable, Optional

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
import calendar_backup  # noqa: E402
import files_backup  # noqa: E402
import voice_memos_backup  # noqa: E402
import whatsapp_backup as wb  # noqa: E402
from full_drive import FullDrive  # noqa: E402
from rpc_contract_support import (  # noqa: E402
    EINSTEIN,
    MAREN,
    MAREN_ENCRYPTED,
    ContractRuntime,
    engine_methods,
    generated_backup,
    load_engine_module,
)
from save_files import (  # noqa: E402
    NO_ROOM,
    NO_ROOM_FOR_PDF,
    NOT_ALLOWED,
    UNFINISHED,
    SaveStopped,
    make_folder,
    saving_into,
    stops_save,
)


# ── The backups, open in an engine in this process ───────────────────────────

class Opened:
    """One backup open in an engine of its own (python/main.py's SidecarServer, in this process)."""

    def __init__(self, backup_dir, udid: str, password: Optional[str] = None, plan=None):
        self.udid = udid
        self.plan = plan
        with redirect_stdout(io.StringIO()):
            self.server = load_engine_module().SidecarServer()
        opened = self.request("open_backup", backup_dir=str(backup_dir), password=password)
        assert opened.get("result", {}).get("status") == "open", opened

    def request(self, method: str, **params) -> dict:
        """The engine's whole response: ``{"result": ...}`` or ``{"error": ...}``."""
        with redirect_stdout(io.StringIO()):  # progress notifications
            return self.server.handle_request({"id": 1, "method": method, "params": {"udid": self.udid, **params}})

    def rpc(self, method: str, **params):
        response = self.request(method, **params)
        assert "result" in response, response
        return response["result"]

    @cached_property
    def chats_by_files(self) -> list:
        """Messages conversations, the one with most files sent first."""
        found = []
        for c in self.rpc("list_conversations")["conversations"]:
            page = self.rpc("get_messages", chat_id=c["chat_id"], offset=0, limit=5000)
            files = sum(1 for m in page["messages"] for a in m.get("attachments") or []
                        if a.get("available") is not False)
            found.append((files, c["chat_id"]))
        return [chat_id for _, chat_id in sorted(found, reverse=True)]


class Backups:
    """The backups the cases save from, each opened once, on first use."""

    def __init__(self, tmp_factory):
        self._runtime = ContractRuntime(tmp_factory)
        self._open: dict = {}

    def _get(self, key, make):
        if key not in self._open:
            self._open[key] = make()
        return self._open[key]

    def _generated(self, key):
        item, backup_dir = generated_backup(key)
        return Opened(backup_dir, item.udid, item.password)

    @staticmethod
    def _plan(plan):
        return Opened(plan.backup_dir, plan.udid, getattr(plan, "password", None), plan)

    @property
    def maren(self) -> Opened:
        return self._get("maren", lambda: self._generated(MAREN))

    @property
    def maren_encrypted(self) -> Opened:  # the one with web history (History.db is only in encrypted backups)
        return self._get("maren-encrypted", lambda: self._generated(MAREN_ENCRYPTED))

    @property
    def einstein(self) -> Opened:
        return self._get("einstein", lambda: self._generated(EINSTEIN))

    @property
    def whatsapp(self) -> Opened:
        return self._get("whatsapp", lambda: self._plan(self._runtime.whatsapp_plan()))

    @property
    def podcasts(self) -> Opened:
        return self._get("podcasts", lambda: self._plan(self._runtime.podcast_plan()))

    @property
    def voice_memos(self) -> Opened:
        return self._get("voice-memos", lambda: self._plan(
            self._runtime._library_plan("voice-memos", voice_memos_backup, False)))

    @property
    def calendar(self) -> Opened:
        return self._get("calendar", lambda: self._plan(
            self._runtime._library_plan("calendar", calendar_backup, False)))

    @property
    def files(self) -> Opened:
        return self._get("files", lambda: self._plan(self._runtime._library_plan("files", files_backup, False)))

    @property
    def recovery(self) -> Opened:
        return self._get("recovery", lambda: self._plan(self._runtime.recovery_plan()))


@pytest.fixture(scope="module")
def backups(tmp_path_factory):
    return Backups(tmp_path_factory)


# ── The cases: every save, in each way it writes ─────────────────────────────

def _no_room(more: str = "", pdf: bool = False) -> str:
    """The message, as a pattern: the plain "no room" sentence, then what was saved before it."""
    return re.escape(NO_ROOM_FOR_PDF if pdf else NO_ROOM) + (re.escape(" " + more) if more else "")


@dataclass
class Case:
    """One save: ``params(backups, out)`` gives its params; ``whole`` files fit before the drive fills."""
    method: str
    name: str
    params: Callable
    whole: int
    expect: str  # a pattern for the whole message
    # Anything more to check once it has stopped: (backups, out, result)
    check: Optional[Callable] = None
    marks: list = field(default_factory=list)

    @property
    def id(self) -> str:
        return f"{self.method}-{self.name}"


def _photo_options(**more):
    return {"include_videos": True, "format": "original",
            "folder_structure": "flat", "include_metadata_sidecar": False, "album_id": "__library__", **more}


def _nothing_in(_backups, out, _response):
    """A save that is one thing (a page and its files, a bundle, a pair of lists) is whole or not there."""
    assert sorted(str(p.relative_to(out)) for p in out.rglob("*")) == [], "what this save made is taken back"


def _a_pdf(out) -> dict:
    """What the app asks for a PDF: its page on this computer, the files it can't show in the chosen folder."""
    staging = out.parent / "staging"
    staging.mkdir()
    return dict(format="pdf_source", output_dir=str(staging), media_dir=str(out), media_unfinished=".1a2b3c4d.partial")


CASES = [
    # Messages: one conversation in each format, several, and merged
    Case("export_conversation", "html", lambda b, out: dict(
        chat_id=b.maren.chats_by_files[0], format="html", output_dir=str(out), display_name="Switchbacks"),
        whole=3, expect=_no_room(), check=_nothing_in),
    Case("export_conversation", "txt", lambda b, out: dict(
        chat_id=b.maren.chats_by_files[0], format="txt", output_dir=str(out)), whole=0, expect=_no_room()),
    Case("export_conversation", "csv", lambda b, out: dict(
        chat_id=b.maren.chats_by_files[0], format="csv", output_dir=str(out)), whole=0, expect=_no_room()),
    Case("export_conversation", "pdf_source", lambda b, out: dict(
        chat_id=b.maren.chats_by_files[0], format="pdf_source", output_dir=str(out)),
        whole=2, expect=_no_room(pdf=True)),
    Case("export_conversations", "txt", lambda b, out: dict(
        chat_ids=b.maren.chats_by_files[:3], format="txt", output_dir=str(out)),
        whole=2, expect=_no_room("The 2 conversations saved before that are complete.")),
    Case("export_conversations", "html", lambda b, out: dict(
        chat_ids=b.maren.chats_by_files[-3:], format="html", output_dir=str(out)),
        whole=1, expect=_no_room("The conversation saved before that is complete.")),
    Case("export_conversations", "merged-csv", lambda b, out: dict(
        chat_ids=b.maren.chats_by_files[:3], format="csv", mode="merged", output_dir=str(out)),
        whole=0, expect=_no_room()),
    # WhatsApp
    Case("export_whatsapp_chat", "html", lambda b, out: dict(
        chat_id=wb.CHAT_RILEY, format="html", output_dir=str(out), display_name=wb.RILEY_NAME),
        whole=1, expect=_no_room(), check=_nothing_in),
    # (Maren's Messages have only photos, which a PDF shows: test_pdf_files_beside.py has those)
    Case("export_whatsapp_chat", "files-beside-a-pdf", lambda b, out: dict(
        chat_id=wb.CHAT_RILEY, **_a_pdf(out)), whole=1, expect=_no_room(), check=_nothing_in),
    Case("export_whatsapp_chats", "files-beside-one-pdf", lambda b, out: dict(
        chat_ids=[wb.CHAT_RILEY, wb.CHAT_GROUP], mode="merged", **_a_pdf(out)),
        whole=1, expect=_no_room(), check=_nothing_in),
    Case("export_whatsapp_chat", "txt", lambda b, out: dict(
        chat_id=wb.CHAT_RILEY, format="txt", output_dir=str(out)), whole=0, expect=_no_room()),
    Case("export_whatsapp_chats", "csv", lambda b, out: dict(
        chat_ids=[wb.CHAT_RILEY, wb.CHAT_GROUP], format="csv", output_dir=str(out)),
        whole=1, expect=_no_room("The chat saved before that is complete.")),
    Case("export_whatsapp_chats", "merged-txt", lambda b, out: dict(
        chat_ids=[wb.CHAT_RILEY, wb.CHAT_GROUP], format="txt", mode="merged", output_dir=str(out)),
        whole=0, expect=_no_room()),
    # A chat's files (its Media view)
    Case("save_chat_media", "messages", lambda b, out: dict(
        source="messages", chat_id=b.maren.chats_by_files[0], output_dir=str(out), chat_name="Switchbacks"),
        whole=2, expect=_no_room("The 2 files saved before that are complete.")),
    Case("save_chat_media", "whatsapp", lambda b, out: dict(
        source="whatsapp", chat_id=wb.CHAT_RILEY, output_dir=str(out), chat_name=wb.RILEY_NAME),
        whole=1, expect=_no_room("The file saved before that is complete.")),
    # Only the photos and videos of several chats
    Case("save_chat_pictures", "messages", lambda b, out: dict(
        chat_ids=b.maren.chats_by_files[:3], output_dir=str(out)),
        whole=2, expect=_no_room("The 2 files saved before that are complete.")),
    Case("save_chat_pictures", "whatsapp", lambda b, out: dict(
        whatsapp_chat_ids=[wb.CHAT_RILEY], output_dir=str(out)), whole=0, expect=_no_room()),
    # Photos (OE-329)
    Case("export_photos", "flat", lambda b, out: dict(output_dir=str(out), options=_photo_options()),
         whole=3, expect=_no_room("The 3 photos saved before that are complete.")),
    Case("export_photos", "by-date", lambda b, out: dict(
        output_dir=str(out), options=_photo_options(folder_structure="by_date")),
        whole=30, expect=_no_room("The 30 photos saved before that are complete.")),
    Case("export_photos", "one-folder", lambda b, out: dict(
        output_dir=str(out), options=_photo_options(album_id="__favorites__", folder="Favorites")),
        whole=3, expect=_no_room("The 3 photos saved before that are complete.")),
    Case("export_photos", "with-details", lambda b, out: dict(
        output_dir=str(out), options=_photo_options(include_metadata_sidecar=True)),
        # Photo, its details, photo, then no room for the second one's details: both photos are whole
        whole=3, expect=_no_room("The 2 photos saved before that are complete.")),
    Case("export_photos", "first", lambda b, out: dict(output_dir=str(out), options=_photo_options()),
         whole=0, expect=_no_room()),
    # Voicemail: the list, then each recording twice (the original, the MP3)
    Case("export_voicemails", "all", lambda b, out: dict(output_dir=str(out)),
         whole=5, expect=_no_room("The 2 voicemail recordings saved before that are complete.")),
    # Call history, web history, notes, recovered messages: one file each
    Case("export_calls", "csv", lambda b, out: dict(output_dir=str(out), format="csv"), whole=0, expect=_no_room()),
    Case("export_calls", "html", lambda b, out: dict(output_dir=str(out), format="html"), whole=0, expect=_no_room()),
    Case("export_calls", "pdf_source", lambda b, out: dict(output_dir=str(out), format="pdf_source"),
         whole=0, expect=_no_room(pdf=True)),
    Case("export_browser_history", "csv", lambda b, out: dict(output_dir=str(out), format="csv"),
         whole=0, expect=_no_room()),
    Case("export_browser_history", "txt", lambda b, out: dict(output_dir=str(out), format="txt"),
         whole=0, expect=_no_room()),
    Case("export_notes", "separate-txt", lambda b, out: dict(
        note_ids=[n["note_id"] for n in b.maren.rpc("list_notes")["notes"][:4]], format="txt", output_dir=str(out)),
        whole=3, expect=_no_room("The 3 notes saved before that are complete.")),
    Case("export_notes", "merged-html", lambda b, out: dict(format="html", mode="merged", output_dir=str(out)),
         whole=0, expect=_no_room()),
    Case("export_notes", "pdf", lambda b, out: dict(format="pdf", mode="merged", output_dir=str(out)),
         whole=0, expect=_no_room()),
    Case("export_notes", "pdf_source", lambda b, out: dict(format="pdf_source", output_dir=str(out)),
         whole=2, expect=_no_room(pdf=True)),
    Case("export_recovered_messages", "csv", lambda b, out: dict(format="csv", output_dir=str(out)),
         whole=0, expect=_no_room()),
    Case("export_recovered_messages", "html", lambda b, out: dict(format="html", output_dir=str(out)),
         whole=0, expect=_no_room()),
    Case("export_recovered_messages", "pdf", lambda b, out: dict(format="pdf", output_dir=str(out)),
         whole=0, expect=_no_room()),
    # Everything with one person
    Case("export_person", "html", lambda b, out: dict(
        chat_ids=b.maren.chats_by_files[1:2], format="html", output_dir=str(out), display_name="Karin"),
        whole=2, expect=_no_room(), check=_nothing_in),
    Case("export_person", "csv", lambda b, out: dict(
        chat_ids=b.maren.chats_by_files[1:2], format="csv", output_dir=str(out), display_name="Karin"),
        whole=0, expect=_no_room(), check=_nothing_in),
    Case("export_person", "files-beside-a-pdf", lambda b, out: dict(
        chat_ids=b.maren.chats_by_files[1:2], display_name="Karin", **_a_pdf(out)),
        whole=2, expect=_no_room(), check=_nothing_in),
    # The data bundle: whole or not there at all
    Case("export_bundle", "with-files", lambda b, out: dict(output_dir=str(out)),
         whole=4, expect=_no_room(), check=_nothing_in),
    # Podcasts, Voice Memos, Calendar
    Case("export_podcasts", "opml", lambda b, out: dict(output_dir=str(out), format="opml"),
         whole=0, expect=_no_room()),
    Case("export_podcasts", "csv-pair", lambda b, out: dict(output_dir=str(out), format="csv"),
         # The shows' list fits, the episodes' doesn't: never half of the pair
         whole=1, expect=_no_room(), check=_nothing_in),
    Case("export_voice_memos", "recordings", lambda b, out: dict(output_dir=str(out), format="recordings"),
         whole=1, expect=_no_room("The voice memo saved before that is complete.")),
    Case("export_voice_memos", "csv", lambda b, out: dict(output_dir=str(out), format="csv"),
         whole=0, expect=_no_room()),
    Case("export_calendar", "ics-folder", lambda b, out: dict(output_dir=str(out), format="ics"),
         whole=1, expect=_no_room("The calendar saved before that is complete.")),
    Case("export_calendar", "csv", lambda b, out: dict(output_dir=str(out), format="csv"),
         whole=0, expect=_no_room()),
    # The Files app's files: the empty one takes no room, so it's saved besides the three that fit
    Case("export_files", "all", lambda b, out: dict(output_dir=str(out)),
         whole=3, expect=_no_room("The 4 files saved before that are complete.")),
    # The Timeline's text file
    Case("write_file", "text", lambda b, out: dict(path=str(out / "Timeline.txt"), content="x" * 5000),
         whole=0, expect=_no_room(), check=_nothing_in),
]

# The backup each method saves from
SOURCE = {
    "export_whatsapp_chat": "whatsapp", "export_whatsapp_chats": "whatsapp",
    "export_browser_history": "maren_encrypted", "export_recovered_messages": "recovery",
    "export_podcasts": "podcasts", "export_voice_memos": "voice_memos", "export_calendar": "calendar",
    "export_files": "files",
}


def _source(case: Case) -> str:
    if case.method in ("save_chat_media", "save_chat_pictures") and case.name == "whatsapp":
        return "whatsapp"
    return SOURCE.get(case.method, "maren")


def _the_window_says_it_stopped(method: str, response: dict) -> bool:
    """Whether the window takes this answer for a save that didn't finish and shows its message
    in place of any counts (src/lib/saveData.ts: checkEngineResult, and saveChatMedia, savePictures
    and savePerson, which stop at any error)."""
    if "error" in response:  # the engine's JSON-RPC error: sidecarCall throws it
        return True
    r = response["result"] or {}
    if method in ("save_chat_media", "save_chat_pictures", "export_person"):
        return bool(r.get("error"))
    return (r.get("success") is False or r.get("status") == "error"
            or bool(r.get("error") and (len(r) == 1 or r.get("empty_reason"))))


def _message(response: dict) -> Optional[str]:
    """What the app shows for a save that didn't finish, from any of the shapes saves answer in."""
    if "error" in response:
        return response["error"]["message"]
    result = response["result"] or {}
    if result.get("error"):
        return result["error"]
    if result.get("status") == "error":
        return result.get("message")
    return None


# ── The guard: no save without a case ─────────────────────────────────────────

# Methods that write where they're told but don't save a backup's contents, and why they're not here
NOT_SAVES = {
    # A new backup of the iPhone, not a save: it stops with its own message, and keeps the
    # backup from before, when the drive fills (device_backup._is_disk_full)
    "backup.start",
}


def _writes_where_asked(name: str, handler) -> bool:
    source = inspect.getsource(handler)
    return name.startswith(("export_", "save_", "write_")) or '"output_dir"' in source or "output_dir=" in source


def test_every_save_has_a_full_drive_case():
    main = load_engine_module()
    saves = {name for name, handler in engine_methods().items()
             if _writes_where_asked(name, handler) and name not in NOT_SAVES}
    misnamed = sorted(name for name in saves if not main.is_save(name))
    assert not misnamed, (
        f"{misnamed} write into a folder the person chose but aren't named export_…, save_… or write_…, "
        "so the engine's full-drive backstop (main.is_save) passes them by. Rename them.")
    covered = {case.method for case in CASES}
    missing = sorted(saves - covered)
    assert not missing, (
        f"{missing} save into a folder but have no case in CASES here. Every save must stop on a full "
        "drive in plain words (OE-329): write each file with save_files.new_page, or put each of many in "
        "save_files.saving_into and stop at SaveStopped (SaveStopped.after says how many were saved), "
        "then add a case.")
    assert not covered - saves, f"cases for methods the engine no longer has: {sorted(covered - saves)}"


# ── Each save, on a drive that fills up ──────────────────────────────────────

@pytest.mark.parametrize("case", CASES, ids=[c.id for c in CASES])
def test_a_full_drive_stops_the_save_in_plain_words(case, backups, tmp_path, monkeypatch):
    opened = getattr(backups, _source(case))
    out = tmp_path / "chosen"
    out.mkdir()
    params = case.params(backups, out)

    drive = FullDrive(monkeypatch, out, whole=case.whole)
    response = opened.request(case.method, **params)
    monkeypatch.undo()

    assert drive.filled, f"{case.id}: the save finished before the drive filled ({drive.started} files); " \
                         f"give it less room: {response}"
    message = _message(response)
    assert message is not None, f"{case.id}: the save said it worked on a full drive: {response}"
    assert _the_window_says_it_stopped(case.method, response), \
        f"{case.id}: the window would show this as a save that worked: {response}"
    assert re.fullmatch(case.expect, message), f"{case.id}: {message!r}"
    assert drive.refused == 0, f"{case.id}: the save went on after the drive was full ({drive.refused} more writes)"
    assert drive.left_behind(out) == [], f"{case.id}: a file was left cut short"
    if case.check:
        case.check(backups, out, response)


def test_oe_329_photos_never_count_a_full_drive_as_photos_that_couldnt_be_saved(backups, tmp_path, monkeypatch):
    """The report itself: a whole library to a drive with room for 30 photos."""
    out = tmp_path / "chosen"
    out.mkdir()
    FullDrive(monkeypatch, out, whole=30)
    response = backups.maren.request("export_photos", output_dir=str(out), options=_photo_options())
    monkeypatch.undo()
    assert response == {"id": 1, "result": {"error": f"{NO_ROOM} The 30 photos saved before that are complete."}}
    assert len([p for p in out.iterdir() if p.is_file()]) == 30


def test_windows_disk_full_stops_a_save_too(backups, tmp_path, monkeypatch):
    """Windows' ERROR_DISK_FULL (112), however Python maps it to an errno."""
    out = tmp_path / "chosen"
    out.mkdir()
    FullDrive(monkeypatch, out, whole=2, error=errno.EINVAL, winerror=112)
    response = backups.maren.request("export_photos", output_dir=str(out), options=_photo_options())
    monkeypatch.undo()
    assert _message(response) == f"{NO_ROOM} The 2 photos saved before that are complete."


def test_a_drive_unplugged_part_way_stops_the_save(backups, tmp_path, monkeypatch):
    """The folder gone (its drive unplugged) is the save's problem too, not one photo after another's."""
    out = tmp_path / "chosen"
    out.mkdir()
    drive = FullDrive(monkeypatch, out, whole=3, error=errno.EIO)
    real_isdir = os.path.isdir
    monkeypatch.setattr(os.path, "isdir", lambda p: False if drive.filled and Path(p) == out else real_isdir(p))
    response = backups.maren.request("export_photos", output_dir=str(out), options=_photo_options())
    monkeypatch.undo()
    assert _message(response) == f"{UNFINISHED} The 3 photos saved before that are complete."
    assert drive.refused == 0


def test_one_photo_that_cant_be_named_there_is_counted_and_the_save_goes_on(backups, tmp_path, monkeypatch):
    """Not every failure is the drive's: a name that drive won't take costs that one photo."""
    out = tmp_path / "chosen"
    out.mkdir()
    real_open = open
    refused = []

    def picky(file, mode="r", *args, **kwargs):
        if not refused and isinstance(file, (str, os.PathLike)) and str(file).startswith(str(out)) and "b" in mode \
                and set(mode) & set("wx"):
            refused.append(file)
            raise OSError(errno.EINVAL, "Invalid argument", str(file))
        return real_open(file, mode, *args, **kwargs)

    monkeypatch.setattr("builtins.open", picky)
    result = backups.maren.rpc("export_photos", output_dir=str(out), options=_photo_options())
    monkeypatch.undo()
    assert result["errors"] == 1 and result["exported"] >= 100, result


# ── The rule itself ──────────────────────────────────────────────────────────

class TestTheRule:
    @pytest.mark.parametrize("error", [
        OSError(errno.ENOSPC, "No space left on device"),
        OSError(getattr(errno, "EDQUOT", errno.ENOSPC), "Disc quota exceeded"),
    ])
    def test_no_room_stops_a_save(self, tmp_path, error):
        assert stops_save(error, str(tmp_path))

    @pytest.mark.parametrize("winerror", [112, 39])  # ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL
    def test_windows_no_room_stops_a_save(self, tmp_path, winerror):
        error = OSError(errno.EINVAL, "There is not enough space on the disk")
        error.winerror = winerror
        assert stops_save(error, str(tmp_path))

    def test_the_folder_gone_stops_a_save(self, tmp_path):
        assert stops_save(OSError(errno.EIO, "Input/output error"), str(tmp_path / "unplugged"))
        assert stops_save(FileNotFoundError(errno.ENOENT, "gone"), str(tmp_path / "unplugged"))

    @pytest.mark.parametrize("code", [errno.ENAMETOOLONG, errno.EINVAL, getattr(errno, "EILSEQ", errno.EINVAL)])
    def test_a_name_that_drive_wont_take_is_one_files_problem(self, tmp_path, code):
        assert not stops_save(OSError(code, os.strerror(code)), str(tmp_path))

    def test_one_file_held_by_another_program_is_one_files_problem(self, tmp_path):
        assert not stops_save(PermissionError(errno.EACCES, "being used by another process"), str(tmp_path))

    @pytest.mark.skipif(os.name == "nt" or (hasattr(os, "geteuid") and os.geteuid() == 0),
                        reason="a read-only folder is still writable on Windows and to root")
    def test_a_folder_nothing_can_be_written_in_stops_a_save(self, tmp_path):
        folder = tmp_path / "read-only"
        folder.mkdir()
        folder.chmod(stat.S_IRUSR | stat.S_IXUSR)
        try:
            assert stops_save(PermissionError(errno.EACCES, "Permission denied"), str(folder))
        finally:
            folder.chmod(stat.S_IRWXU)

    def test_anything_that_isnt_an_oserror_is_not_the_drives(self, tmp_path):
        assert not stops_save(ValueError("bad data"), str(tmp_path))

    def test_saving_into_turns_the_saves_problem_into_plain_words(self, tmp_path):
        with pytest.raises(SaveStopped) as stopped:
            with saving_into(str(tmp_path)):
                raise OSError(errno.ENOSPC, "No space left on device")
        assert str(stopped.value) == NO_ROOM
        assert stopped.value.__cause__ is None  # not chained: its path stays out of logs and reports

    def test_saving_into_leaves_one_files_problem_to_the_save(self, tmp_path):
        with pytest.raises(OSError) as raised:
            with saving_into(str(tmp_path)):
                raise OSError(errno.ENAMETOOLONG, "File name too long")
        assert not isinstance(raised.value, SaveStopped) and raised.value.errno == errno.ENAMETOOLONG

    def test_a_folder_that_cant_be_made_stops_a_save(self, tmp_path):
        blocker = tmp_path / "a file"
        blocker.write_text("in the way")
        with pytest.raises(SaveStopped) as stopped:
            make_folder(str(blocker / "out"))
        assert str(stopped.value) == UNFINISHED

    def test_not_allowed_is_said_plainly(self):
        assert str(SaveStopped.because(PermissionError(errno.EACCES, "Permission denied"))) == NOT_ALLOWED

    @pytest.mark.parametrize("saved, failed, words", [
        (0, 0, NO_ROOM),
        (1, 0, f"{NO_ROOM} The photo saved before that is complete."),
        (1234, 0, f"{NO_ROOM} The 1,234 photos saved before that are complete."),
    ])
    def test_how_many_were_saved_before_it(self, saved, failed, words):
        assert str(SaveStopped(NO_ROOM).after(saved, "photo", failed)) == words
