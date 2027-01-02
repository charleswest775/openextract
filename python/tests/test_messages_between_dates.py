"""
Messages can show and save only the messages from some dates (OE-403: someone
wanted two months of a chat, and the only save was all of it, 11 GB).

The app sends each date as a moment in UTC: the first of From's day and the
last microsecond of to's day, on the computer's clock (src/lib/chatDates.ts).
These tests ask the same way, in time zones far apart and across a change of
the clocks, with a message at each edge and one just outside it, and check that
the page, the count (count_messages) and every format of a save agree on which
messages those are. sms.db keeps nanoseconds since iOS 11 and seconds before,
and an old phone's has both, so there is a message of each kind at each edge.
"""

import csv
import os
import re
import sqlite3
import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest.mock import MagicMock
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from chat_media import ChatMedia  # noqa: E402
from main import SidecarServer  # noqa: E402
from messages import MessageExtractor  # noqa: E402

_EPOCH = datetime(2001, 1, 1, tzinfo=timezone.utc)
CHAT, OTHER_CHAT, LATER_CHAT = 1, 2, 3
NAMES = {CHAT: "Rowan Ellis", OTHER_CHAT: "Sam Okafor", LATER_CHAT: "Dana Whitfield"}

# (time zone, From, to): spans the clocks change in, on or at the end of, and zones far from UTC
SPANS = [
    ("America/Los_Angeles", date(2026, 1, 1), date(2026, 3, 31)),
    ("America/Los_Angeles", date(2025, 11, 2), date(2025, 11, 2)),   # 25 hours long
    ("Asia/Kolkata", date(2026, 1, 1), date(2026, 3, 31)),
    ("Pacific/Kiritimati", date(2026, 1, 1), date(2026, 1, 1)),      # a day ahead of UTC
    ("America/St_Johns", date(2026, 2, 28), date(2026, 3, 8)),
    ("UTC", date(2025, 12, 31), date(2026, 1, 1)),
    ("Europe/Berlin", date(2026, 3, 29), date(2026, 3, 29)),         # 23 hours long
]


def _edges(zone: str, first: date, last: date) -> tuple:
    """The first moment of the first day and of the day after the last, in ``zone``."""
    tz = ZoneInfo(zone)

    def midnight(day):
        return datetime(day.year, day.month, day.day, tzinfo=tz).astimezone(timezone.utc)

    return midnight(first), midnight(last + timedelta(days=1))


def _filter(start: datetime, end: datetime) -> dict:
    """The dates as the app sends them."""
    return {"date_from": start.isoformat(), "date_to": (end - timedelta(microseconds=1)).isoformat()}


def _seconds(when: datetime) -> int:
    return int((when - _EPOCH) / timedelta(seconds=1))


def _nanoseconds(when: datetime) -> int:
    return (when - _EPOCH) // timedelta(microseconds=1) * 1000


def _build_sms_db(path: str, start: datetime, end: datetime) -> list:
    """Chat 1 has messages inside and just outside the span, in both units; chat 2 has only the
    two just outside it; chat 3 only later ones. Returns chat 1's texts inside, oldest first."""
    second, tick = timedelta(seconds=1), timedelta(microseconds=1)
    middle = start + (end - start) / 2
    middle = middle.replace(microsecond=0)
    inside = [
        ("first moment", _nanoseconds(start)), ("first second, old", _seconds(start + second)),
        ("middle", _nanoseconds(middle)), ("middle, old", _seconds(middle + second)),
        ("last second, old", _seconds(end - second)), ("last moment", _nanoseconds(end - 2 * tick)),
    ]
    outside = [
        ("just before", _nanoseconds(start - tick)), ("before, old", _seconds(start - second)),
        ("next day", _nanoseconds(end)), ("next day, old", _seconds(end)),
    ]
    conn = sqlite3.connect(path)
    conn.executescript(
        """
        CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT, uncanonicalized_id TEXT);
        CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
        CREATE TABLE message (ROWID INTEGER PRIMARY KEY, text TEXT, date INTEGER, is_from_me INTEGER,
                              handle_id INTEGER, cache_has_attachments INTEGER, associated_message_type INTEGER);
        CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER DEFAULT 0);
        INSERT INTO handle VALUES (1, '+15555550142', NULL);
        INSERT INTO chat_handle_join VALUES (1, 1), (2, 1), (3, 1);
        """
    )
    rows = [(CHAT, *m) for m in inside + outside] + [(OTHER_CHAT, *outside[0]), (OTHER_CHAT, *outside[2])]
    rows += [(LATER_CHAT, f"later {n}", _nanoseconds(end + timedelta(days=n))) for n in range(1, 4)]
    for rowid, (chat, text, when) in enumerate(rows, start=1):
        conn.execute("INSERT INTO message VALUES (?, ?, ?, 0, 1, 0, 0)", (rowid, text, when))
        conn.execute("INSERT INTO chat_message_join VALUES (?, ?, ?)", (chat, rowid, when))
    conn.commit()
    conn.close()
    return [text for text, _ in inside]


