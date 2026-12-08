"""
A search can find a message deep in a long conversation. get_message_offset
says how many of the conversation's messages come before it in get_messages'
order (newest first, by date), which is the get_messages offset whose page
starts at it.

The order is by date, not by message id: a phone that downloaded its history
from Messages in iCloud numbers messages in the order they arrived, so the
newest message can have the lowest id.
"""

import os
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import MagicMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from messages import MessageExtractor  # noqa: E402

_NANO = 1_000_000_000


def _date(day: int) -> int:
    """Noon UTC on a day in May 2024, in sms.db's nanoseconds."""
    return (736_257_600 + (day - 1) * 86_400) * _NANO


def _build_sms_db(path: str) -> None:
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT, uncanonicalized_id TEXT);
        CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
        CREATE TABLE message (ROWID INTEGER PRIMARY KEY, text TEXT, date INTEGER, is_from_me INTEGER,
                              handle_id INTEGER, cache_has_attachments INTEGER, associated_message_type INTEGER);
        CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER DEFAULT 0);
        INSERT INTO handle VALUES (1, '+15555550142', NULL);
        INSERT INTO chat_handle_join VALUES (1, 1), (2, 1);
        """
    )
    # Chat 1 has messages 10..19, one a day; 10 is the newest (day 10) and 19 the oldest (day 1).
    # Chat 2 has 20 and 21, and shares message 15 (day 5) with chat 1.
    messages = [(10 + n, _date(10 - n), [1]) for n in range(10)] + [(20, _date(20), [2]), (21, _date(21), [2])]
    for rowid, date, chats in messages:
        conn.execute("INSERT INTO message VALUES (?, ?, ?, 0, 1, 0, 0)", (rowid, f"m{rowid}", date))
        for chat in chats + ([2] if rowid == 15 else []):
            conn.execute("INSERT INTO chat_message_join VALUES (?, ?, ?)", (chat, rowid, date))
    # a duplicate join row must not count twice
    conn.execute("INSERT INTO chat_message_join VALUES (1, 19, ?)", (_date(1),))
    conn.commit()
    conn.close()


class TestMessageOffset(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.sms_db = os.path.join(self.tmp.name, "sms.db")
        _build_sms_db(self.sms_db)
        self.extractor = MessageExtractor()
        # Cleanups run last-first: sms.db closes before the folder goes (Windows can't delete an open file)
        self.addCleanup(self.extractor.close_databases)
        self.extractor._inner._get_sms_db = lambda backup: self.sms_db
        self.backup = MagicMock()

    def test_newest_message_is_at_offset_zero(self):
        self.assertEqual(self.extractor.get_message_offset(self.backup, 1, 10), {"offset": 0, "found": True})

    def test_counts_only_newer_messages_in_the_same_chat(self):
        self.assertEqual(self.extractor.get_message_offset(self.backup, 1, 15), {"offset": 5, "found": True})
        self.assertEqual(self.extractor.get_message_offset(self.backup, 2, 15), {"offset": 2, "found": True})

    def test_oldest_message(self):
        self.assertEqual(self.extractor.get_message_offset(self.backup, 1, 19), {"offset": 9, "found": True})

    def test_the_page_at_the_offset_starts_at_the_message(self):
        for message_id in range(10, 20):
            offset = self.extractor.get_message_offset(self.backup, 1, message_id)["offset"]
            page = self.extractor.get_messages(self.backup, 1, {}, offset=offset, limit=3)
            # Each page is oldest first, so the page that starts at the message ends with it
            self.assertEqual(page["messages"][-1]["message_id"], message_id)

    def test_message_not_in_chat(self):
        self.assertFalse(self.extractor.get_message_offset(self.backup, 2, 12)["found"])

    def test_no_sms_db(self):
        self.extractor._inner._get_sms_db = lambda backup: None
        self.assertIn("error", self.extractor.get_message_offset(self.backup, 1, 10))


if __name__ == "__main__":
    unittest.main()
