"""
A kind of data that's in the backup but can't be read is never told as one the backup doesn't have.

With sms.db, the address book, the notes or voicemail.db damaged, the overview said 0 and the app
"Not in this backup", Notes and the address book said there were none, and Save everything left them
out without a word: someone whose messages are damaged may throw the backup away. Here each kind's
database is damaged in turn, and every answer the app goes by has to say so, in plain words:

  * the overview (the main page, Backup details, Save to this computer): ``unreadable``;
  * the kind's own list (its screen, search, the Timeline): an ``error`` with no ``empty_reason``,
    or ``incomplete`` beside what could be read;
  * plan_everything (Save everything): a ``problem``, or ``incomplete`` beside the count;
  * Year, and a save of it.

Every backup is made up. The library's own tests damage real databases page by page
(ios-backup-core's tests/test_damaged_databases.py).
"""

import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
from rpc_contract_support import EINSTEIN, MAREN_ENCRYPTED, generated_backup, load_engine_module, skip_or_fail  # noqa: E402
from bundle_schema import check_bundle  # noqa: E402
import whatsapp_backup as wb  # noqa: E402

UDID = "00008101-00000000000D0001"
PASSWORD = "test"
JUNK = bytes(range(256)) * 64

SMS = ("HomeDomain", "Library/SMS/sms.db")
CONTACTS = ("HomeDomain", "Library/AddressBook/AddressBook.sqlitedb")
NOTES = ("AppDomainGroup-group.com.apple.notes", "NoteStore.sqlite")
OLD_NOTES = ("HomeDomain", "Library/Notes/notes.sqlite")
VOICEMAIL = ("HomeDomain", "Library/Voicemail/voicemail.db")
CALLS = ("HomeDomain", "Library/CallHistoryDB/CallHistory.storedata")
SAFARI = ("HomeDomain", "Library/Safari/History.db")
PHOTOS = ("CameraRollDomain", "Media/PhotoData/Photos.sqlite")
CALENDAR = ("HomeDomain", "Library/Calendar/Calendar.sqlitedb")
RECORDINGS = ("AppDomainGroup-group.com.apple.VoiceMemos.shared", "Recordings/CloudRecordings.db")
PODCASTS = ("AppDomainGroup-243LU875E5.groups.com.apple.podcasts", "Documents/MTLibrary.sqlite")
WHATSAPP = ("AppDomainGroup-group.net.whatsapp.WhatsApp.shared", "ChatStorage.sqlite")

# The app's name for the kind: its database, the overview's number, and how its screen asks for it
KINDS = {
    "messages": (SMS, "total_messages", "list_conversations", {}, "conversations"),
    "whatsapp": (WHATSAPP, "total_whatsapp_messages", "list_whatsapp_chats", {}, "conversations"),
    "contacts": (CONTACTS, "total_contacts", "list_contacts", {}, "contacts"),
    "calls": (CALLS, "total_calls", "list_calls", {}, "calls"),
    "voicemail": (VOICEMAIL, "total_voicemails", "list_voicemails", {"include_deleted": True}, "voicemails"),
    "voice_memos": (RECORDINGS, "total_voice_memos", "list_voice_memos", {}, "voice_memos"),
    "calendar": (CALENDAR, "total_calendar_events", "list_calendar_events", {}, "events"),
    "notes": (NOTES, "total_notes", "list_notes", {}, "notes"),
    "browser_history": (SAFARI, "total_web_visits", "list_browser_history", {}, "visits"),
    "podcasts": (PODCASTS, "total_podcasts", "list_podcasts", {}, "podcasts"),
}
YEAR = {"messages": "message", "calls": "call", "voicemail": "voicemail", "notes": "note", "browser_history": "browser", "photos": "photo"}