def _add_reaction(conn, when: int) -> None:
    """A tapback in chat 1: a row of its own in sms.db."""
    rowid = conn.execute("SELECT MAX(ROWID) + 1 FROM message").fetchone()[0]
    conn.execute("INSERT INTO message VALUES (?, 'Loved “middle”', ?, 0, 1, 0, 2000)", (rowid, when))
    conn.execute("INSERT INTO chat_message_join VALUES (?, ?, ?)", (CHAT, rowid, when))


def _add_photos(sms_db: str, folder: str) -> dict:
    """Send a photo with every message; it holds the message's text. Returns where each file is."""
    files = {}
    with sqlite3.connect(sms_db) as conn:
        conn.execute("CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT)")
        conn.execute("CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER)")
        for rowid, text in conn.execute("SELECT ROWID, text FROM message").fetchall():
            path = os.path.join(folder, f"photo-{rowid}")
            with open(path, "w", encoding="utf-8") as f:
                f.write(text)
            files[f"Library/SMS/Attachments/{rowid}/IMG_1.JPG"] = path
            conn.execute("INSERT INTO attachment VALUES (?, ?, 'image/jpeg')",
                         (rowid, f"~/Library/SMS/Attachments/{rowid}/IMG_1.JPG"))
            conn.execute("INSERT INTO message_attachment_join VALUES (?, ?)", (rowid, rowid))
    conn.close()
    return files


