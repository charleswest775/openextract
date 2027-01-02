"""
Saving only the messages a search found (Messages and WhatsApp).

With a search on, the screen's Save takes the messages that match. The app finds them itself
(src/lib/search.ts also knows accents, several words and phone numbers, which the engine's own
search doesn't) and sends their ids as ``message_ids``, with what was searched for as ``query``.
Every format must hold exactly those, with the pictures sent in them, and say that it isn't the
whole conversation: in its file name and, where it has one, under its title.
"""

import csv
import os
import re
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import MagicMock
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from chat_media import ChatMedia  # noqa: E402
from main import SidecarServer  # noqa: E402
from messages import MessageExtractor  # noqa: E402
from test_messages_between_dates import _add_photos  # noqa: E402
from test_whatsapp_export import D, WhatsAppExportCase, _att, _msg  # noqa: E402

KARIN, HIKERS = 1, 2
NAMES = {KARIN: "Karin Lindqvist", HIKERS: "Switchbacks & Snacks"}
DAY = 86_400 * 10 ** 9
START = 788_961_600 * 10 ** 9  # Jan 1, 2026, 12:00 in UTC, in sms.db's nanoseconds since 2001

# (chat, text), a message a day from Jan 1, 2026; the ids are 1, 2, 3…
SENT = [
    (KARIN, "the lilac is in bloom"),        # 1, Jan 1
    (KARIN, "what's for dinner"),            # 2
    (HIKERS, "a café by the trail"),         # 3, Jan 3
    (KARIN, "Lilac again, in the yard"),     # 4, Jan 4
    (HIKERS, "no lilac up here"),            # 5, Jan 5
    (HIKERS, "bring peaches"),               # 6
]
LILAC = [1, 4, 5]
FORMATS = ("txt", "csv", "html", "pdf_source")


def _build(path: str) -> None:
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
    for rowid, (chat, text) in enumerate(SENT, start=1):
        when = START + (rowid - 1) * DAY
        conn.execute("INSERT INTO message VALUES (?, ?, ?, 0, 1, 0, 0)", (rowid, text, when))
        conn.execute("INSERT INTO chat_message_join VALUES (?, ?, ?)", (chat, rowid, when))
    # A heart on the lilac: it quotes the word, but it's no message and no screen shows it as one
    conn.execute("INSERT INTO message VALUES (7, 'Loved “the lilac is in bloom”', ?, 1, 1, 0, 2000)", (START + DAY,))
    conn.execute("INSERT INTO chat_message_join VALUES (1, 7, ?)", (START + DAY,))
    conn.commit()
    conn.close()


def _texts(path: str) -> list:
    """The messages in a saved file, by their text, in its order."""
    with open(path, encoding="utf-8-sig", newline="") as f:
        if path.endswith(".csv"):
            return [row["Text"] for row in csv.DictReader(f)]
        body = f.read()
    if path.endswith(".html"):
        return re.findall(r'<div class="msg [^"]*">([^<]*)</div>', body)
    return [line.rsplit(": ", 1)[1] for line in body.splitlines()]


