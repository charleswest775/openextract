"""check_missing (missing_data.py): what a backup knows of but doesn't have.

An iPhone can play voicemails its backup doesn't hold: its call history marks the calls that left
them, and voicemail.db has no trace of them. Every name, number and date here is made up.
"""

import hashlib
import os
import plistlib
import sqlite3
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import missing_data  # noqa: E402
from backup import BackupManager  # noqa: E402
from messages import MessageExtractor  # noqa: E402
from photos import PhotoExtractor  # noqa: E402
from voicemail import VoicemailExtractor  # noqa: E402
from whatsapp import WhatsAppExtractor  # noqa: E402

UDID = "00008030-0000000000000002"
AMR = b"#!AMR\n" + bytes(32)
APPLE = 978_307_200
NOON = 1_760_000_000  # Unix seconds
DAY = 86_400
MOM, DENTIST, BANK = "+15550000001", "+15550000002", "+15550000003"


def _db(*statements) -> bytes:
    """The bytes of a database made by these (sql, rows or None)."""
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "x.db")
        conn = sqlite3.connect(path)
        for sql, rows in statements:
            conn.executemany(sql, rows) if rows is not None else conn.execute(sql)
        conn.commit()
        conn.close()
        with open(path, "rb") as f:
            return f.read()


VOICEMAIL_COLUMNS = "(ROWID INTEGER PRIMARY KEY, date INTEGER, sender TEXT, duration INTEGER, flags INTEGER, trashed_date INTEGER)"


def voicemail_db(rows, removed=()) -> bytes:
    """rows, removed: (ROWID, date, sender, duration, flags, trashed_date)."""
    return _db((f"CREATE TABLE voicemail {VOICEMAIL_COLUMNS}", None), (f"CREATE TABLE deleted {VOICEMAIL_COLUMNS}", None),
               ("INSERT INTO voicemail VALUES (?, ?, ?, ?, ?, ?)", rows), ("INSERT INTO deleted VALUES (?, ?, ?, ?, ?, ?)", removed))


def call_history(calls, mark=True) -> bytes:
    """calls: (Unix seconds, caller, whether it left a voicemail)."""
    extra = ", ZHASMESSAGE INTEGER" if mark else ""
    rows = [(i, date - APPLE, address, *([int(left)] if mark else [])) for i, (date, address, left) in enumerate(calls, 1)]
    return _db((f"CREATE TABLE ZCALLRECORD (Z_PK INTEGER PRIMARY KEY, ZDATE TIMESTAMP, ZADDRESS VARCHAR{extra})", None),
               (f"INSERT INTO ZCALLRECORD VALUES (?, ?, ?{', ?' if mark else ''})", rows))


def sms_db(attachments) -> bytes:
    """attachments: (file name, transfer name, is_sticker, associated_message_type, item_type), a message each."""
    n = range(1, len(attachments) + 1)
    return _db(
        ("CREATE TABLE message (ROWID INTEGER PRIMARY KEY, date INTEGER, associated_message_type INTEGER, item_type INTEGER, balloon_bundle_id TEXT)", None),
        ("CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT, transfer_name TEXT, is_sticker INTEGER)", None),
        ("CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER)", None),
        ("CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER)", None),
        ("CREATE TABLE chat (ROWID INTEGER PRIMARY KEY)", None), ("CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT)", None),
        ("INSERT INTO message VALUES (?, 1, ?, ?, NULL)", [(i, a[3], a[4]) for i, a in zip(n, attachments)]),
        ("INSERT INTO attachment VALUES (?, ?, ?, ?)", [(i, *a[:3]) for i, a in zip(n, attachments)]),
        ("INSERT INTO message_attachment_join VALUES (?, ?)", [(i, i) for i in n]))


