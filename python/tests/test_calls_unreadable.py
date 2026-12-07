"""
Call history that is in the backup but isn't a database (in-app report OE-267).

An unencrypted iOS 27 backup can list Library/CallHistoryDB/CallHistory.storedata
and hold content that isn't a SQLite database. The Calls screen showed SQLite's
"file is not a database". Through the engine's handlers, over real (minimal)
backups whose call history is junk bytes:

  * unencrypted: list_calls is the "requires encryption" empty state with its
    advice, as for a backup without call history, and nothing that counts calls
    (home screen, Year, data bundle, saving calls) fails or shows an error;
  * encrypted: list_calls is an error in plain words; Year says that error,
    never SQLite's own text.

The encrypted backup is made with ios-backup-core's backupgen; that case skips
without it (or fails when OPENEXTRACT_REQUIRE_GENERATED=1).
"""

import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
from rpc_contract_support import load_engine_module, skip_or_fail  # noqa: E402
import whatsapp_backup as wb  # noqa: E402

CALL_DB = ("HomeDomain", "Library/CallHistoryDB/CallHistory.storedata")
JUNK = bytes(range(256)) * 64  # not a database: what a reader gets from protected content
PLAIN_UDID = "00008101-00000000000C0267"
ENCRYPTED_UDID = "00008101-00000000000E0267"
PASSWORD = "test"
NEEDS_ENCRYPTION = "Call history not found. Apple requires backups to be encrypted"
UNREADABLE = "Call history is in this backup but could not be read. The backup may be incomplete or damaged."
SQLITE_WORDS = ("not a database", "sqlite", "malformed", "DatabaseError")


class _Case(unittest.TestCase):

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.server = load_engine_module().SidecarServer()
        self.addCleanup(self._close_all)

    def _close_all(self):
        for udid in list(self.server.backup_manager._open_backups):
            self.server.backup_manager.close_backup(udid)

    def call(self, method, **params):
        result = self.server.methods[method](params)
        text = json.dumps(result)  # what goes back to the app must be plain JSON as it is
        for words in SQLITE_WORDS:
            self.assertNotIn(words.lower(), text.lower(), f"{method} said SQLite's own words")
        return result


class TestUnencrypted(_Case):

    def setUp(self):
        super().setUp()
        backup_dir = wb.make_minimal_plain(self.tmp / PLAIN_UDID, {CALL_DB: JUNK}, PLAIN_UDID)
        self.assertEqual(self.call("open_backup", udid=PLAIN_UDID, backup_dir=str(backup_dir))["status"], "open")

    def test_calls_need_an_encrypted_backup(self):
        result = self.call("list_calls", udid=PLAIN_UDID)
        self.assertEqual(result["calls"], [])
        self.assertEqual(result["empty_reason"], "requires_encryption")
        self.assertTrue(result["error"].startswith(NEEDS_ENCRYPTION))

    def test_nothing_that_counts_calls_fails(self):
        stats = self.call("get_backup_stats", udid=PLAIN_UDID)
        self.assertEqual(stats["overview"]["total_calls"], 0)
        self.assertFalse([e for e in stats.get("errors", []) if e.startswith("calls")])
        year = self.call("get_year_counts", udid=PLAIN_UDID, year=2026)
        self.assertNotIn("call", year["errors"])
        saved = self.call("export_calls", udid=PLAIN_UDID, output_dir=str(self.tmp / "out"), format="csv")
        self.assertEqual(saved, {"success": False, "error": "No calls found to export."})


class TestEncrypted(_Case):

    def setUp(self):
        super().setUp()
        root = wb.backupgen_root()
        if root is None:
            skip_or_fail("ios-backup-core's backupgen wasn't found; set OPENEXTRACT_IOS_BACKUP_CORE")
        container, _ = wb._backupgen()
        device = container.Device(name="Calls test iPhone", product_type="iPhone13,1", product_name="iPhone 12 mini",
                                  ios="27.2.1", build="25C100", phone_number="+1 202 555 0100", udid=ENCRYPTED_UDID)
        writer = container.BackupWriter(self.tmp, device, datetime(2026, 12, 1, tzinfo=timezone.utc),
                                        wb.SCHEMA_VERSION, password=PASSWORD, seed=7)
        writer.add_file(*CALL_DB, JUNK)
        backup_dir = writer.finalize()
        opened = self.call("open_backup", udid=ENCRYPTED_UDID, backup_dir=str(backup_dir), password=PASSWORD)
        self.assertEqual(opened["status"], "open")

    def test_calls_say_in_plain_words_they_couldnt_be_read(self):
        result = self.call("list_calls", udid=ENCRYPTED_UDID)
        self.assertEqual(result["calls"], [])
        self.assertEqual(result["error"], UNREADABLE)
        self.assertNotIn("empty_reason", result)

    def test_year_and_home_say_the_same_plain_words(self):
        year = self.call("get_year_counts", udid=ENCRYPTED_UDID, year=2026)
        self.assertEqual(year["errors"].get("call"), UNREADABLE)
        self.assertEqual(self.call("get_backup_stats", udid=ENCRYPTED_UDID)["overview"]["total_calls"], 0)


if __name__ == "__main__":
    unittest.main()
