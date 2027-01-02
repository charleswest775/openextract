"""
A Photos save says which folders it put the photos in, and a picked set goes into one of its own.

Saving the whole library uses folder_structure "by_date", which puts each file in
<chosen folder>/<year>/<month> (or Unknown Date). The result said only how many
were saved, so the app couldn't say where: someone who opened the folder they
chose saw only a "2026" folder and thought nothing was saved (OE-359).
export_photos now lists those folders, relative to the chosen one, with "/"
between year and month on every computer.

An album, some dates, one kind or the photos ticked go into one folder named for
them (``folder``), with no folders inside. People looking for the 14 videos they
saved found 2025/08 and read it as a date. Saving the same set there again finds
that folder and adds only what's missing.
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

    def test_a_save_with_no_folder_of_its_own_says_nothing_of_one(self):
        assets = [_asset("A.JPG", self.backup.add("01" + "0" * 38, b"a"))]
        self.assertNotIn("folder", self._export(assets, folder_structure="by_date"))


class _Picked(_Extractor):
    """The same, for photos picked by their uuids (their file names here)."""

    def photos_by_uuid(self, backup, uuids):
        return [a for a in self.assets if a["filename"] in uuids]


class TestPickedSetFolder(unittest.TestCase):

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.out = os.path.join(self._tmp.name, "Desktop")
        self.backup = _Backup(os.path.join(self._tmp.name, "backup"))
        self._ids = 0

    def _photo(self, name: str, content: bytes, when="2026-12-03T10:00:00+00:00") -> dict:
        self._ids += 1
        return _asset(name, self.backup.add(f"{self._ids:02d}" + "0" * 38, content), when)

    def _save(self, assets: list, folder: str = "Videos", out: str = "", **options) -> dict:
        if "uuids" in options:
            options["uuids"] = [a["filename"] for a in assets]
        result = _Picked(assets).export_photos(self.backup, out or self.out, {"folder": folder, **options})
        self.assertEqual((result.get("error"), result["errors"]), (None, 0))
        return result

    def _tree(self, *folder: str) -> list:
        root = os.path.join(self.out, *folder)
        return sorted(os.path.relpath(os.path.join(parent, name), root).replace(os.sep, "/")
                      for parent, _, names in os.walk(root) for name in names)

    def _put(self, content: bytes, *path: str) -> None:
        full = os.path.join(self.out, *path)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        with open(full, "wb") as f:
            f.write(content)

    def test_one_new_folder_with_nothing_but_the_photos_in_it(self):
        result = self._save([self._photo("A.MOV", b"a"), self._photo("B.MOV", b"b", "2019-03-01T10:00:00+00:00")])
        self.assertEqual(self._tree(), ["Videos/A.MOV", "Videos/B.MOV"])
        self.assertEqual((result["folder"], result["folder_is_new"], result["folders"]),
                         (os.path.join(self.out, "Videos"), True, []))
        self.assertEqual(result["output_dir"], self.out)

    def test_two_photos_of_one_name_are_both_there(self):
        self._save([self._photo("IMG_0001.JPG", b"first"), self._photo("img_0001.jpg", b"second")])
        self.assertEqual(self._tree(), ["Videos/IMG_0001.JPG", "Videos/img_0001 (2).jpg"])

    def test_saving_it_again_adds_only_what_is_missing(self):
        assets = [self._photo("IMG_0001.JPG", b"first"), self._photo("IMG_0001.JPG", b"second"), self._photo("B.JPG", b"b")]
        self._save(assets)
        os.remove(os.path.join(self.out, "Videos", "B.JPG"))
        again = self._save(assets + [self._photo("C.JPG", b"c")])
        self.assertEqual((again["exported"], again["already_there"], again["folder_is_new"]), (4, 2, False))
        self.assertEqual(self._tree(), ["Videos/B.JPG", "Videos/C.JPG", "Videos/IMG_0001 (2).JPG", "Videos/IMG_0001.JPG"])

    def test_choosing_that_folder_itself_the_next_time_adds_to_it_too(self):
        assets = [self._photo("A.MOV", b"a")]
        folder = self._save(assets, "Mt. Hood 2025")["folder"]
        again = self._save(assets + [self._photo("B.MOV", b"b")], "Mt. Hood 2025", out=folder)
        self.assertEqual((again["folder"], again["already_there"]), (folder, 1))
        self.assertEqual(self._tree(), ["Mt. Hood 2025/A.MOV", "Mt. Hood 2025/B.MOV"])

    def test_a_folder_of_that_name_with_other_things_in_it_is_left_alone(self):
        # Windows and Linux give everyone a Videos folder, and the file there can have a photo's name
        self._put(b"mine", "Videos", "A.MOV")
        result = self._save([self._photo("A.MOV", b"a")])
        self.assertEqual(result["folder"], os.path.join(self.out, "Videos (2)"))
        self.assertEqual(self._tree(), ["Videos (2)/A.MOV", "Videos/A.MOV"])
        # And the second one is found again too
        self.assertEqual(self._save([self._photo("A.MOV", b"a")])["folder"], os.path.join(self.out, "Videos (2)"))

    def test_a_folder_chosen_for_its_name_that_holds_other_things_gets_the_set_inside(self):
        self._put(b"mine", "Videos", "Holiday.mp4")
        result = self._save([self._photo("A.MOV", b"a")], out=os.path.join(self.out, "Videos"))
        self.assertEqual(result["folder"], os.path.join(self.out, "Videos", "Videos"))

    def test_an_empty_folder_of_that_name_is_used(self):
        os.makedirs(os.path.join(self.out, "Videos"))
        self._put(b"", "Videos", ".DS_Store")  # Finder leaves one in a folder it has shown
        result = self._save([self._photo("A.MOV", b"a")])
        self.assertEqual((result["folder"], result["folder_is_new"]), (os.path.join(self.out, "Videos"), False))

    def test_a_file_of_that_name_is_not_replaced(self):
        self._put(b"a file", "Videos")
        self.assertEqual(self._save([self._photo("A.MOV", b"a")])["folder"], os.path.join(self.out, "Videos (2)"))

    def test_photos_picked_by_hand_get_a_folder_with_only_them(self):
        a, b, c = (self._photo(f"{name}.JPG", name.encode()) for name in "ABC")
        name = "Selected photos, Dec 2026"
        self._save([a, b], name, uuids=True)
        self.assertEqual(self._save([a, b], name, uuids=True)["already_there"], 2)
        # One more ticked: the same folder. Others: a folder of their own, though B is in the first
        self._save([a, b, c], name, uuids=True)
        self.assertEqual(self._tree(), [f"{name}/{n}.JPG" for n in "ABC"])
        self.assertEqual(self._save([b, c], name, uuids=True)["folder"], os.path.join(self.out, f"{name} (2)"))

    def test_what_computers_leave_in_a_folder_is_not_taken_for_something_else(self):
        assets = [self._photo("A.JPG", b"a"), self._photo("B.JPG", b"b")]
        name = "Selected photos, Dec 2026"
        self._save(assets, name, uuids=True)
        for left in (".DS_Store", "._A.JPG", "Thumbs.db", "OpenExtract-1a2b3c4d.partial"):
            self._put(b"x", name, left)
        again = self._save(assets, name, uuids=True)
        self.assertEqual((again["folder"], again["already_there"]), (os.path.join(self.out, name), 2))

    @unittest.skipIf(os.name == "nt" or not hasattr(os, "geteuid") or os.geteuid() == 0, "needs folder permissions")
    def test_a_folder_it_cannot_write_in_stops_the_save(self):
        assets = [self._photo("A.MOV", b"a")]
        folder = self._save(assets)["folder"]
        os.chmod(folder, 0o555)
        self.addCleanup(os.chmod, folder, 0o755)
        result = _Picked(assets + [self._photo("B.MOV", b"b")]).export_photos(self.backup, self.out, {"folder": "Videos"})
        self.assertIn("can't save in that folder", result["error"])

    def test_the_name_is_one_windows_takes(self):
        for asked, made in (("2025/08: Trip?", "2025 08 Trip"), ("..", "Photos"), ("Karin & Ben.", "Karin & Ben"),
                            ("AUX", "_AUX"), ("..\\..\\up", "up"), ("L" * 200, "L" * 100)):
            with self.subTest(asked):
                result = self._save([self._photo("A.MOV", b"a")], asked)
                self.assertEqual(result["folder"], os.path.join(self.out, made))
                self.assertTrue(os.path.isfile(os.path.join(self.out, made, "A.MOV")))

    def test_nothing_saved_leaves_no_folder(self):
        result = _Picked([_asset("GONE.JPG", "ff" + "0" * 38)]).export_photos(self.backup, self.out, {"folder": "Videos"})
        self.assertEqual((result["exported"], result["errors"], result["folder"]), (0, 1, None))
        self.assertEqual(os.listdir(self.out), [])


if __name__ == "__main__":
    unittest.main()