@pytest.fixture
def app(tmp_path):
    """app.open(files, missing, ios, password) opens a backup holding ``files``; app.call asks the engine."""
    class App:
        server = load_engine_module().SidecarServer()
        made = 0

        def open(self, files, missing=(), ios="12.5.7", password=None):
            self.made += 1
            out = tmp_path / f"backup{self.made}"
            if password is None:
                # Before iOS 13 an unencrypted backup has the calls and Safari's history too
                folder = wb.make_minimal_plain(out / UDID, files, UDID, {"Product Version": ios})
            else:
                if wb.backupgen_root() is None:
                    skip_or_fail("ios-backup-core's backupgen wasn't found; set OPENEXTRACT_IOS_BACKUP_CORE")
                container, _ = wb._backupgen()
                device = container.Device(name="Test iPhone", product_type="iPhone13,1", product_name="iPhone 12 mini",
                                          ios=ios, build="22F76", phone_number="+1 202 555 0100", udid=UDID)
                writer = container.BackupWriter(out, device, datetime(2026, 12, 1, tzinfo=timezone.utc),
                                                wb.SCHEMA_VERSION, password=password, seed=7)
                for which, data in files.items():
                    writer.add_file(*which, data)
                folder = writer.finalize()
            for which in missing:
                (folder / wb.file_id(*which)[:2] / wb.file_id(*which)).unlink()
            opened = self.call("open_backup", backup_dir=str(folder), **({"password": password} if password else {}))
            assert opened["status"] == "open"
            return folder

        def call(self, method, **params):
            return self.server.methods[method]({"udid": UDID, **params})

        def overview(self):
            return self.call("get_backup_stats")["overview"]

        def planned(self, kind):
            return next(iter(self.call("plan_everything", kind=kind)["kinds"]), None)

    made = App()
    yield made
    for udid in list(made.server.backup_manager._open_backups):
        made.server.backup_manager.close_backup(udid)


def voicemails(count=2) -> bytes:
    """A voicemail.db with calls in it, which Calls lists beside the call history."""
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE voicemail (ROWID INTEGER PRIMARY KEY, sender TEXT, date INTEGER, duration INTEGER,"
                 " flags INTEGER, trashed_date INTEGER, token TEXT)")
    conn.executemany("INSERT INTO voicemail VALUES (?, '+12025550100', ?, 12, 0, 0, '')",
                     [(n, 1_500_000_000 + 86_400 * n) for n in range(1, count + 1)])
    conn.commit()
    return conn.serialize()


@pytest.mark.parametrize("ios, password", [("12.5.7", None), ("18.5", PASSWORD)], ids=["plain", "encrypted"])
@pytest.mark.parametrize("gone", [False, True], ids=["junk", "missing"])
@pytest.mark.parametrize("kind", KINDS)
def test_one_that_cant_be_read_is_told_everywhere(app, tmp_path, kind, gone, ios, password):
    which, number, method, params, key = KINDS[kind]
    app.open({which: JUNK}, missing=[which] if gone else [], ios=ios, password=password)

    overview = app.overview()
    assert (overview["unreadable"], overview[number]) == ([kind], 0)

    listed = app.call(method, **params)
    assert listed[key] == [] and "empty_reason" not in listed and "incomplete" not in listed
    assert "in this backup but" in listed["error"]

    planned = app.planned(kind)
    assert planned["problem"] == listed["error"] and "count" not in planned
    assert app.call("plan_everything", kind=kind)["left_out"] == []

    if kind in YEAR:
        assert app.call("get_year_counts", year=2017)["errors"] == {YEAR[kind]: listed["error"]}
    if kind in ("calls", "notes", "browser_history"):
        save = {"calls": "export_calls", "notes": "export_notes", "browser_history": "export_browser_history"}[kind]
        saved = app.call(save, output_dir=str(tmp_path / "out"), format="html", **({"note_ids": None} if kind == "notes" else {}))
        assert listed["error"] in (saved.get("error"), saved.get("message")), saved
        assert not (tmp_path / "out").exists()