class TestMessagesFound(unittest.TestCase):

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = tmp.name
        self.sms_db = os.path.join(tmp.name, "sms.db")
        _build(self.sms_db)
        self.extractor = MessageExtractor()
        self.addCleanup(self.extractor.close_databases)
        self.extractor._inner._get_sms_db = lambda backup: self.sms_db
        self.extractor.local_tz = ZoneInfo("UTC")
        self.backup = MagicMock()

    def _out(self):
        return tempfile.mkdtemp(dir=self.folder)

    def test_every_format_holds_just_those_messages_and_says_so(self):
        for fmt in FORMATS:
            with self.subTest(fmt=fmt):
                saved = self.extractor.export_conversation(
                    self.backup, KARIN, {}, fmt, self._out(), display_name=NAMES[KARIN], query="lilac", message_ids=LILAC)
                self.assertEqual(_texts(saved["file"]), ["Lilac again, in the yard", "the lilac is in bloom"])
                self.assertEqual((saved["message_count"], saved["reaction_count"]), (2, 0))
                stem = os.path.splitext(os.path.basename(saved["file"]))[0]
                self.assertEqual(stem, "Karin Lindqvist, messages matching lilac, Jan 1 2026 - Jan 4 2026")
                if fmt in ("html", "pdf_source"):
                    with open(saved["file"], encoding="utf-8") as f:
                        page = f.read()
                    self.assertIn('<h1 class="conv-title">Karin Lindqvist</h1>\n'
                                  '<p class="only">Only messages that match “lilac”</p>', page)

    def test_the_app_decides_what_matches(self):
        """ "cafe" finds "café" there, and not in the engine's own search."""
        saved = self.extractor.export_conversation(
            self.backup, HIKERS, {}, "txt", self._out(), display_name=NAMES[HIKERS], query="cafe trail", message_ids=[3])
        self.assertEqual(_texts(saved["file"]), ["a café by the trail"])
        nothing = self.extractor.export_conversation(
            self.backup, HIKERS, {}, "txt", self._out(), display_name=NAMES[HIKERS], query="cafe", message_ids=[])
        self.assertEqual(nothing["message_count"], 0, "no matches isn't every message")

    def test_a_save_without_a_search_is_the_whole_conversation_and_named_as_before(self):
        saved = self.extractor.export_conversation(self.backup, KARIN, {}, "html", self._out(), display_name=NAMES[KARIN])
        self.assertEqual(saved["message_count"], 3)
        self.assertEqual(os.path.basename(saved["file"]), "Karin Lindqvist, Jan 1 2026 - Jan 4 2026.html")
        with open(saved["file"], encoding="utf-8") as f:
            self.assertNotIn('class="only"', f.read())

    def test_several_conversations_apart_and_together(self):
        for fmt in FORMATS:
            for mode in ("separate", "merged"):
                with self.subTest(fmt=fmt, mode=mode):
                    saved = self.extractor.export_conversations(
                        self.backup, [KARIN, HIKERS], NAMES, {}, fmt, self._out(), mode=mode, query="lilac", message_ids=LILAC)
                    self.assertCountEqual([t for f in saved["files"] for t in _texts(f)], [SENT[i - 1][1] for i in LILAC])
                    self.assertEqual(saved["message_count"], 3)
                    names = [os.path.splitext(os.path.basename(f))[0] for f in saved["files"]]
                    self.assertEqual(names, ["all_conversations, messages matching lilac"] if mode == "merged" else [
                        "Karin Lindqvist, messages matching lilac, Jan 1 2026 - Jan 4 2026",
                        "Switchbacks & Snacks, messages matching lilac, Jan 5 2026"])

    def test_dates_narrow_what_was_found(self):
        saved = self.extractor.export_conversation(
            self.backup, KARIN, {}, "txt", self._out(), display_name=NAMES[KARIN], query="lilac", message_ids=LILAC,
            date_from="2026-01-03T00:00:00+00:00", date_to="2026-01-31T23:59:59.999999+00:00")
        self.assertEqual(_texts(saved["file"]), ["Lilac again, in the yard"])

    def test_what_was_searched_for_is_safe_in_a_name_and_on_a_page(self):
        for query, named in (
            ('<b>"https://a.b/c?d"</b>', "Karin Lindqvist, messages matching b https a.b c d b, Jan 1 2026"),
            ("x" * 90, f"Karin Lindqvist, messages matching {'x' * 40}, Jan 1 2026"),
            ("???", "Karin Lindqvist, only some messages, Jan 1 2026"),
        ):
            with self.subTest(query=query):
                saved = self.extractor.export_conversation(
                    self.backup, KARIN, {}, "html", self._out(), display_name=NAMES[KARIN], query=query, message_ids=[1])
                self.assertEqual(os.path.splitext(os.path.basename(saved["file"]))[0], named)
                with open(saved["file"], encoding="utf-8") as f:
                    self.assertNotIn("<b>", f.read())
        # A conversation with no usable name keeps its number, and still says it
        saved = self.extractor.export_conversation(self.backup, KARIN, {}, "txt", self._out(), query="lilac", message_ids=[1])
        self.assertEqual(os.path.basename(saved["file"]), "conversation_1, messages matching lilac.txt")

    def test_a_pdf_is_planned_for_those_messages_only(self):
        groups = self.extractor.plan_pdf_parts(self.backup, [KARIN, HIKERS], {}, query="lilac", message_ids=LILAC)["groups"]
        self.assertEqual([g["messages"] for g in groups], [2, 1])

    def test_the_pictures_sent_in_those_messages_and_no_others(self):
        files = _add_photos(self.sms_db, self.folder)
        self.backup.get_file.side_effect = lambda path, domain=None: files.get(path)
        self.extractor._describe_attachments = lambda backup, messages: None  # every file is in the backup
        self.extractor.list_conversations = lambda backup, contacts: {
            "conversations": [{"chat_id": c, "display_name": n, "is_group": False} for c, n in NAMES.items()]}
        media = ChatMedia(self.extractor, None)
        server = MagicMock()
        server.chat_media = media
        server.backup_manager.get_open_backup.return_value = self.backup
        asked = {"udid": "u", "chat_ids": [KARIN, HIKERS]}
        # The Save window's number is what the save then copies
        self.assertEqual(SidecarServer.count_chat_pictures(server, {**asked, "message_ids": LILAC}),
                         {"pictures": 3, "not_in_backup": 0, "videos": 0, "chats": 2})
        self.assertEqual(SidecarServer.count_chat_pictures(server, {**asked, "message_ids": []})["pictures"], 0)
        self.assertEqual(SidecarServer.count_chat_pictures(server, asked)["pictures"], len(SENT))
        saved = SidecarServer.save_chat_pictures(server, {**asked, "message_ids": LILAC, "output_dir": self._out()})
        held = []
        for name in os.listdir(saved["folder"]):
            with open(os.path.join(saved["folder"], name), encoding="utf-8") as f:
                held.append(f.read())
        self.assertCountEqual(held, [SENT[i - 1][1] for i in LILAC])


