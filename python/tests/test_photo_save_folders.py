"""
A Photos save says which folders it put the photos in.

Every Photos save in the app uses folder_structure "by_date", which puts each
file in <chosen folder>/<year>/<month> (or Unknown Date). The result said only
how many were saved, so the app couldn't say where: someone who opened the
folder they chose saw only a "2026" folder and thought nothing was saved
(OE-359). export_photos now lists those folders, relative to the chosen one,
with "/" between year and month on every computer.
"""

import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.dirname(__file__))
from test_photo_dates import _Backup, _Extractor, _asset  # noqa: E402


class TestPhotoSaveFolders(unittest.TestCase):

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.out = os.path.join(self._tmp.name, "saved")
        self.backup = _Backup(os.path.join(self._tmp.name, "backup"))

    def _export(self, assets: list, **options) -> dict:
        return _Extractor(assets).export_photos(self.backup, self.out, options)

    def test_by_date_save_lists_its_month_folders(self):
        assets = [
            _asset("A.JPG", self.backup.add("01" + "0" * 38, b"a"), "2026-12-03T10:00:00+00:00"),
            _asset("B.JPG", self.backup.add("02" + "0" * 38, b"b"), "2026-12-20T10:00:00+00:00"),
            _asset("C.JPG", self.backup.add("03" + "0" * 38, b"c"), "2025-03-01T10:00:00+00:00"),
        ]
        result = self._export(assets, folder_structure="by_date")
        self.assertEqual(result["exported"], 3)
        self.assertEqual(result["folders"], ["2025/03", "2026/12"])
        self.assertTrue(os.path.isfile(os.path.join(self.out, "2026", "12", "A.JPG")))

    def test_photos_without_a_date_are_in_unknown_date(self):
        assets = [
            _asset("A.JPG", self.backup.add("01" + "0" * 38, b"a"), "2026-12-03T10:00:00+00:00"),
            _asset("N.JPG", self.backup.add("02" + "0" * 38, b"n"), None),
        ]
        result = self._export(assets, folder_structure="by_date")
        self.assertEqual(result["folders"], ["2026/12", "Unknown Date"])

    def test_photos_already_there_count_too(self):
        assets = [_asset("A.JPG", self.backup.add("01" + "0" * 38, b"a"), "2026-12-03T10:00:00+00:00")]
        self._export(assets, folder_structure="by_date")
        again = self._export(assets, folder_structure="by_date")
        self.assertEqual((again["exported"], again["already_there"]), (1, 1))
        self.assertEqual(again["folders"], ["2026/12"])

    def test_failed_photos_add_no_folder(self):
        assets = [
            _asset("A.JPG", self.backup.add("01" + "0" * 38, b"a"), "2026-12-03T10:00:00+00:00"),
            _asset("GONE.JPG", "ff" + "0" * 38, "2019-01-01T10:00:00+00:00"),  # no file in the backup
        ]
        result = self._export(assets, folder_structure="by_date")
        self.assertEqual((result["exported"], result["errors"]), (1, 1))
        self.assertEqual(result["folders"], ["2026/12"])

    def test_flat_save_lists_no_folders(self):
        assets = [_asset("A.JPG", self.backup.add("01" + "0" * 38, b"a"))]
        result = self._export(assets)
        self.assertEqual(result["folders"], [])
        self.assertTrue(os.path.isfile(os.path.join(self.out, "A.JPG")))


if __name__ == "__main__":
    unittest.main()