def test_a_backup_without_any_of_it_has_nothing_to_say(app):
    app.open({("HomeDomain", "Library/Preferences/other.plist"): b"x"}, ios="18.5", password=PASSWORD)
    assert app.overview()["unreadable"] == []
    for kind, (_which, _number, method, params, key) in KINDS.items():
        listed = app.call(method, **params)
        assert listed[key] == [] and "error" not in listed, kind
        assert app.planned(kind) is None, kind


@pytest.mark.parametrize("key", [EINSTEIN, MAREN_ENCRYPTED])
def test_a_whole_backup_has_nothing_unreadable(app, key):
    item, folder = generated_backup(key)
    opened = app.server.methods["open_backup"]({"udid": folder.name, "backup_dir": str(folder), "password": getattr(item, "password", None) or PASSWORD})
    assert opened["status"] == "open"
    stats = app.server.methods["get_backup_stats"]({"udid": folder.name})
    assert (stats["overview"]["unreadable"], stats["errors"]) == ([], [])


# ── Some of it ───────────────────────────────────────────────────────────────

def test_calls_known_from_their_voicemails_arent_all_the_calls(app):
    app.open({CALLS: JUNK, VOICEMAIL: voicemails()})
    overview = app.overview()
    assert (overview["unreadable"], overview["total_calls"], overview["call_history_left_out"]) == (["calls"], 2, False)
    some = "Some calls could not be read. The backup may be incomplete or damaged."
    assert app.call("list_calls")["incomplete"] == some
    assert (app.planned("calls")["count"], app.planned("calls")["incomplete"]) == (2, some)
    year = app.call("get_year_counts", year=2017)
    assert year["errors"] == {"call": some}
    assert sum(day.get("call", 0) for day in year["days"].values()) == 2, "what could be read is counted all the same"
    assert app.call("get_backup_days")["complete"] is False


def test_an_unencrypted_backups_calls_are_left_out_not_damaged_since_ios_13(app):
    app.open({CALLS: JUNK, SAFARI: JUNK, VOICEMAIL: voicemails()}, ios="27.2.1")
    overview = app.overview()
    assert (overview["unreadable"], overview["call_history_left_out"]) == ([], True)
    assert app.call("plan_everything")["left_out"] == ["calls", "browser_history"]


@pytest.mark.parametrize("gone", [False, True], ids=["junk", "missing"])
def test_photos_are_listed_without_their_library(app, gone):
    """Every photo is in its folder, so they're all there; their dates and albums aren't."""
    photos = {("CameraRollDomain", f"Media/DCIM/100APPLE/IMG_000{n}.JPG"): b"\xff\xd8\xff" + bytes(20) for n in (1, 2)}
    app.open({PHOTOS: JUNK, **photos}, missing=[PHOTOS] if gone else [])
    overview = app.overview()
    assert (overview["unreadable"], overview["photos_in_backup"]) == (["photos"], 2)
    listed = app.call("list_photos")
    assert len(listed["photos"]) == 2 and listed["incomplete"].startswith("The photo library could not be read")
    assert app.planned("photos")["incomplete"] == listed["incomplete"]
    assert app.call("get_year_counts", year=2017)["errors"] == {"photo": listed["incomplete"]}
    app.open(photos)  # a backup that never had a library isn't missing one
    assert app.overview()["unreadable"] == [] and "incomplete" not in app.call("list_photos")


def test_someones_history_says_what_couldnt_be_read(app, tmp_path):
    app.open({CALLS: JUNK, VOICEMAIL: voicemails()})
    ids = [c["call_id"] for c in app.call("list_calls")["calls"]]
    saved = app.call("export_person", output_dir=str(tmp_path), format="txt", display_name="Riley", call_ids=ids)
    assert saved["errors"] == {"call": "Some calls could not be read. The backup may be incomplete or damaged."}, saved


