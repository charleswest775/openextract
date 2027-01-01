"""
A save of a conversation holds every message the conversation shows (OE-281:
messages missing from a PDF save, Windows, iOS 27, encrypted). Synthetic
backups (backupgen) have short chats with few message kinds, so this builds a
long one by hand: three years and more than two pages
(get_messages reads 500 at a time) of every kind a recent sms.db holds, with
enough photos that a PDF save is split into parts (pdf_parts.py). Each format
must save exactly the messages get_messages lists, and the parts of a split PDF
must add up to all of them, each once. A shared location's map balloon is the
one row get_messages leaves out (the "started sharing" row says it), so saves
leave it out too.

Two sms.db variants: one whose chat_message_join dates match the messages (the
engine pages by the join's date) and one where some don't (it pages by
message.date), as on a phone that downloaded its history from Messages in
iCloud.
"""

import os
import plistlib
import re
import sqlite3
import sys
import tempfile
import unittest
from datetime import timezone
from unittest.mock import MagicMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from messages import MessageExtractor  # noqa: E402

_NANO = 1_000_000_000
_JAN_1_2023 = 694_224_000  # seconds since 2001-01-01 UTC
NUMBER = "+15555550142"
CONTACTS = {NUMBER: "Rowan Ellis"}
CHAT = 1
OTHER_CHAT = 2
_LOCATION = "com.apple.messages.MSMessageExtensionBalloonPlugin:0000000000:com.apple.findmy.FindMyMessagesApp"


def _kinds():
    """(kind, row overrides, attachment mime or None) for each message kind, in turn."""
    unsent = plistlib.dumps({"rp": [0]}, fmt=plistlib.FMT_BINARY)
    edited = plistlib.dumps({"ec": {"0": [{"d": 1}]}}, fmt=plistlib.FMT_BINARY)
    return [
        ("text", {}, None),
        ("photo", {"cache_has_attachments": 1, "text": None}, "image/jpeg"),
        ("photo with words", {"cache_has_attachments": 1}, "image/heic"),
        ("tapback", {"associated_message_type": 2000, "text": "Loved “ok”"}, None),
        ("link", {"balloon_bundle_id": "com.apple.messages.URLBalloonProvider"}, None),
        ("video", {"cache_has_attachments": 1, "text": None}, "video/quicktime"),
        ("unsent", {"text": None, "message_summary_info": unsent}, None),
        ("edited", {"message_summary_info": edited}, None),
        ("voice", {"cache_has_attachments": 1, "is_audio_message": 1, "text": None}, "audio/x-caf"),
        ("facetime", {"item_type": 6, "text": None}, None),
        ("started sharing", {"item_type": 4, "text": None}, None),
        ("location balloon", {"balloon_bundle_id": _LOCATION, "text": None}, None),
        ("empty, flagged with attachments", {"cache_has_attachments": 1, "text": None}, None),
        ("photo", {"cache_has_attachments": 1, "text": None}, "image/png"),
    ]


