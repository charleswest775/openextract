"""
Photo stats on iOS 13 and earlier, where Photos.sqlite calls the assets table
ZGENERICASSET instead of ZASSET (found by the corpus tests on a real iOS 13.4.1
backup: the dashboard reported 0 photos).
"""

import os
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import MagicMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from stats import StatsComputer  # noqa: E402


class TestPhotoStatsBeforeIOS14(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = os.path.join(self.tmp.name, "Photos.sqlite")
        conn = sqlite3.connect(self.db)
        conn.executescript(
            """
            CREATE TABLE ZGENERICASSET (Z_PK INTEGER PRIMARY KEY, ZKIND INTEGER, ZTRASHEDSTATE INTEGER,
                                        ZDATECREATED TIMESTAMP, ZLATITUDE FLOAT, ZLONGITUDE FLOAT,
                                        ZFAVORITE INTEGER, ZDURATION FLOAT);
            -- iOS 13 also stores -180, -180 for "no location"
            INSERT INTO ZGENERICASSET VALUES (1, 0, 0, 600000000, 35.6, -78.8, 1, 0);
            INSERT INTO ZGENERICASSET VALUES (2, 0, 0, 600000100, -180, -180, 0, 0);
            INSERT INTO ZGENERICASSET VALUES (3, 1, 0, 600000200, -180, -180, 0, 12.5);
            INSERT INTO ZGENERICASSET VALUES (4, 0, 1, 600000300, -180, -180, 0, 0);  -- trashed
            """
        )
        conn.commit()
        conn.close()
        # Only what a backup accessor has: a bare MagicMock would also "have" get_database().
        self.backup = MagicMock(spec=["get_file", "backup_dir"])
        self.backup.backup_dir = self.tmp.name
        self.backup.get_file.side_effect = (
            lambda path, *a, **k: self.db if path == "Media/PhotoData/Photos.sqlite" else None
        )

    def tearDown(self):
        self.tmp.cleanup()

    def test_counts_photos_and_videos(self):
        stats = StatsComputer()._photo_stats(self.backup)
        self.assertEqual(stats["total_photos"], 2)
        self.assertEqual(stats["total_videos"], 1)
        self.assertEqual(stats["with_location"], 1)


class TestPhotoStatsKinds(unittest.TestCase):
    """Every still is ZKIND 0: a Live Photo is ZKINDSUBTYPE 2 and a screenshot 10 (OE-379)."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = os.path.join(self.tmp.name, "Photos.sqlite")
        conn = sqlite3.connect(self.db)
        conn.executescript(
            """
            CREATE TABLE ZASSET (Z_PK INTEGER PRIMARY KEY, ZKIND INTEGER, ZKINDSUBTYPE INTEGER,
                                 ZTRASHEDSTATE INTEGER, ZDATECREATED TIMESTAMP, ZDURATION FLOAT);
            INSERT INTO ZASSET VALUES (1, 0, 0, 0, 700000000, 0);      -- a photo
            INSERT INTO ZASSET VALUES (2, 0, 2, 0, 700000100, 0);      -- a Live Photo
            INSERT INTO ZASSET VALUES (3, 0, 2, 0, 700000200, 0);      -- a Live Photo
            INSERT INTO ZASSET VALUES (4, 0, 10, 0, 700000300, 0);     -- a screenshot
            INSERT INTO ZASSET VALUES (5, 1, 101, 0, 700000400, 4.0);  -- a slow-motion video
            INSERT INTO ZASSET VALUES (6, 0, 1, 0, 700000500, 0);      -- a panorama
            """
        )
        conn.commit()
        conn.close()
        self.backup = MagicMock(spec=["get_file", "backup_dir"])
        self.backup.backup_dir = self.tmp.name
        self.backup.get_file.side_effect = (
            lambda path, *a, **k: self.db if path == "Media/PhotoData/Photos.sqlite" else None
        )

    def tearDown(self):
        self.tmp.cleanup()

    def test_live_photos_and_screenshots_have_their_own_kind(self):
        stats = StatsComputer()._photo_stats(self.backup)
        self.assertEqual(stats["by_kind"], {"photo": 2, "video": 1, "live_photo": 2, "screenshot": 1})
        self.assertEqual((stats["total_photos"], stats["total_videos"]), (5, 1))
        self.assertEqual(stats["total_video_duration_seconds"], 4.0)


if __name__ == "__main__":
    unittest.main()