class CheckMissingTest(unittest.TestCase):
    def open(self, files: dict):
        """A backup with these files: {(domain, path): bytes}."""
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        folder = os.path.join(tmp.name, UDID)
        os.makedirs(folder)
        for name, content in (("Info.plist", {"Unique Identifier": UDID, "Product Version": "27.2"}),
                              ("Manifest.plist", {"IsEncrypted": False})):
            with open(os.path.join(folder, name), "wb") as f:
                plistlib.dump(content, f)
        manifest = sqlite3.connect(os.path.join(folder, "Manifest.db"))
        manifest.execute("CREATE TABLE Files (fileID TEXT PRIMARY KEY, domain TEXT, relativePath TEXT, flags INTEGER, file BLOB)")
        for (domain, path), data in files.items():
            file_id = hashlib.sha1(f"{domain}-{path}".encode()).hexdigest()
            os.makedirs(os.path.join(folder, file_id[:2]), exist_ok=True)
            with open(os.path.join(folder, file_id[:2], file_id), "wb") as f:
                f.write(data)
            manifest.execute("INSERT INTO Files VALUES (?, ?, ?, 1, NULL)", (file_id, domain, path))
        manifest.commit()
        manifest.close()
        manager = BackupManager()
        self.assertEqual(manager.open_backup(UDID, backup_dir=folder)["status"], "open")
        self.addCleanup(manager.close_backup, UDID)
        return manager.get_open_backup(UDID)

    def check(self, files, contacts=None, **replaced):
        backup = self.open(files)
        messages = MessageExtractor()
        self.addCleanup(messages.close_databases)  # before the backup's folder goes: Windows won't delete an open file
        extractors = {"voicemail": VoicemailExtractor(), "messages": messages, "whatsapp": WhatsAppExtractor(),
                      "photos": PhotoExtractor(), **replaced}
        return missing_data.check_missing(backup, contacts or {}, **extractors)

    VOICEMAIL_DB = ("HomeDomain", "Library/Voicemail/voicemail.db")
    CALLS = ("HomeDomain", "Library/CallHistoryDB/CallHistory.storedata")

    def test_calls_that_left_a_voicemail_the_backup_has_no_trace_of(self):
        found = self.check({
            self.VOICEMAIL_DB: voicemail_db(
                [(1, NOON + 25, MOM, 30, 0x1, 0),              # its recording is there
                 (2, NOON + DAY + 40, DENTIST, 20, 0x1, 0),    # listed, without a recording
                 (3, NOON + 2 * DAY + 5, BANK, 9, 0x8, 0)],    # in Deleted, without one: nobody is waiting for it
                removed=[(4, NOON + 3 * DAY + 31, BANK, 12, 0x8, 0)]),  # deleted for good on the iPhone
            ("HomeDomain", "Library/Voicemail/1.amr"): AMR,
            self.CALLS: call_history([
                (NOON, MOM, True), (NOON + DAY, DENTIST, True), (NOON + 2 * DAY, BANK, True), (NOON + 3 * DAY, BANK, True),
                (NOON + 4 * DAY, MOM, False),                  # left nothing
                (NOON + 5 * DAY, MOM, True), (NOON + 6 * DAY, "+15550000009", True), (NOON + 7 * DAY, None, True)]),
        }, contacts={MOM: "Mom"})
        self.assertEqual(found["voicemail"]["no_recording"], 1)
        self.assertEqual([(c["contact_name"], c["phone_number"]) for c in found["voicemail"]["calls"]],
                         [("Unknown", ""), ("+15550000009", "+15550000009"), ("Mom", MOM)])  # newest first
        self.assertEqual(found["voicemail"]["calls"][-1]["date"], "2025-10-14T08:53:20+00:00")

    def test_voicemails_there_in_full_are_nothing_to_say(self):
        found = self.check({self.VOICEMAIL_DB: voicemail_db([(1, NOON + 25, MOM, 30, 0x1, 0)]),
                            ("HomeDomain", "Library/Voicemail/1.amr"): AMR, self.CALLS: call_history([(NOON, MOM, True)])})
        self.assertEqual(found["voicemail"], {"no_recording": 0, "calls": []})

    def test_no_voicemail_store_at_all_still_says_which_calls_left_one(self):
        found = self.check({self.CALLS: call_history([(NOON, MOM, True)])})
        self.assertEqual(len(found["voicemail"]["calls"]), 1)

    def test_a_call_history_without_the_mark_or_that_isnt_one_says_nothing(self):
        for calls in (call_history([(NOON, MOM, True)], mark=False), b"not a database at all" * 60, b""):
            with self.subTest(len(calls)):
                self.assertEqual(self.check({self.CALLS: calls})["voicemail"], {"no_recording": 0, "calls": []})

    def test_voicemail_that_cant_be_read_isnt_called_missing(self):
        found = self.check({self.VOICEMAIL_DB: b"damaged" * 200, self.CALLS: call_history([(NOON, MOM, True)])})
        self.assertEqual(found["voicemail"]["calls"], [])

    def test_files_sent_in_messages(self):
        folder = "Library/SMS/Attachments/ab/11"
        found = self.check({
            ("HomeDomain", "Library/SMS/sms.db"): sms_db([
                (f"~/{folder}/here.heic", "here.heic", 0, 0, 0),
                (f"~/{folder}/in-icloud.heic", "in-icloud.heic", 0, 0, 0),
                (None, "never-named.jpg", 0, 0, 0),
                # Not something sent in the chat, or not worth getting back: as in its Media view
                (f"~/{folder}/a.pluginPayloadAttachment", "a.pluginPayloadAttachment", 0, 0, 0),
                (f"~/{folder}/sticker.png", "sticker.png", 1, 0, 0),
                (f"~/{folder}/tapback.png", "tapback.png", 0, 2000, 0),
                (f"~/{folder}/group.png", "group.png", 0, 0, 3)]),
            ("MediaDomain", f"{folder}/here.heic"): b"x"})
        self.assertEqual(found["messages"], {"missing": 2, "total": 3})

    def test_kinds_the_backup_hasnt_got_are_left_out(self):
        found = self.check({("HomeDomain", "Library/Preferences/x.plist"): b""})
        self.assertNotIn("messages", found)
        self.assertNotIn("whatsapp", found)

    def test_one_kind_that_fails_leaves_the_others(self):
        photos = mock.Mock()
        photos.list_photos.side_effect = sqlite3.DatabaseError("malformed")
        found = self.check({self.CALLS: call_history([(NOON, MOM, True)])}, photos=photos)
        self.assertNotIn("photos", found)
        self.assertEqual(len(found["voicemail"]["calls"]), 1)

    def test_photos_only_in_icloud_are_counted_as_the_photos_screen_does(self):
        photos = mock.Mock()
        photos.list_photos.return_value = {"photos": [], "not_in_backup": 600}
        self.assertEqual(self.check({}, photos=photos)["photos"], {"missing": 600})


if __name__ == "__main__":
    unittest.main()