def _build_sms_db(path: str, join_dates_match: bool) -> set:
    """Chat 1 with one person: about 3,300 messages over 2023-2025, a photo on
    most days so a PDF needs more than one file. Chat 2 is someone else's, to
    show nothing crosses over. Returns the ROWIDs get_messages should hide."""
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT, service TEXT, uncanonicalized_id TEXT);
        CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT, chat_identifier TEXT, service_name TEXT,
                           display_name TEXT);
        CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
        CREATE TABLE message (
            ROWID INTEGER PRIMARY KEY, guid TEXT, text TEXT, date INTEGER, is_from_me INTEGER,
            handle_id INTEGER, cache_has_attachments INTEGER DEFAULT 0,
            associated_message_type INTEGER DEFAULT 0, balloon_bundle_id TEXT,
            is_audio_message INTEGER DEFAULT 0, item_type INTEGER DEFAULT 0,
            share_status INTEGER DEFAULT 0, share_direction INTEGER DEFAULT 0,
            message_summary_info BLOB, date_retracted INTEGER DEFAULT 0,
            date_edited INTEGER DEFAULT 0, service TEXT, payload_data BLOB);
        CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER DEFAULT 0,
                                        PRIMARY KEY (chat_id, message_id));
        CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT,
                                 transfer_name TEXT, total_bytes INTEGER);
        CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
        """
    )
    conn.execute("INSERT INTO handle VALUES (1, ?, 'iMessage', NULL)", (NUMBER,))
    conn.execute("INSERT INTO handle VALUES (2, '+15555550199', 'iMessage', NULL)")
    for chat_id in (CHAT, OTHER_CHAT):
        address = NUMBER if chat_id == CHAT else "+15555550199"
        conn.execute("INSERT INTO chat VALUES (?, ?, ?, 'iMessage', '')", (chat_id, f"iMessage;-;{address}", address))
        conn.execute("INSERT INTO chat_handle_join VALUES (?, ?)", (chat_id, chat_id))

    kinds = _kinds()
    hidden = set()
    rowid = attachment = 0
    # Three messages a day, every day for three years, plus a burst of messages
    # all in the same second (dates that tie across a page boundary).
    moments = [(_JAN_1_2023 + day * 86_400 + 3_600 * (8 + 5 * n)) for day in range(3 * 365) for n in range(3)]
    moments[600:640] = [moments[600]] * 40
    for i, seconds in enumerate(moments):
        rowid += 1
        kind, overrides, mime = kinds[i % len(kinds)]
        row = {"text": f"message {rowid}", "is_from_me": i % 3 == 0, **overrides}
        date = seconds * _NANO
        conn.execute(
            """INSERT INTO message (ROWID, guid, text, date, is_from_me, handle_id, cache_has_attachments,
                   associated_message_type, balloon_bundle_id, is_audio_message, item_type,
                   message_summary_info, service)
               VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 'iMessage')""",
            (rowid, f"guid-{rowid}", row["text"], date, int(row["is_from_me"]),
             row.get("cache_has_attachments", 0), row.get("associated_message_type", 0),
             row.get("balloon_bundle_id"), row.get("is_audio_message", 0), row.get("item_type", 0),
             row.get("message_summary_info")),
        )
        # A downloaded history: some join rows carry a different date than the message.
        join_date = date if join_dates_match or i % 7 else date + 5 * _NANO
        conn.execute("INSERT INTO chat_message_join VALUES (?, ?, ?)", (CHAT, rowid, join_date))
        if kind == "location balloon":
            hidden.add(rowid)
        if mime:
            attachment += 1
            ext = mime.split("/")[1]
            conn.execute("INSERT INTO attachment VALUES (?, ?, ?, ?, 2048)",
                         (attachment, f"~/Library/SMS/Attachments/{attachment % 100:02d}/{attachment}/F{attachment}.{ext}",
                          mime, f"F{attachment}.{ext}"))
            conn.execute("INSERT INTO message_attachment_join VALUES (?, ?)", (rowid, attachment))
    for n in range(5):
        rowid += 1
        conn.execute("INSERT INTO message (ROWID, guid, text, date, is_from_me, handle_id) VALUES (?, ?, ?, ?, 0, 2)",
                     (rowid, f"guid-{rowid}", f"someone else {n}", (_JAN_1_2023 + n * 86_400) * _NANO))
        conn.execute("INSERT INTO chat_message_join VALUES (?, ?, ?)",
                     (OTHER_CHAT, rowid, (_JAN_1_2023 + n * 86_400) * _NANO))
    conn.commit()
    conn.close()
    return hidden


class _EveryMessageSaved:
    join_dates_match = True

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.sms_db = os.path.join(self.tmp.name, "sms.db")
        self.hidden = _build_sms_db(self.sms_db, self.join_dates_match)
        self.extractor = MessageExtractor()
        self.extractor.local_tz = timezone.utc
        self.addCleanup(self.extractor.close_databases)
        self.extractor._inner._get_sms_db = lambda backup: self.sms_db
        self.backup = MagicMock()
        self.backup.get_file.return_value = None  # no attachment's file is in this backup
        self.backup.get_file_again.return_value = None
        self.listed = self._listed()
        # A save holds the reactions too, and says how many of each (message_counts.py)
        self.reactions = sum(m["is_reaction"] for m in self.listed)

    def _listed(self) -> list:
        """Every message of the chat, read page by page the way the screen reads it."""
        messages, offset = [], 0
        while True:
            page = self.extractor.get_messages(self.backup, CHAT, CONTACTS, offset=offset, limit=200)
            messages = page["messages"] + messages
            if not page["messages"] or page["next_offset"] >= page["total"]:
                return messages
            offset = page["next_offset"]

    def _holds_all(self, result: dict, more: int = 0) -> None:
        """The save's result counts every message, and the reactions apart."""
        self.assertEqual((result["message_count"], result["reaction_count"]),
                         (len(self.listed) - self.reactions + more, self.reactions))

    def _out(self) -> str:
        return tempfile.mkdtemp(dir=self.tmp.name)

    def test_the_chat_is_long_and_varied_enough_to_mean_something(self):
        self.assertGreater(len(self.listed), 3000)
        kinds = {m["message_type"] for m in self.listed}
        self.assertTrue({"text", "attachment", "link", "unsent", "facetime", "audio", "system",
                         "location_started_by_me"} <= kinds, kinds)
        self.assertGreater(self.reactions, 0)
        self.assertEqual(self.hidden & {m["message_id"] for m in self.listed}, set())
        page = self.extractor.get_messages(self.backup, CHAT, CONTACTS, limit=1)
        self.assertEqual(page["total"], len(self.listed) + len(self.hidden))
        # What the screen says there are: neither the reactions nor what no screen shows
        self.assertEqual(page["message_total"], len(self.listed) - self.reactions)

    def test_the_screen_reads_each_message_once(self):
        ids = [m["message_id"] for m in self.listed]
        self.assertEqual(len(ids), len(set(ids)))

    def test_text_and_spreadsheet_saves_hold_every_message(self):
        for fmt in ("txt", "csv"):
            with self.subTest(fmt=fmt):
                result = self.extractor.export_conversation(self.backup, CHAT, CONTACTS, fmt, self._out(),
                                                            display_name="Rowan Ellis")
                self._holds_all(result)
                with open(result["file"], encoding="utf-8-sig") as f:
                    lines = f.read().splitlines()
                self.assertEqual(len(lines), len(self.listed) + (fmt == "csv"))

    def test_a_web_page_save_holds_every_message(self):
        result = self.extractor.export_conversation(self.backup, CHAT, CONTACTS, "html", self._out(),
                                                    display_name="Rowan Ellis")
        self._holds_all(result)
        with open(result["file"], encoding="utf-8") as f:
            self.assertEqual(len(re.findall(r'<div class="msg (?:sent|received)">', f.read())), len(self.listed))

    def test_a_pdf_save_split_into_parts_holds_every_message_once(self):
        planned = self.extractor.plan_pdf_parts(self.backup, [CHAT], CONTACTS)["groups"][0]
        self.assertTrue(planned["split"], "the chat should need more than one PDF")
        self.assertGreater(len(planned["parts"]), 1)
        self.assertEqual(planned["messages"], len(self.listed))
        bubbles = 0
        for part in planned["parts"]:
            result = self.extractor.export_conversation(self.backup, CHAT, CONTACTS, "pdf_source", self._out(),
                                                        display_name="Rowan Ellis", part=part)
            self.assertEqual(result["message_count"] + result["reaction_count"], part["messages"], part["label"])
            with open(result["file"], encoding="utf-8") as f:
                bubbles += len(re.findall(r'<div class="msg (?:sent|received)">', f.read()))
        self.assertEqual(bubbles, len(self.listed))

    def test_a_pdf_save_in_one_file_holds_every_message(self):
        result = self.extractor.export_conversation(self.backup, CHAT, CONTACTS, "pdf_source", self._out(),
                                                    display_name="Rowan Ellis")
        self._holds_all(result)

    def test_saving_with_others_keeps_each_conversation_whole(self):
        for mode in ("separate", "merged"):
            with self.subTest(mode=mode):
                result = self.extractor.export_conversations(
                    self.backup, [CHAT, OTHER_CHAT], {CHAT: "Rowan Ellis", OTHER_CHAT: "Someone"}, CONTACTS,
                    "txt", self._out(), mode=mode)
                self._holds_all(result, 5)


class TestEveryMessageSaved(_EveryMessageSaved, unittest.TestCase):
    join_dates_match = True


class TestEveryMessageSavedFromDownloadedHistory(_EveryMessageSaved, unittest.TestCase):
    join_dates_match = False


if __name__ == "__main__":
    unittest.main()