class TestWhatsAppFound(WhatsAppExportCase):

    PHOTO = "Message/Media/riley/a/b/lake.jpg"

    def setUp(self):
        super().setUp()
        self.media(self.PHOTO, image="JPEG")
        self.source({
            1: [_msg(30, 1, D(1), "at the lake"), _msg(10, 2, D(2), "dinner?"),
                _msg(50, 3, D(5), "Crater Lake yesterday", message_type="image", attachments=[_att(9, self.PHOTO, "image/jpeg")]),
                _msg(20, 4, D(3), "LAKE again, stamped early")],
            2: [_msg(7, 1, D(4), "no water here"), _msg(8, 2, D(6), "what a lake")],
        })

    def test_every_format_holds_just_those_messages_in_the_chats_order_and_says_so(self):
        for fmt in FORMATS:
            with self.subTest(fmt=fmt):
                saved = self.export(fmt, display_name=f"Riley {fmt}", query="lake", message_ids=[30, 50, 20, 8])
                text = self.read(saved, "utf-8-sig" if fmt in ("txt", "csv") else "utf-8")
                self.assertEqual(re.findall(r"LAKE again|Crater Lake|at the lake", text), ["LAKE again", "Crater Lake", "at the lake"])
                self.assertNotIn("dinner?", text)
                self.assertEqual(saved["message_count"], 3)
                self.assertTrue(os.path.basename(saved["file"]).startswith(f"Riley {fmt}, messages matching lake, Mar 1 2024"))
                if fmt in ("html", "pdf_source"):
                    self.assertIn('</h1>\n<p class="only">Only messages that match “lake”</p>', text)
                    self.assertEqual(len(re.findall(r'<img [^>]*src="[^"]+wa9[^"]*"', text)), 1, "with the picture sent in one of them")

    def test_several_chats_apart_and_together_and_the_plan_of_a_pdf(self):
        ids, names = [30, 50, 20, 8], {1: "Riley", 2: "Casey"}
        for mode, files in (("separate", 2), ("merged", 1)):
            out = tempfile.mkdtemp(dir=self.out)
            saved = self.wa.export_conversations(self.backup, [1, 2], names, {}, "txt", out, mode=mode, query="lake", message_ids=ids)
            self.assertEqual((len(saved["files"]), saved["message_count"]), (files, 4))
            self.assertTrue(all("messages matching lake" in os.path.basename(f) for f in saved["files"]), saved["files"])
        groups = self.wa.plan_pdf_parts(self.backup, [1, 2], {}, query="lake", message_ids=ids)["groups"]
        self.assertEqual([g["messages"] for g in groups], [3, 1])
        self.assertEqual(self.export("txt", query="lake", message_ids=[])["message_count"], 0)


if __name__ == "__main__":
    unittest.main()
