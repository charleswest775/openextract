"""Tests for backup_dedupe.py: a file the iPhone sends more than once is stored once (OE-344)."""

import os
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import backup_dedupe  # noqa: E402
from backup_dedupe import MIN_SIZE, Repeats  # noqa: E402


def _name(n: int) -> str:
    return f"{n:040x}"


class TestRepeats(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._tmp.name
        self.addCleanup(self._tmp.cleanup)
        if not backup_dedupe.links_work(self.root):
            self.skipTest("this drive can't make hard links")
        self.repeats = Repeats()

    def _write(self, rel: str, data: bytes) -> str:
        path = os.path.join(self.root, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
        return path

    def test_a_repeated_file_is_stored_once(self):
        data = os.urandom(MIN_SIZE + 10)
        first = self._write(f"Snapshot/aa/{_name(1)}", data)
        second = self._write(f"Snapshot/bb/{_name(2)}", data)
        self.repeats.arrived(first)
        self.repeats.arrived(second)
        self.assertTrue(os.path.samefile(first, second))
        with open(second, "rb") as f:
            self.assertEqual(f.read(), data)
        self.assertEqual(self.repeats.linked, 1)
        self.assertEqual(self.repeats.bytes_saved, MIN_SIZE + 10)

    def test_same_size_but_different_contents_stay_apart(self):
        first = self._write(f"aa/{_name(1)}", b"a" * MIN_SIZE)
        second = self._write(f"bb/{_name(2)}", b"b" * MIN_SIZE)
        self.repeats.arrived(first)
        self.repeats.arrived(second)
        self.assertFalse(os.path.samefile(first, second))
        self.assertEqual(self.repeats.linked, 0)
        self.assertEqual(self.repeats.compared, 1)

    def test_small_files_and_the_backups_own_files_are_left_alone(self):
        small = os.urandom(1000)
        for rel in (f"aa/{_name(1)}", f"bb/{_name(2)}"):
            self.repeats.arrived(self._write(rel, small))
        big = os.urandom(MIN_SIZE)
        for rel in ("Manifest.db", "Manifest.db-copy"):
            self.repeats.arrived(self._write(rel, big))
        self.assertEqual(self.repeats.linked, 0)
        self.assertEqual(self.repeats.compared, 0)

    def test_a_moved_file_is_still_found(self):
        """The device sends files into Snapshot/ and moves them into place."""
        data = os.urandom(MIN_SIZE)
        sent = self._write(f"Snapshot/aa/{_name(1)}", data)
        self.repeats.arrived(sent)
        moved = os.path.join(self.root, "aa", _name(1))
        os.makedirs(os.path.dirname(moved))
        os.replace(sent, moved)
        self.repeats.arrived(moved, moved_from=sent)
        again = self._write(f"bb/{_name(2)}", data)
        self.repeats.arrived(again)
        self.assertTrue(os.path.samefile(moved, again))

    def test_a_file_written_again_is_read_again(self):
        path = self._write(f"aa/{_name(1)}", b"a" * MIN_SIZE)
        self.repeats.arrived(path)
        os.unlink(path)  # the guarded DeviceLink writes a new file
        self._write(f"aa/{_name(1)}", b"b" * MIN_SIZE)
        self.repeats.arrived(path)
        other = self._write(f"bb/{_name(2)}", b"b" * MIN_SIZE)
        self.repeats.arrived(other)
        self.assertTrue(os.path.samefile(path, other))

    def test_a_drive_without_links_keeps_every_file_as_sent(self):
        data = os.urandom(MIN_SIZE)
        first = self._write(f"aa/{_name(1)}", data)
        second = self._write(f"bb/{_name(2)}", data)
        self.repeats.arrived(first)
        with patch("backup_dedupe.os.link", side_effect=OSError(1, "Operation not permitted")):
            self.repeats.arrived(second)
        self.assertFalse(os.path.samefile(first, second))
        self.assertFalse(self.repeats.enabled)
        with open(second, "rb") as f:
            self.assertEqual(f.read(), data)
        self.assertFalse(os.path.exists(second + ".openextract-link"))
        third = self._write(f"cc/{_name(3)}", data)
        self.repeats.arrived(third)  # off for the rest of the backup
        self.assertEqual(self.repeats.compared, 1)


class TestAttach(unittest.TestCase):
    def test_reports_uploads_and_moves_through_the_devicelink(self):
        try:
            from pymobiledevice3.services.device_link import DeviceLink
        except ImportError:
            self.skipTest("pymobiledevice3 isn't installed")
        from pathlib import Path

        with tempfile.TemporaryDirectory() as root:
            if not backup_dedupe.links_work(root):
                self.skipTest("this drive can't make hard links")
            dl = DeviceLink(None, Path(root), preserve_file=lambda f, d: True)
            repeats = Repeats()
            self.assertTrue(repeats.attach(dl))
            data = os.urandom(MIN_SIZE)
            for n, rel in enumerate(("aa", "bb"), 1):
                os.makedirs(os.path.join(root, rel))
                with open(os.path.join(root, rel, _name(n)), "wb") as f:
                    f.write(data)
                dl.post_file_receive(f"{rel}/{_name(n)}", "HomeDomain/Library/clip.mov")
            self.assertEqual(repeats.linked, 1)


if __name__ == "__main__":
    unittest.main()