def test_data_files_hold_what_could_be_read_and_say_it_isnt_all(app, tmp_path):
    app.open({CALLS: JUNK, VOICEMAIL: voicemails(), CONTACTS: JUNK})
    result = app.call("export_bundle", output_dir=str(tmp_path / "out"), types=["calls", "contacts", "voicemail"])
    assert result["counts"] == {"calls": 2, "contacts": 0, "voicemail": 2}
    assert result["errors"] == {"calls": "Some calls could not be read. The backup may be incomplete or damaged.",
                                "contacts": "Contacts are in this backup but could not be read. The backup may be incomplete or damaged."}
    assert check_bundle(result["path"]) == []


# ── SQLite's own words, and the backup's list of files ───────────────────────

def test_sqlites_own_words_never_reach_the_app(app):
    """A page of a conversation, a search, deleted messages: whatever reads the damaged sms.db."""
    app.open({SMS: JUNK})
    for method, params in {"get_messages": {"chat_id": 1}, "search_messages": {"query": "dinner"},
                           "recover_messages": {}, "count_messages": {"chat_ids": [1]}}.items():
        answer = app.server.handle_request({"id": 1, "method": method, "params": {"udid": UDID, **params}})
        assert answer["error"]["message"] == "This part of the backup could not be read. The backup may be incomplete or damaged.", method


def test_a_report_says_how_it_is_damaged(app, tmp_path, monkeypatch):
    """The engine's log, whose error lines go in a report (electron/feedback.ts)."""
    log = tmp_path / "log.txt"
    monkeypatch.setattr(load_engine_module(), "_LOG_PATH", str(log))
    app.open({SMS: JUNK, CONTACTS: JUNK}, missing=[CONTACTS])
    app.overview()
    lines = [line for line in log.read_text(encoding="utf-8").splitlines() if line.startswith("[RPC ERROR]")]
    assert ["file is not a database" in lines[0], "its file can't be had" in lines[1], len(lines)] == [True, True, 2], lines


def test_a_damaged_list_of_files_doesnt_open_as_an_empty_backup(app, tmp_path):
    folder = wb.make_minimal_plain(tmp_path / "listless" / UDID, {SMS: JUNK}, UDID)
    (folder / "Manifest.db").write_bytes(JUNK)
    with pytest.raises(ValueError, match=r"list of files \(Manifest\.db\) is damaged"):
        app.call("open_backup", backup_dir=str(folder))
    assert UDID not in app.server.backup_manager._open_backups


def test_a_list_of_files_damaged_in_part_is_said_above_every_screen(app, tmp_path):
    """The backup opens, but what the damaged page doesn't say is there would pass for not being in it."""
    folder = wb.make_minimal_plain(tmp_path / "partly" / UDID, {NOTES: JUNK}, UDID)
    conn = sqlite3.connect(folder / "Manifest.db")
    conn.executemany("INSERT INTO Files VALUES (?, 'HomeDomain', ?, 1, NULL)", [(f"{n:040x}", f"Library/{n}/{'x' * 200}") for n in range(2000)])
    conn.commit()
    [root], [size] = conn.execute("SELECT rootpage FROM sqlite_master WHERE name = 'Files'").fetchone(), conn.execute("PRAGMA page_size").fetchone()
    conn.close()
    data = bytearray((folder / "Manifest.db").read_bytes())
    page = data[(root - 1) * size:root * size]
    assert page[0] == 5, "a table of several pages, whose first names the others"
    cell = int.from_bytes(page[12 + 2 * 20:14 + 2 * 20], "big")
    leaf = int.from_bytes(page[cell:cell + 4], "big")
    data[(leaf - 1) * size:leaf * size] = bytes(size)
    (folder / "Manifest.db").write_bytes(bytes(data))
    assert app.call("open_backup", backup_dir=str(folder))["status"] == "open"
    assert app.call("check_backup_files")["list_damaged"] is True
    app.open({NOTES: JUNK})
    assert "list_damaged" not in app.call("check_backup_files")
