"""Tests for the years a backup covers (backup_days.py), which are the only ones the calendar offers."""

import os
import sqlite3
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from backup_days import backup_days  # noqa: E402
from test_year_counts import _NANO, _apple, _Base, _FakeBackup, _local_noon  # noqa: E402


class TestBackupDays(_Base):
    def _ask(self, backup):
        return backup_days(backup, {}, self.counter, self.photos)

    def test_each_kind_adds_its_years(self):
        backup = self._sms([(1, _apple(_local_noon(2024, 8, 11)) * _NANO, 0, None, [1])])
        self.notes.list_notes.return_value = {"notes": [{"created": _local_noon(2015, 3, 3).isoformat()}]}
        self.assertEqual(self._ask(backup), {"years": [2015, 2024], "first": "2015-03-03", "last": "2024-08-11", "complete": True})

    def test_it_goes_to_the_day_the_backup_was_made(self):
        backup = self._sms([(1, _apple(_local_noon(2025, 12, 30)) * _NANO, 0, None, [1])])
        backup.info = {"last_backup": _local_noon(2026, 1, 2).isoformat()}
        found = self._ask(backup)
        self.assertEqual((found["years"], found["last"]), ([2025, 2026], "2026-01-02"))

    def test_whatsapp_adds_its_years(self):
        found = self._ask(self._chat_storage([(1, _apple(_local_noon(2013, 5, 6))), (1, 0), (1, None), (1, 9e15)],
                                             [(1, "individual", "+15555550100", "15555550100@s.whatsapp.net")]))
        self.assertEqual((found["years"], found["first"]), ([2013], "2013-05-06"))

    def test_hidden_photos_and_ones_from_before_2001_count(self):
        path = self._db("Photos.sqlite", "CREATE TABLE ZASSET (Z_PK INTEGER PRIMARY KEY, ZDATECREATED REAL, ZHIDDEN INTEGER, ZTRASHEDSTATE INTEGER);", [
            ("INSERT INTO ZASSET (ZDATECREATED, ZHIDDEN, ZTRASHEDSTATE) VALUES (?, ?, 0)",
             [(_apple(_local_noon(1988, 7, 4)), 0), (_apple(_local_noon(2019, 7, 4)), 1)]),
        ])
        self.photos._inner._open_photos_db.side_effect = lambda _: sqlite3.connect(path)
        self.photos.ids_in_backup.return_value = None
        self.assertEqual(self._ask(_FakeBackup({}))["years"], [1988, 2019])

    def test_says_when_something_couldnt_be_read(self):
        self.calls.list_calls.side_effect = RuntimeError("damaged")
        self.notes.list_notes.return_value = {"notes": [{"created": _local_noon(2015, 3, 3).isoformat()}]}
        found = self._ask(_FakeBackup({}))
        self.assertEqual((found["years"], found["complete"]), ([2015], False))

    def test_an_empty_backup_has_none(self):
        self.assertEqual(self._ask(_FakeBackup({})), {"years": [], "first": None, "last": None, "complete": True})


if __name__ == "__main__":
    unittest.main()
