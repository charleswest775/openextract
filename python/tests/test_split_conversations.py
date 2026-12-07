"""
One person, more than one conversation (OE-271, OE-273). Messages keeps a
conversation for each address you've written someone at (their number and their
Apple ID email) and, in sms.db, for each way the texts went (iMessage, SMS). The
engine lists each as its own conversation, named after the same address-book
card, and the app's Messages header says how many more messages with that person
are in the others (src/lib/splitConversations.ts). It counts them with
get_messages' total for a one-message page, with the date filter when it's set.
These are the engine's side of that: the names match, nothing is a group, and the
totals are each conversation's own.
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
NUMBER = "+15555550100"
EMAIL = "avery.quinn@example.com"
CONTACTS = {NUMBER: "Avery Quinn", EMAIL: "Avery Quinn"}


def _date(day: int) -> int:
    """Noon UTC on a day in May 2024, in sms.db's nanoseconds."""
    return (736_257_600 + (day - 1) * 86_400) * _NANO


def _build_sms_db(path: str) -> None:
    """Chat 1: iMessage to the number, days 1-6. Chat 2: iMessage to the email, days 2-5.
    Chat 3: SMS to the same number, days 4 and 7."""
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT, service TEXT, uncanonicalized_id TEXT);
        CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT, chat_identifier TEXT, service_name TEXT,
                           display_name TEXT);
        CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
        CREATE TABLE message (ROWID INTEGER PRIMARY KEY, text TEXT, date INTEGER, is_from_me INTEGER,
                              handle_id INTEGER, cache_has_attachments INTEGER, associated_message_type INTEGER);
        CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER DEFAULT 0,
                                        PRIMARY KEY (chat_id, message_id));
        """
    )
    chats = [(1, "iMessage", NUMBER, range(1, 7)), (2, "iMessage", EMAIL, range(2, 6)), (3, "SMS", NUMBER, (4, 7))]
    rowid = 0
    for chat_id, service, address, days in chats:
        conn.execute("INSERT INTO handle VALUES (?, ?, ?, NULL)", (chat_id, address, service))
        conn.execute("INSERT INTO chat VALUES (?, ?, ?, ?, '')", (chat_id, f"{service};-;{address}", address, service))
        conn.execute("INSERT INTO chat_handle_join VALUES (?, ?)", (chat_id, chat_id))
        for day in days:
            rowid += 1
            conn.execute("INSERT INTO message VALUES (?, ?, ?, 1, ?, 0, 0)", (rowid, f"note {rowid}", _date(day), chat_id))
            conn.execute("INSERT INTO chat_message_join VALUES (?, ?, ?)", (chat_id, rowid, _date(day)))
    conn.commit()
    conn.close()


class TestSplitConversations(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.sms_db = os.path.join(self.tmp.name, "sms.db")
        _build_sms_db(self.sms_db)
        self.extractor = MessageExtractor()
        self.addCleanup(self.extractor.close_databases)
        self.extractor._inner._get_sms_db = lambda backup: self.sms_db
        self.backup = MagicMock()

    def _list(self):
        return {c["chat_id"]: c for c in self.extractor.list_conversations(self.backup, CONTACTS)["conversations"]}

    def _total(self, chat_id, **dates):
        return self.extractor.get_messages(self.backup, chat_id, CONTACTS, offset=0, limit=1, **dates)["total"]

    def test_each_address_and_service_is_its_own_one_to_one_conversation_with_the_same_name(self):
        convs = self._list()
        self.assertEqual({c["display_name"] for c in convs.values()}, {"Avery Quinn"})
        self.assertFalse(any(c["is_group"] for c in convs.values()))
        self.assertEqual([(convs[i]["chat_identifier"], convs[i]["service"]) for i in (1, 2, 3)],
                         [(NUMBER, "iMessage"), (EMAIL, "iMessage"), (NUMBER, "SMS")])
        self.assertEqual([convs[i]["message_count"] for i in (1, 2, 3)], [6, 4, 2])

    def test_a_one_message_page_says_how_many_each_holds(self):
        self.assertEqual([self._total(i) for i in (1, 2, 3)], [6, 4, 2])

    def test_with_the_date_filter_each_counts_its_messages_from_that_day_on(self):
        since = "2024-05-05T00:00:00+00:00"
        self.assertEqual([self._total(i, date_from=since) for i in (1, 2, 3)], [2, 1, 1])
        # None from that day on: the app leaves that one out of the note
        self.assertEqual(self._total(2, date_from="2024-05-06T00:00:00+00:00"), 0)


if __name__ == "__main__":
    unittest.main()
