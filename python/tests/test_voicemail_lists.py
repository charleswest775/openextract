"""Voicemail, Spam and Deleted, as the Phone app lists them (OE-79, OE-85).

ios-backup-core gives each voicemail a ``folder``. Here: the home screen's
numbers leave deleted voicemails out, and Save all writes every list, with
spam and deleted audio in folders of their own and file names Windows accepts.
"""

import csv
import hashlib
import os
import plistlib
import sqlite3
import sys
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from backup import BackupManager  # noqa: E402
from everything_plan import EverythingPlan, _Sizes  # noqa: E402
from stats import StatsComputer  # noqa: E402
from voicemail import VoicemailExtractor  # noqa: E402
from voicemail_audio import recording_name  # noqa: E402
from ios_backup_core.extractors import voicemail as _core_voicemail  # noqa: E402

# A deleted spam voicemail keeps its spam mark from charleswest775/ios-backup-core#36 on
SPAM_MARK = hasattr(_core_voicemail, "is_spam")

UDID = "00008030-0000000000000001"
ACCOUNT = "A-0B1C2D3E-4F50-4A6B-8C7D-9E0F1A2B3C4D"
AMR_FRAME = b"\x3c" + bytes(31)
AMR = b"#!AMR\n" + AMR_FRAME * 5  # a tenth of a second of silence

# Made-up flag words: the bits the reader knows (0x1 heard, 0x8 deleted, 0x80 spam) and
# two it gives no meaning to (0x40000, 0x200000), which it ignores.
LIVE, SPAM, TRASHED, DELETED_LONG_AGO = 0x240001, 0x240080, 0x240008, 0x240009
SPAM_THEN_DELETED = 0x240088


def _voicemail_db(rows) -> bytes:
    """rows: (ROWID, date, sender, duration, flags, trashed_date)"""
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "voicemail.db")
        conn = sqlite3.connect(path)
        conn.execute(
            "CREATE TABLE voicemail (ROWID INTEGER PRIMARY KEY, remote_uid INTEGER, date INTEGER, "
            "token TEXT, sender TEXT, callback_num TEXT, duration INTEGER, expiration INTEGER, "
            "trashed_date INTEGER, flags INTEGER, receiver TEXT, label TEXT)"
        )
        conn.executemany(
            "INSERT INTO voicemail (ROWID, date, sender, duration, flags, trashed_date) VALUES (?, ?, ?, ?, ?, ?)",
            rows,
        )
        conn.commit()
        conn.close()
        with open(path, "rb") as f:
            return f.read()


def _make_backup(backup_dir: str, files: dict) -> None:
    os.makedirs(backup_dir)
    with open(os.path.join(backup_dir, "Info.plist"), "wb") as f:
        plistlib.dump({"Unique Identifier": UDID, "Device Name": "Test iPhone", "Product Version": "17.3"}, f)
    with open(os.path.join(backup_dir, "Manifest.plist"), "wb") as f:
        plistlib.dump({"IsEncrypted": False}, f)
    manifest = sqlite3.connect(os.path.join(backup_dir, "Manifest.db"))
    manifest.execute("CREATE TABLE Files (fileID TEXT PRIMARY KEY, domain TEXT, relativePath TEXT, flags INTEGER, file BLOB)")
    for rel_path, data in files.items():
        file_id = hashlib.sha1(f"HomeDomain-{rel_path}".encode()).hexdigest()
        os.makedirs(os.path.join(backup_dir, file_id[:2]), exist_ok=True)
        with open(os.path.join(backup_dir, file_id[:2], file_id), "wb") as f:
            f.write(data)
        manifest.execute("INSERT INTO Files VALUES (?, 'HomeDomain', ?, 1, NULL)", (file_id, rel_path))
    manifest.commit()
    manifest.close()


class VoicemailListsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        backup_dir = os.path.join(self.tmp.name, UDID)
        _make_backup(backup_dir, {
            "Library/Voicemail/voicemail.db": _voicemail_db([
                (1, 1_700_000_000, "+15550000001", 78, LIVE, 0),
                (2, 1_712_000_000, "+15550000002", 73, SPAM, 0),
                (3, 1_720_000_000, "+15550000003", 67, TRASHED, 1_720_000_100),
                (4, 1_600_000_000, "+15550000004", 65, DELETED_LONG_AGO, 0),
                (5, 1_725_000_000, "+15550000005", 69, SPAM_THEN_DELETED, 1_725_000_100),
            ]),
            f"Library/Voicemail/{ACCOUNT}/voicemail.db": _voicemail_db([
                (418, 1_730_000_000, "Mum: home?", 60, 0x200001, 0),  # only in the account store
            ]),
            **{f"Library/Voicemail/{n}.amr": AMR for n in (1, 2, 3, 4, 5)},
            f"Library/Voicemail/{ACCOUNT}/418.amr": AMR,
        })
        # Through the app's own manager, which closes Manifest.db: Windows won't
        # delete the temp folder while it's open.
        manager = BackupManager()
        self.assertEqual(manager.open_backup(UDID, backup_dir=backup_dir)["status"], "open")
        self.addCleanup(manager.close_backup, UDID)
        self.backup = manager.get_open_backup(UDID)

    def test_home_numbers_leave_deleted_out(self):
        stats = StatsComputer()._voicemail_stats(self.backup)
        self.assertEqual(
            {k: stats[k] for k in ("total", "read", "unread", "spam", "deleted")},
            {"total": 3, "read": 2, "unread": 1, "spam": 1, "deleted": 3},
        )
        self.assertEqual(stats["total_duration_seconds"], 78 + 73 + 60)

    def test_save_all_writes_every_list(self):
        out = os.path.join(self.tmp.name, "out")
        result = VoicemailExtractor().export_voicemails(self.backup, {}, out)
        self.assertEqual(result["exported"], 6)
        # A byte-order mark first, so Excel reads it as UTF-8 (as every record CSV)
        with open(os.path.join(out, "Voicemails", "Voicemails.csv"), "rb") as f:
            self.assertEqual(f.read(3), b"\xef\xbb\xbf")
        with open(os.path.join(out, "Voicemails", "Voicemails.csv"), newline="", encoding="utf-8-sig") as f:
            rows = list(csv.reader(f))
        self.assertEqual(rows[0][:2], ["ID", "List"])
        self.assertEqual(
            sorted((r[0], r[1]) for r in rows[1:]),
            sorted([("1", "Voicemail"), ("2", "Spam"), ("3", "Deleted"), ("4", "Deleted"), ("5", "Deleted"),
                    (f"{ACCOUNT}.418", "Voicemail")]),
        )
        folder = os.path.join(out, "Voicemails")
        self.assertEqual(sorted(os.listdir(out)), ["Voicemails"])
        self.assertEqual(sorted(os.listdir(folder)), ["MP3", "Original AMR", "Voicemails.csv", "Voicemails.html"])
        # Every list's recordings are together, the spam and deleted ones named so
        mp3s = sorted(os.listdir(os.path.join(folder, "MP3")))
        self.assertEqual(len(mp3s), 6)
        self.assertEqual(sum("(spam)" in p for p in mp3s), 1)
        self.assertEqual(sum("(deleted)" in p for p in mp3s), 3)
        # "Mum: home?" made safe for Windows
        self.assertEqual(sum(" Mum home" in p for p in mp3s), 1, mp3s)
        # The iPhone's own file of each, under the same name
        originals = os.path.join(folder, "Original AMR")
        kept = sorted(os.listdir(originals))
        self.assertEqual([os.path.splitext(p)[0] for p in kept], [os.path.splitext(p)[0] for p in mp3s])
        for name in kept:
            with open(os.path.join(originals, name), "rb") as f:
                self.assertEqual(f.read(), AMR)
        # The list says which file is whose
        self.assertEqual(rows[0][-1], "Audio File")
        self.assertEqual(sorted(r[-1] for r in rows[1:]), [f"MP3/{p}" for p in mp3s])

    def test_save_writes_only_what_the_screen_shows(self):
        # The screen's Save of one list (Charles, 2026-12-03): on Voicemail, not the spam or
        # deleted ones; on Deleted, only those. Ids come as text, as the app holds them.
        def saved(ids, name):
            out = os.path.join(self.tmp.name, name)
            result = VoicemailExtractor().export_voicemails(self.backup, {}, out, voicemail_ids=ids)
            with open(os.path.join(result["path"], "Voicemails.csv"), newline="", encoding="utf-8-sig") as f:
                rows = list(csv.reader(f))[1:]
            audio = os.listdir(os.path.join(result["path"], "MP3"))
            return result, sorted((r[0], r[1]) for r in rows), audio

        result, rows, audio = saved(["1", f"{ACCOUNT}.418"], "voicemail")
        self.assertEqual(result["exported"], 2)
        self.assertEqual(rows, sorted([("1", "Voicemail"), (f"{ACCOUNT}.418", "Voicemail")]))
        self.assertFalse(any("(spam)" in p or "(deleted)" in p for p in audio), audio)
        self.assertEqual(os.path.basename(result["path"]), "Voicemails")
        result, rows, audio = saved(["3", "4", "5"], "deleted")
        self.assertEqual(rows, [("3", "Deleted"), ("4", "Deleted"), ("5", "Deleted")])
        self.assertTrue(all("(deleted)" in p for p in audio), audio)
        # A save of deleted ones alone says so on the folder and its page
        self.assertEqual(os.path.basename(result["path"]), "Deleted voicemails")
        self.assertEqual(os.path.basename(result["file"]), "Deleted voicemails.html")
        self.assertEqual(VoicemailExtractor().export_voicemails(self.backup, {}, os.path.join(self.tmp.name, "x"),
                                                               voicemail_ids=["999", True]),
                         {"error": "None of these voicemails are in the backup now."})

    def _saved_list(self):
        out = os.path.join(self.tmp.name, "out")
        VoicemailExtractor().export_voicemails(self.backup, {"+15550000002": "Dentist"}, out)
        with open(os.path.join(out, "Voicemails", "Voicemails.csv"), newline="", encoding="utf-8-sig") as f:
            return list(csv.DictReader(f))

    def test_the_list_keeps_a_saved_contacts_number(self):
        """Contact is the address book's name; Phone Number is always the number (it was
        lost for saved contacts)."""
        rows = self._saved_list()
        self.assertEqual(list(rows[0]), ["ID", "List", "Date", "Contact", "Phone Number", "Spam",
                                         "Duration", "Is Read", "Transcript", "Audio File"])
        by_id = {r["ID"]: r for r in rows}
        self.assertEqual((by_id["2"]["Contact"], by_id["2"]["Phone Number"]), ("Dentist", "+15550000002"))
        self.assertEqual((by_id["1"]["Contact"], by_id["1"]["Phone Number"]), ("+15550000001", "+15550000001"))
        self.assertEqual((by_id["2"]["List"], by_id["2"]["Spam"]), ("Spam", "True"))

    @unittest.skipUnless(SPAM_MARK, "needs ios-backup-core with is_spam (charleswest775/ios-backup-core#36)")
    def test_the_list_keeps_every_spam_mark(self):
        """Spam stays True for spam that was then deleted (its List is Deleted)."""
        by_id = {r["ID"]: r for r in self._saved_list()}
        self.assertEqual({i: (r["List"], r["Spam"]) for i, r in by_id.items()}, {
            "1": ("Voicemail", "False"), "2": ("Spam", "True"), "3": ("Deleted", "False"),
            "4": ("Deleted", "False"), "5": ("Deleted", "True"), f"{ACCOUNT}.418": ("Voicemail", "False"),
        })

    def test_a_voicemail_only_in_the_account_store_plays(self):
        result = VoicemailExtractor().get_audio(self.backup, f"{ACCOUNT}.418")
        self.assertNotIn("error", result)
        self.assertEqual(result["voicemail_id"], f"{ACCOUNT}.418")

    def test_audio_that_isnt_there_says_so(self):
        result = VoicemailExtractor().get_audio(self.backup, 6271)
        self.assertIn("isn't in the backup", result["error"])


