"""The log lines about room for a backup (backup_room_log.py, OE-344)."""

import os
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import backup_room_log  # noqa: E402

# The 1 TB iPad in OE-344: 854 GB used.
_IPAD = {
    "TotalDataCapacity": 1_000_000_000_000,
    "TotalDataAvailable": 146_000_000_000,
    "TotalDiskCapacity": 1_024_000_000_000,
    "TotalSystemCapacity": 24_000_000_000,
    "NANDInfo": b"\x00\x01",
    "CalculateDiskUsage": "OkilyDokily",
    "Bool": True,
}


class DeviceStorageTest(unittest.TestCase):
    def test_every_number_and_the_used_space(self):
        line = backup_room_log.device_storage(_IPAD)
        self.assertIn("TotalDataCapacity=1000000000000", line)
        self.assertIn("TotalDataAvailable=146000000000", line)
        self.assertIn("TotalDiskCapacity=1024000000000", line)
        self.assertIn("TotalSystemCapacity=24000000000", line)
        self.assertIn("used 854.0 GB of 1000.0 GB for data", line)
        self.assertIn("disk 1024.0 GB", line)

    def test_only_numbers(self):
        line = backup_room_log.device_storage(_IPAD)
        for left_out in ("NANDInfo", "CalculateDiskUsage", "Bool"):
            self.assertNotIn(left_out, line)

    def test_no_answer(self):
        self.assertIn("none (NoneType)", backup_room_log.device_storage(None))
        self.assertIn("no numbers", backup_room_log.device_storage({}))

    def test_never_raises(self):
        line = backup_room_log.device_storage({"TotalDataCapacity": float("nan"), "TotalDataAvailable": "x"})
        self.assertTrue(line.startswith("the device's storage figures"))


class FileSystemTest(unittest.TestCase):
    MAC = (
        "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)\n"
        "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)\n"
        "/dev/disk4s1 on /Volumes/Backup Drive (exfat, local, nodev, nosuid, noowners)\n"
    )
    LINUX = (
        "/dev/nvme0n1p2 on / type ext4 (rw,relatime)\n"
        "/dev/sdb1 on /media/me/big drive type ntfs3 (rw,nosuid)\n"
    )

    def _fs(self, mount_out, folder):
        with (
            patch("backup_room_log.sys.platform", "darwin"),
            patch("backup_room_log.subprocess.run", return_value=MagicMock(stdout=mount_out)),
            patch("backup_room_log.os.path.realpath", side_effect=lambda p: p),
        ):
            return backup_room_log.file_system(folder)

    def test_macos_mount_lines(self):
        self.assertEqual(self._fs(self.MAC, "/Volumes/Backup Drive/iPad"), "exfat")
        self.assertEqual(self._fs(self.MAC, "/Users/me/backups"), "apfs")
        self.assertEqual(self._fs(self.MAC, "/Volumes/Backup Drive2/x"), "apfs")  # not a prefix match

    def test_linux_mount_lines(self):
        self.assertEqual(self._fs(self.LINUX, "/media/me/big drive/iPad"), "ntfs3")
        self.assertEqual(self._fs(self.LINUX, "/home/me"), "ext4")

    def test_mount_failing_is_unknown(self):
        with (
            patch("backup_room_log.sys.platform", "darwin"),
            patch("backup_room_log.subprocess.run", side_effect=OSError("no mount")),
        ):
            self.assertIsNone(backup_room_log.file_system("/x"))

    @unittest.skipUnless(sys.platform == "win32", "Windows volume information")
    def test_windows_volume(self):
        self.assertTrue(backup_room_log.file_system(tempfile.gettempdir()))

    def test_this_computer(self):
        # Whatever the drive is, asking never raises.
        backup_room_log.file_system(tempfile.gettempdir())


class DriveTest(unittest.TestCase):
    def test_sizes_file_system_and_links(self):
        usage = MagicMock(total=2_000_000_000_000, free=1_306_832_125_952)
        with (
            patch("backup_room_log.shutil.disk_usage", return_value=usage),
            patch("backup_room_log.file_system", return_value="NTFS"),
        ):
            line = backup_room_log.drive("D:\\backups", links=True)
        self.assertEqual(
            line,
            "the backup drive: total=2000000000000 free=1306832125952 (1306.8 GB free of 2000.0 GB) "
            "file system=NTFS hard links=yes",
        )

    def test_unplugged_drive(self):
        with (
            patch("backup_room_log.shutil.disk_usage", side_effect=FileNotFoundError()),
            patch("backup_room_log.file_system", return_value=None),
        ):
            line = backup_room_log.drive("E:\\gone")
        self.assertEqual(line, "the backup drive: size unknown (FileNotFoundError) file system=unknown")

    def test_never_raises(self):
        with patch("backup_room_log.shutil.disk_usage", return_value=MagicMock()):
            self.assertTrue(backup_room_log.drive("/x").startswith("the backup drive"))


if __name__ == "__main__":
    unittest.main()
