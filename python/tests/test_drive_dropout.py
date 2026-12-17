"""A backup on a drive that drops out for a moment and comes back (in-app report OE-337).

Windows, an unencrypted backup in a folder on another drive. The drive went away
and came back, and from then on every conversation and every save of one said
just "disk I/O error" (SQLite's words) until the backup was opened again: the
sms.db connection kept between calls had lost its file. ios-backup-core now
opens its databases again and tries once more (its tests/test_drive_dropout.py).
Here, what the app adds: get_attachment, which reads sms.db on the library's
connection itself, does the same, and an I/O error that still gets through
reaches the app as words someone can act on, never "disk I/O error".

Each test puts in the cache a connection that fails the way a dead one does.
"""

import os
import plistlib
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
for _path in (HERE, HERE.parent):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from ios_backup_core.extractors import messages as core_messages  # noqa: E402

from backup import DRIVE_READ_ERROR, BackupManager  # noqa: E402
from rpc_contract_support import load_engine_module  # noqa: E402
from test_messages_attachments import UDID, BackupFolder  # noqa: E402

SMS_DB = "Library/SMS/sms.db"
PHOTO = b"\xff\xd8\xff\xe0 not really a photo"


class _DeadConnection:
    """A connection whose drive went away: every query fails with "disk I/O error"."""

    def __init__(self, on_query=None):
        self.on_query = on_query
        self.closed = False

    def execute(self, *args, **kwargs):
        if self.on_query:
            self.on_query()
        raise sqlite3.OperationalError("disk I/O error")

    def close(self):
        self.closed = True


class Case(unittest.TestCase):
    """The engine with an unencrypted backup open: one chat, three photos."""

    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        folder = BackupFolder(root.name)
        for rowid in (1, 2, 3):
            folder.attach(rowid, f"IMG_000{rowid}.JPG", PHOTO)
        folder.open().close()
        self.dir = folder.dir
        with open(os.path.join(self.dir, "Info.plist"), "wb") as f:
            plistlib.dump({"Unique Identifier": UDID, "Device Name": "Phone", "Product Version": "26.5"}, f)
        with open(os.path.join(self.dir, "Manifest.plist"), "wb") as f:
            plistlib.dump({"IsEncrypted": False}, f)
        self.server = load_engine_module().SidecarServer()
        self.assertEqual(self.server.open_backup({"udid": UDID, "backup_dir": self.dir})["status"], "open")
        self.addCleanup(self.server.message_extractor.close_databases)
        self.addCleanup(self.server.backup_manager.close_backup, UDID)
        self.away = self.dir + " away"

    def call(self, method, **params):
        return self.server.handle_request({"id": 1, "method": method, "params": {"udid": UDID, **params}})

    def db_path(self):
        return self.server.backup_manager.get_open_backup(UDID).get_database(SMS_DB)

    def connections(self):
        return self.server.message_extractor._inner._connections

    def kill_connection(self, **kwargs):
        """Put a dead connection where the open sms.db one is, as a drive dropout leaves it."""
        self.call("get_messages", chat_id=1)
        db_path = self.db_path()
        self.assertIn(db_path, self.connections())
        self.connections()[db_path].close()
        self.connections()[db_path] = dead = _DeadConnection(**kwargs)
        return dead

    def unplug(self):
        os.rename(self.dir, self.away)

    def plug_in(self):
        os.rename(self.away, self.dir)


class TestAfterTheDriveCameBack(Case):

    def test_a_conversation_reads_again(self):
        expected = self.call("get_messages", chat_id=1)
        self.assertEqual(len(expected["result"]["messages"]), 3)
        dead = self.kill_connection()
        self.assertEqual(self.call("get_messages", chat_id=1), expected)
        self.assertTrue(dead.closed)
        self.assertIsInstance(self.connections()[self.db_path()], sqlite3.Connection)

    def test_a_photo_reads_again(self):
        """get_attachment reads sms.db on the library's connection (_attachment_row): it opens it again too."""
        dead = self.kill_connection()
        result = self.call("get_attachment", attachment_id=2)
        self.assertNotIn("error", result)
        self.assertEqual(result["result"]["filename"], "IMG_0002.JPG")
        self.assertTrue(dead.closed)

    def test_the_list_of_conversations_and_a_search_read_again(self):
        expected = (self.call("list_conversations"), self.call("search_messages", query="x"))
        self.kill_connection()
        self.assertEqual(self.call("list_conversations"), expected[0])
        self.kill_connection()
        self.assertEqual(self.call("search_messages", query="x"), expected[1])


class TestWhenItStillCantRead(Case):

    def test_a_drive_that_keeps_failing_says_what_to_do(self):
        self.kill_connection()

        def failing(db_path, backup=None, ignore_wal=False):
            raise sqlite3.OperationalError("disk I/O error")

        out = tempfile.TemporaryDirectory()
        self.addCleanup(out.cleanup)
        with mock.patch.object(core_messages, "connect_readonly", failing):
            for method, params in (("get_messages", {"chat_id": 1}), ("get_attachment", {"attachment_id": 2}),
                                   ("export_conversation", {"chat_id": 1, "format": "txt", "output_dir": out.name})):
                with self.subTest(method):
                    error = self.call(method, **params)["error"]
                    self.assertEqual(error["message"], DRIVE_READ_ERROR)
                    self.assertNotIn("disk I/O", error["message"])
        self.assertEqual(self.connections(), {})
        # Once the drive reads again, so does the conversation.
        self.assertEqual(len(self.call("get_messages", chat_id=1)["result"]["messages"]), 3)

    def test_the_drive_going_during_a_read_says_the_folder_is_gone(self):
        self.kill_connection(on_query=self.unplug)
        # Windows won't rename a folder with a file open in it. A drive that really goes away goes
        # whatever is open, so this is only for the rename standing in for it.
        self.server.backup_manager.get_open_backup(UDID)._close_manifest_conn()
        try:
            error = self.call("get_messages", chat_id=1)["error"]
        finally:
            self.plug_in()
        self.assertTrue(error["message"].startswith("OpenExtract can't reach this backup now."), error)
        self.assertIn(f"It was in {self.dir}, and that folder isn't there any more.", error["message"])
        self.assertEqual(self.connections(), {})
        self.assertEqual(len(self.call("get_messages", chat_id=1)["result"]["messages"]), 3)

    def test_other_sqlite_errors_keep_their_words(self):
        self.call("get_messages", chat_id=1)
        db_path = self.db_path()
        broken = _DeadConnection()
        broken.execute = mock.Mock(side_effect=sqlite3.OperationalError("no such table: message"))
        self.connections()[db_path].close()
        self.connections()[db_path] = broken
        self.assertEqual(self.call("get_messages", chat_id=1)["error"]["message"], "no such table: message")
        self.assertIs(self.connections()[db_path], broken)
        self.connections().clear()


class TestReadError(unittest.TestCase):

    def test_with_no_backup_open(self):
        self.assertEqual(BackupManager().read_error("00008110-0000000000000001"), DRIVE_READ_ERROR)
        self.assertEqual(BackupManager().read_error(None), DRIVE_READ_ERROR)

    def test_it_reads_plainly(self):
        for words in ("disk I/O", "SQLite", "sqlite", "Errno", "OperationalError"):
            self.assertNotIn(words, DRIVE_READ_ERROR)
        self.assertIn("try again", DRIVE_READ_ERROR)


if __name__ == "__main__":
    unittest.main()