def _with_deleted_table(db: bytes, rows: int) -> bytes:
    """voicemail.db with its own ``deleted`` table holding ``rows`` rows, which the list doesn't read."""
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "voicemail.db")
        with open(path, "wb") as f:
            f.write(db)
        conn = sqlite3.connect(path)
        conn.execute("CREATE TABLE deleted (ROWID INTEGER PRIMARY KEY, remote_uid INTEGER)")
        conn.executemany("INSERT INTO deleted (remote_uid) VALUES (?)", [(n,) for n in range(rows)])
        conn.commit()
        conn.close()
        with open(path, "rb") as f:
            return f.read()


# A folder without the "A-" of a line's own store: its voicemail.db isn't listed
OTHER_FOLDER = "1F2E3D4C-5B6A-4798-8A9B-0C1D2E3F4A5B"


class VoicemailCountsTest(unittest.TestCase):
    """What a save and check_voicemail count (OE-342/343): "Saved N voicemails" didn't
    tell whether each recording came too, and a report didn't tell how the backup
    keeps voicemail."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        backup_dir = os.path.join(self.tmp.name, UDID)
        _make_backup(backup_dir, {
            "Library/Voicemail/voicemail.db": _with_deleted_table(_voicemail_db([
                (1, 1_700_000_000, "+15550000001", 78, LIVE, 0),
                (2, 1_712_000_000, "+15550000002", 73, SPAM, 0),  # no recording
                (3, 1_720_000_000, "+15550000003", 67, TRASHED, 1_720_000_100),
                (4, 1_600_000_000, "+15550000004", 65, DELETED_LONG_AGO, 0),  # no recording
            ]), rows=2),
            f"Library/Voicemail/{ACCOUNT}/voicemail.db": _voicemail_db([
                (418, 1_730_000_000, "+15550000418", 60, 0x200001, 0),
            ]),
            f"Library/Voicemail/{OTHER_FOLDER}/voicemail.db": _voicemail_db([
                (7, 1_731_000_000, "+15550000007", 30, LIVE, 0),
            ]),
            "Library/Voicemail/1.amr": AMR,
            "Library/Voicemail/3.amr": AMR,
            f"Library/Voicemail/{ACCOUNT}/418.amr": AMR,
            "Library/Voicemail/99.amr": AMR + AMR_FRAME,  # a recording with no row: listed in Deleted (OE-389)
            "Library/Voicemail/1.transcript": b"",
            "Library/Voicemail/3.summary": b"",
            f"Library/Voicemail/{OTHER_FOLDER}/Account.plist": b"",
        })
        manager = BackupManager()
        self.assertEqual(manager.open_backup(UDID, backup_dir=backup_dir)["status"], "open")
        self.addCleanup(manager.close_backup, UDID)
        self.backup = manager.get_open_backup(UDID)

    def test_save_says_each_list_and_the_ones_without_a_recording(self):
        out = os.path.join(self.tmp.name, "all")
        result = VoicemailExtractor().export_voicemails(self.backup, {}, out)
        self.assertEqual(result["exported"], 6)
        self.assertEqual(result["lists"], {"voicemail": 2, "spam": 1, "deleted": 3})
        self.assertEqual(result["no_recording"], 2)
        audio = [f for _, _, fs in os.walk(out) for f in fs if f.endswith(".amr")]
        self.assertEqual(len(audio), 4)

    def test_a_recording_with_no_row_is_listed_played_and_saved(self):
        """OE-389: the backup had many more recordings than the screen listed."""
        extractor = VoicemailExtractor()
        listed = extractor.list_voicemails(self.backup, {}, include_deleted=True)["voicemails"]
        [left] = [vm for vm in listed if vm["recording_only"]]
        self.assertEqual((left["id"], left["folder"], left["has_recording"]), (99, "deleted", True))
        self.assertEqual((left["contact_name"], left["date_received"]), ("Unknown", ""))
        self.assertNotIn("error", extractor.get_audio(self.backup, 99))
        # Not in what the Timeline and the counts read, as no deleted voicemail is
        self.assertNotIn(99, [vm["id"] for vm in extractor.list_voicemails(self.backup, {})["voicemails"]])

        out = os.path.join(self.tmp.name, "one")
        result = extractor.export_voicemails(self.backup, {}, out, voicemail_ids=["99"])
        self.assertEqual((result["exported"], result["no_recording"]), (1, 0))
        folder = os.path.join(out, "Deleted voicemails")
        with open(os.path.join(folder, "Voicemails.csv"), encoding="utf-8-sig", newline="") as f:
            [row] = list(csv.DictReader(f))
        self.assertEqual((row["List"], row["Date"], row["Contact"]), ("Deleted", "", "Unknown"))
        # An MP3 like any other's (OE-385), with the original beside it, though no date or caller is known
        self.assertEqual(result["not_converted"], 0)
        self.assertEqual(row["Audio File"], "MP3/Unknown date Unknown (deleted).mp3")
        self.assertTrue(os.path.getsize(os.path.join(folder, *row["Audio File"].split("/"))) > 0)
        with open(os.path.join(folder, "Original AMR", "Unknown date Unknown (deleted).amr"), "rb") as f:
            self.assertEqual(f.read(), AMR + AMR_FRAME)

    def test_save_of_one_list_counts_that_list(self):
        out = os.path.join(self.tmp.name, "deleted")
        result = VoicemailExtractor().export_voicemails(self.backup, {}, out, voicemail_ids=["3", "4"])
        self.assertEqual(result["lists"], {"voicemail": 0, "spam": 0, "deleted": 2})
        self.assertEqual(result["no_recording"], 1)

    def test_check_counts_how_the_backup_keeps_voicemail(self):
        self.assertEqual(VoicemailExtractor().check_voicemail(self.backup), {
            "lists": {"voicemail": 2, "spam": 1, "deleted": 2},
            "no_recording": {"voicemail": 0, "spam": 1, "deleted": 1},
            "recordings": 4,
            "stores": 3,
            "unlisted_stores": 1,
            "deleted_table": 2,
            "other_files": {".plist": 1, ".summary": 1},
        })

    def test_check_counts_recordings_without_a_row_when_asked(self):
        counts = VoicemailExtractor().check_voicemail(self.backup, leftovers=True)
        self.assertEqual(counts["lists"], {"voicemail": 2, "spam": 1, "deleted": 3})
        self.assertEqual((counts["recording_only"], counts["recording_only_named"]), (1, 0))

    def test_the_numbers_beside_each_other_add_up(self):
        """The main page's, Save everything's and Save to computer's: the bigger ones say how many of
        theirs are deleted, the recording without a row included."""
        app = SimpleNamespace(voicemail_extractor=VoicemailExtractor())
        planned = EverythingPlan(app)._voicemail(self.backup, {}, _Sizes(self.backup))
        self.assertEqual((planned["count"], planned["also"]), (6, 3))
        self.assertEqual(StatsComputer()._voicemail_stats(self.backup)["total"], 3)
        lists = app.voicemail_extractor.check_voicemail(self.backup, leftovers=True)["lists"]
        self.assertEqual((sum(lists.values()), lists["deleted"]), (6, 3))
        out = os.path.join(self.tmp.name, "all")
        self.assertEqual(app.voicemail_extractor.export_voicemails(self.backup, {}, out)["exported"], 6)

    def test_check_holds_no_names_numbers_or_ids(self):
        text = repr(VoicemailExtractor().check_voicemail(self.backup, leftovers=True))
        for secret in ("+1555", "418", ACCOUNT, OTHER_FOLDER, "Account"):
            self.assertNotIn(secret, text)

    def test_check_without_voicemail(self):
        backup_dir = os.path.join(self.tmp.name, "empty", UDID)
        _make_backup(backup_dir, {"Library/Preferences/x.plist": b""})
        manager = BackupManager()
        self.assertEqual(manager.open_backup(UDID, backup_dir=backup_dir)["status"], "open")
        self.addCleanup(manager.close_backup, UDID)
        counts = VoicemailExtractor().check_voicemail(manager.get_open_backup(UDID))
        self.assertEqual(counts["empty_reason"], "not_in_backup")
        self.assertEqual(counts["lists"], {"voicemail": 0, "spam": 0, "deleted": 0})
        self.assertEqual((counts["recordings"], counts["stores"]), (0, 0))


PDT = timezone(timedelta(hours=-7), "PDT")
IST = timezone(timedelta(hours=5, minutes=30), "IST")
# Fri Jul 5 2024, 5:48 PM in California: already Jul 6 in UTC (2024-07-06T00:48:12Z)
EVENING = 1_720_226_892


class VoicemailLocalTimeTest(unittest.TestCase):
    """Save all shows dates in the computer's time zone, as message saves do
    (test_export_local_time.py): a voicemail left in the evening used to be
    dated, and its audio file named, with the next day's UTC date."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        backup_dir = os.path.join(self.tmp.name, UDID)
        _make_backup(backup_dir, {
            "Library/Voicemail/voicemail.db": _voicemail_db([
                (1, EVENING, "+15550000001", 89, LIVE, 0),
                (2, 1_720_195_809, "+15550000002", 70, LIVE, 0),  # Jul 5 9:10:09 AM in California
            ]),
            "Library/Voicemail/1.amr": AMR,
            "Library/Voicemail/2.amr": AMR,
        })
        manager = BackupManager()
        self.assertEqual(manager.open_backup(UDID, backup_dir=backup_dir)["status"], "open")
        self.addCleanup(manager.close_backup, UDID)
        self.backup = manager.get_open_backup(UDID)

    def save(self, tz):
        extractor = VoicemailExtractor()
        extractor.local_tz = tz
        out = os.path.join(self.tmp.name, f"out-{tz}")
        self.assertEqual(extractor.export_voicemails(self.backup, {}, out)["exported"], 2)
        with open(os.path.join(out, "Voicemails", "Voicemails.csv"), newline="", encoding="utf-8-sig") as f:
            rows = {r["ID"]: r for r in csv.DictReader(f)}
        audio = sorted(f for f in os.listdir(os.path.join(out, "Voicemails", "MP3")) if f.endswith(".mp3"))
        return rows, audio

    def test_csv_date_is_local_iso_with_offset(self):
        rows, _ = self.save(PDT)
        self.assertEqual(rows["1"]["Date"], "2024-07-05T17:48:12-07:00")
        self.assertEqual(rows["2"]["Date"], "2024-07-05T09:10:09-07:00")

    def test_audio_file_names_use_the_local_day_and_time(self):
        _, audio = self.save(PDT)
        self.assertEqual(audio, ["2024-07-05 09.10 +15550000002.mp3", "2024-07-05 17.48 +15550000001.mp3"])
        # In UTC the evening one is the next day
        _, audio = self.save(timezone.utc)
        self.assertEqual(audio, ["2024-07-05 16.10 +15550000002.mp3", "2024-07-06 00.48 +15550000001.mp3"])

    def test_csv_date_is_the_same_moment_as_the_librarys(self):
        rows, _ = self.save(IST)
        self.assertEqual(rows["1"]["Date"], "2024-07-06T06:18:12+05:30")
        self.assertEqual(datetime.fromisoformat(rows["1"]["Date"]).timestamp(), EVENING)

    def test_missing_or_unreadable_dates_do_not_fail(self):
        extractor = VoicemailExtractor()
        extractor.local_tz = PDT
        self.assertEqual(extractor._csv_date("not a date"), "not a date")
        self.assertEqual(extractor._csv_date(""), "")
        self.assertEqual(extractor._csv_date(None), "")


@unittest.skipUnless(hasattr(time, "tzset"), "time.tzset is POSIX-only")
class VoicemailComputersTimeZoneTest(unittest.TestCase):
    def test_saves_use_the_computers_time_zone_by_default(self):
        patcher = mock.patch.dict(os.environ, {"TZ": "America/Los_Angeles"})
        patcher.start()
        self.addCleanup(time.tzset)
        self.addCleanup(patcher.stop)
        time.tzset()

        extractor = VoicemailExtractor()
        self.assertIsNone(extractor.local_tz)
        self.assertEqual(extractor._csv_date("2024-07-06T00:48:12+00:00"), "2024-07-05T17:48:12-07:00")
        self.assertEqual(recording_name({"date_received": "2024-07-06T00:48:12+00:00", "contact_name": "Mum"}),
                         "2024-07-05 17.48 Mum")


if __name__ == "__main__":
    unittest.main()