class TestMessagesBetweenDates(unittest.TestCase):
    def _open(self, zone, first, last):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        start, end = _edges(zone, first, last)
        sms_db = os.path.join(tmp.name, "sms.db")
        inside = _build_sms_db(sms_db, start, end)
        extractor = MessageExtractor()
        self.addCleanup(extractor.close_databases)
        extractor._inner._get_sms_db = lambda backup: sms_db
        extractor.local_tz = ZoneInfo(zone)
        return extractor, MagicMock(), _filter(start, end), inside, tmp.name

    def _count(self, extractor, chat_ids, **dates):
        server = MagicMock()
        return SidecarServer._count_in_dates(server, extractor, {"udid": "u", "chat_ids": chat_ids, **dates})["counts"]

    def test_the_page_has_exactly_the_messages_from_those_days(self):
        for zone, first, last in SPANS:
            with self.subTest(zone=zone, first=first, last=last):
                extractor, backup, dates, inside, _ = self._open(zone, first, last)
                page = extractor.get_messages(backup, CHAT, {}, 0, 50, **dates)
                self.assertCountEqual([m["text"] for m in page["messages"]], inside)
                self.assertEqual(page["total"], len(inside))
                days = {datetime.fromisoformat(m["date"]).astimezone(ZoneInfo(zone)).date() for m in page["messages"]}
                self.assertTrue(all(first <= day <= last for day in days), days)

    def test_each_chat_is_counted_in_the_dates(self):
        for zone, first, last in SPANS:
            with self.subTest(zone=zone, first=first, last=last):
                extractor, _, dates, inside, _ = self._open(zone, first, last)
                chats = [CHAT, OTHER_CHAT, LATER_CHAT, 99]
                # Chats that go on after the dates, and one that never was: nothing from these days
                self.assertEqual(self._count(extractor, chats, **dates),
                                 {CHAT: len(inside), OTHER_CHAT: 0, LATER_CHAT: 0, 99: 0})
                self.assertEqual(self._count(extractor, chats, date_from=dates["date_from"]),
                                 {CHAT: len(inside) + 2, OTHER_CHAT: 1, LATER_CHAT: 3, 99: 0})
                self.assertEqual(self._count(extractor, [CHAT]), {CHAT: len(inside) + 4})

    def test_a_chat_that_cannot_be_read_is_left_out_of_the_counts(self):
        reader = MagicMock()
        reader.get_messages.side_effect = [{"messages": [], "error": "sms.db not found"}, {"messages": [], "total": 3}]
        self.assertEqual(self._count(reader, [1, 2]), {2: 3})

    def test_a_dated_chat_opens_at_a_message(self):
        """The app takes the message's offset in the whole chat, less what came after the dates."""
        extractor, backup, dates, _, folder = self._open(*SPANS[0])
        # Seconds come before nanoseconds on a real phone, not among them as here, and the library
        # orders a chat by the numbers: keep the nanoseconds
        with sqlite3.connect(os.path.join(folder, "sms.db")) as conn:
            conn.execute("DELETE FROM chat_message_join WHERE message_date < 1000000000000")
            # A heart on the message after the dates: not a message, but a row the offsets count
            _add_reaction(conn, _seconds(datetime.fromisoformat(dates["date_to"]) + timedelta(hours=1)) * 10 ** 9)
        after = {"date_from": (datetime.fromisoformat(dates["date_to"]) + timedelta(microseconds=1)).isoformat()}
        self.assertEqual(self._count(extractor, [CHAT], **after), {CHAT: 1})
        later = extractor.get_messages(backup, CHAT, {}, 0, 0, **after)["total"]
        self.assertEqual(later, 2)
        for message in extractor.get_messages(backup, CHAT, {}, 0, 50, **dates)["messages"]:
            offset = extractor.get_message_offset(backup, CHAT, message["message_id"])["offset"] - later
            page = extractor.get_messages(backup, CHAT, {}, offset, 1, **dates)
            self.assertEqual(page["messages"][0]["message_id"], message["message_id"])
        conn.close()

    def test_a_reaction_from_the_dates_is_saved_but_not_counted_as_a_message(self):
        extractor, backup, dates, inside, folder = self._open(*SPANS[0])
        with sqlite3.connect(os.path.join(folder, "sms.db")) as conn:
            _add_reaction(conn, _nanoseconds(datetime.fromisoformat(dates["date_from"])))
        conn.close()
        page = extractor.get_messages(backup, CHAT, {}, 0, 50, **dates)
        self.assertEqual((page["total"], page["message_total"]), (len(inside) + 1, len(inside)))
        self.assertEqual(self._count(extractor, [CHAT], **dates), {CHAT: len(inside)})
        saved = extractor.export_conversation(backup, CHAT, {}, "txt", folder, display_name=NAMES[CHAT], **dates)
        self.assertCountEqual(self._texts(saved["file"]), [*inside, "Loved “middle”"])
        self.assertEqual((saved["message_count"], saved["reaction_count"]), (len(inside), 1))

    # ── Saves ────────────────────────────────────────────────────────────────

    @staticmethod
    def _texts(path):
        """The messages in a saved file, by their text."""
        with open(path, encoding="utf-8-sig", newline="") as f:
            if path.endswith(".csv"):
                return [row["Text"] for row in csv.DictReader(f)]
            body = f.read()
        if path.endswith(".html"):
            return re.findall(r'<div class="msg [^"]*">([^<]*)</div>', body)
        return [line.rsplit(": ", 1)[1] for line in body.splitlines() if line.startswith("[")]

    def test_every_format_saves_exactly_those_messages(self):
        for zone, first, last in SPANS:
            for fmt in ("txt", "csv", "html", "pdf_source"):
                with self.subTest(zone=zone, first=first, last=last, fmt=fmt):
                    extractor, backup, dates, inside, out = self._open(zone, first, last)
                    saved = extractor.export_conversation(
                        backup, CHAT, {}, fmt, out, display_name=NAMES[CHAT], **dates)
                    self.assertCountEqual(self._texts(saved["file"]), inside)
                    self.assertEqual(saved["message_count"], len(inside))

    def test_several_chats_save_only_those_messages_apart_and_together(self):
        zone, first, last = SPANS[0]
        for fmt in ("txt", "csv", "html", "pdf_source"):
            for mode in ("separate", "merged"):
                with self.subTest(fmt=fmt, mode=mode):
                    extractor, backup, dates, inside, out = self._open(zone, first, last)
                    chats = [CHAT, LATER_CHAT]
                    saved = extractor.export_conversations(backup, chats, NAMES, {}, fmt, out, mode=mode, **dates)
                    self.assertCountEqual([t for f in saved["files"] for t in self._texts(f)], inside)
                    self.assertEqual(len(saved["files"]), 2 if mode == "separate" else 1)
                    self.assertEqual(saved["message_count"], len(inside))

    def test_photos_only_saves_exactly_the_photos_from_those_days(self):
        chats = {"conversations": [{"chat_id": c, "display_name": n, "is_group": False} for c, n in NAMES.items()]}
        for zone, first, last in SPANS:
            extractor, backup, dates, inside, folder = self._open(zone, first, last)
            files = _add_photos(os.path.join(folder, "sms.db"), folder)
            backup.get_file.side_effect = lambda path, domain=None, files=files: files.get(path)
            extractor._describe_attachments = lambda backup, messages: None  # every file is in the backup
            extractor.list_conversations = lambda backup, contacts: chats
            everything = [f"{NAMES[LATER_CHAT]}: later {n}" for n in range(1, 4)]
            # One chat, several, and with one end of the dates left open
            for chat_ids, asked, want in (
                ([CHAT], dates, [f"{NAMES[CHAT]}: {t}" for t in inside]),
                ([CHAT, OTHER_CHAT, LATER_CHAT], dates, [f"{NAMES[CHAT]}: {t}" for t in inside]),
                ([LATER_CHAT], {"date_from": dates["date_from"]}, everything),
                ([OTHER_CHAT], {"date_to": dates["date_to"]}, [f"{NAMES[OTHER_CHAT]}: just before"]),
                ([LATER_CHAT], {}, everything),
                ([LATER_CHAT], dates, []),
            ):
                with self.subTest(zone=zone, first=first, last=last, chat_ids=chat_ids, asked=asked):
                    out = tempfile.mkdtemp(dir=folder)
                    saved = ChatMedia(extractor, None).save_pictures(
                        backup, {}, {"messages": dict.fromkeys(chat_ids)}, out, **asked)
                    self.assertEqual((saved["exported"], saved["errors"], saved["not_in_backup"]), (len(want), 0, 0))
                    names = os.listdir(saved["folder"]) if want else []
                    held = []
                    for name in names:
                        with open(os.path.join(saved["folder"], name), encoding="utf-8") as f:
                            held.append(f"{re.split(' [0-9]', name)[0]}: {f.read()}")
                    self.assertCountEqual(held, want)
                    if asked is dates:
                        # And each file's name says a day on that clock that's in the dates
                        days = {date.fromisoformat(re.search(r"\d{4}-\d\d-\d\d", n).group()) for n in names}
                        self.assertTrue(all(first <= day <= last for day in days), days)

    def test_a_pdf_is_planned_for_those_messages_only(self):
        extractor, backup, dates, inside, _ = self._open(*SPANS[0])
        groups = extractor.plan_pdf_parts(backup, [CHAT, LATER_CHAT], {}, **dates)["groups"]
        self.assertEqual([g["messages"] for g in groups], [len(inside), 0])


if __name__ == "__main__":
    unittest.main()
