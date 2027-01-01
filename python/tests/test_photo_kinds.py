"""
Live Photos and screenshots on the Photos screen (OE-379).

Its Show menu has Live Photos and Screenshots, and both were always empty: every still was
listed as "photo". Now that they're told apart, "Photos" still has to mean every still picture,
in the list and in a save, as most photos an iPhone takes are Live Photos.
"""

import os
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from photos import PhotoExtractor, is_of_kind  # noqa: E402
from stats import StatsComputer  # noqa: E402

# (file name, ZKIND, ZKINDSUBTYPE)
ASSETS = [
    ("IMG_0001.HEIC", 0, 0),
    ("IMG_0002.HEIC", 0, 2),
    ("IMG_0003.HEIC", 0, 2),
    ("IMG_0004.PNG", 0, 10),
    ("IMG_0005.MOV", 1, 0),
    ("IMG_0006.MOV", 1, 103),  # a screen recording
]
# The moving part of IMG_0002, which Photos.sqlite has no row of its own for.
LIVE_VIDEO = "IMG_0002.MOV"


class _FakeBackup:
    """An unencrypted backup: a Photos.sqlite and the files of ASSETS, on disk."""

    encrypted = False
    udid = "test"

    def __init__(self, root: str):
        self.backup_dir = root
        self.photos_db = os.path.join(root, "Photos.sqlite")
        self.files = {}
        for n, name in enumerate([a[0] for a in ASSETS] + [LIVE_VIDEO], start=1):
            file_id = f"{n:02d}" + "0" * 38
            os.makedirs(os.path.join(root, file_id[:2]), exist_ok=True)
            with open(os.path.join(root, file_id[:2], file_id), "wb") as f:
                f.write(bytes([n]) * 16)
            self.files[f"Media/DCIM/100APPLE/{name}"] = file_id
        conn = sqlite3.connect(self.photos_db)
        conn.execute("CREATE TABLE ZASSET (Z_PK INTEGER PRIMARY KEY, ZUUID VARCHAR, ZDIRECTORY VARCHAR, "
                     "ZFILENAME VARCHAR, ZKIND INTEGER, ZKINDSUBTYPE INTEGER, ZDATECREATED TIMESTAMP, "
                     "ZTRASHEDSTATE INTEGER, ZDURATION FLOAT)")
        conn.execute("CREATE TABLE ZGENERICALBUM (Z_PK INTEGER PRIMARY KEY, ZTITLE VARCHAR, ZKIND INTEGER)")
        conn.executemany(
            "INSERT INTO ZASSET VALUES (?, ?, 'DCIM/100APPLE', ?, ?, ?, ?, 0, ?)",
            [(pk, f"UUID-{pk}", name, kind, subtype, 700000000 + pk, 5.0 if kind == 1 else 0.0)
             for pk, (name, kind, subtype) in enumerate(ASSETS, start=1)],
        )
        conn.commit()
        conn.close()

    def get_file(self, relative_path, domain="HomeDomain"):
        if (domain, relative_path) == ("CameraRollDomain", "Media/PhotoData/Photos.sqlite"):
            return self.photos_db
        file_id = self.files.get(relative_path) if domain == "CameraRollDomain" else None
        return os.path.join(self.backup_dir, file_id[:2], file_id) if file_id else None

    def list_files(self, domain=None, path_like=None):
        prefix = (path_like or "%").rstrip("%")
        return [{"hash": h, "domain": "CameraRollDomain", "path": p}
                for p, h in self.files.items() if p.startswith(prefix)]

    def _lookup_file_hash(self, relative_path, domain):
        return self.files.get(relative_path)


class PhotoKindTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        root = os.path.join(self._tmp.name, "backup")
        os.makedirs(root)
        self.backup = _FakeBackup(root)
        self.extractor = PhotoExtractor()

    def _save(self, **options):
        out = os.path.join(self._tmp.name, f"out{len(os.listdir(self._tmp.name))}")
        result = self.extractor.export_photos(self.backup, out, options)
        self.assertEqual(result["errors"], 0)
        return sorted(os.listdir(out))

    def test_live_photos_and_screenshots_are_listed_as_such(self):
        kinds = {p["filename"]: p["kind"] for p in self.extractor.list_photos(self.backup)["photos"]}
        self.assertEqual(kinds, {
            "IMG_0001.HEIC": "photo", "IMG_0002.HEIC": "live_photo", "IMG_0003.HEIC": "live_photo",
            "IMG_0004.PNG": "screenshot", "IMG_0005.MOV": "video", "IMG_0006.MOV": "video",
        })

    def test_one_photos_details_say_the_same(self):
        self.assertEqual(self.extractor.get_photo_metadata(self.backup, "UUID-2")["kind"], "live_photo")
        self.assertEqual(self.extractor.get_photo_metadata(self.backup, "UUID-4")["kind"], "screenshot")

    def test_an_edited_photos_details_say_so_on_ios_26(self):
        """Its library has ZADJUSTMENTSSTATE where older ones have ZHASADJUSTMENTS."""
        conn = sqlite3.connect(self.backup.photos_db)
        conn.execute("ALTER TABLE ZASSET ADD COLUMN ZADJUSTMENTSSTATE INTEGER")
        conn.execute("UPDATE ZASSET SET ZADJUSTMENTSSTATE = CASE WHEN Z_PK = 2 THEN 2 ELSE 0 END")
        conn.commit()
        conn.close()
        self.assertEqual([self.extractor.get_photo_metadata(self.backup, f"UUID-{pk}")["has_adjustments"] for pk in (1, 2)],
                         [False, True])

    def test_the_overview_counts_them_as_the_photos_screen_does(self):
        photos = StatsComputer(self.extractor).compute(self.backup, {})["photos"]
        self.assertEqual(photos["by_kind"], {"photo": 1, "live_photo": 2, "screenshot": 1, "video": 2})
        self.assertEqual((photos["total_photos"], photos["total_videos"]), (4, 2))

    def test_saving_everything_saves_the_live_photos(self):
        self.assertEqual(self._save(), sorted(a[0] for a in ASSETS))

    def test_saving_one_kind(self):
        self.assertEqual(self._save(kind="live_photo"), ["IMG_0002.HEIC", "IMG_0003.HEIC"])
        self.assertEqual(self._save(kind="screenshot"), ["IMG_0004.PNG"])
        self.assertEqual(self._save(kind="video"), ["IMG_0005.MOV", "IMG_0006.MOV"])

    def test_photos_means_every_still_picture(self):
        self.assertEqual(self._save(kind="photo"),
                         ["IMG_0001.HEIC", "IMG_0002.HEIC", "IMG_0003.HEIC", "IMG_0004.PNG"])
        self.assertFalse(is_of_kind({"kind": "video"}, "photo"))
        self.assertFalse(is_of_kind({"kind": "unknown"}, "photo"))


if __name__ == "__main__":
    unittest.main()
