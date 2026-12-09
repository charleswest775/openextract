"""
An encrypted backup's decrypted copies don't fill the temp folder, and a full one is said as such (OE-270).

In-app report OE-270: on Linux, where /tmp was a 3.7 GB memory disk, saving 167
voice memos from an encrypted backup filled it; the last 20 were called "not in
the backup", and every WhatsApp photo opened later in the session too.
ios-backup-core now keeps its decrypted copies to a budget and makes room when
the temp folder is full (its tests/test_decrypted_copies.py). Here, the app's
part: a save marks its copies as only needed until written, a video the window
plays from the temp folder is held, the folders of engines that were killed are
removed, and a voice memo save with truly no room left says so and stops.
"""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import pytest

HERE = Path(__file__).resolve().parent
for _path in (HERE, HERE.parent, HERE.parent.parent):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from encrypted_backup import PASSWORD, make_encrypted_backup  # noqa: E402

import backup  # noqa: E402
from app_copies import remove_stale_temp_dirs  # noqa: E402
from photos import PhotoExtractor  # noqa: E402
from save_files import NO_ROOM_TO_DECRYPT  # noqa: E402
from voice_memos import VoiceMemoExtractor  # noqa: E402

UDID = "00008110-000A1B2C3D4E5F61"


def _memo(memo_id):
    return {"id": memo_id, "unique_id": f"U-{memo_id}", "title": f"Memo {memo_id}",
            "date": "2023-07-12T09:48:24+00:00", "duration_seconds": 61.0, "folder_id": None, "folder": None,
            "is_favorite": None, "is_deleted": False, "deleted_date": None, "in_phone_list": True,
            "recorded_on_watch": None, "is_enhanced": None, "is_layered": None, "is_spatial": None,
            "has_transcript": None, "file_name": f"2023 {memo_id}.m4a", "format": "m4a",
            "audio_available": True, "audio_missing_reason": None, "source": "CloudRecordings.db"}


class _FullAfter:
    """The library's reading of the recordings, where the temp folder has room for ``room`` of them."""

    def __init__(self, folder, memos, room):
        self.result = {"voice_memos": memos, "folders": []}
        self.folder, self.room, self.fetched = folder, room, 0

    def fetch(self, value):
        self.fetched += 1
        if self.fetched > self.room:
            return None, "no_space"
        path = os.path.join(self.folder, f"{value}.m4a")
        Path(path).write_bytes(b"audio")
        return path, None

    def transcript(self, value, path=None):
        return None


class TestVoiceMemosWithNoRoomToDecrypt(unittest.TestCase):

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        (self.tmp / "temp").mkdir()

    def test_a_save_stops_and_says_so_instead_of_calling_them_unreadable(self):
        ext = VoiceMemoExtractor()
        reading = _FullAfter(str(self.tmp / "temp"), [_memo(i) for i in range(1, 6)], room=2)
        with mock.patch.object(ext, "_reading", return_value=reading):
            result = ext.export_voice_memos(None, str(self.tmp / "out"), "recordings")
        self.assertEqual(result, {"error": f"{NO_ROOM_TO_DECRYPT} The 2 voice memos saved before that are complete."})
        self.assertEqual(reading.fetched, 3)  # not on through the other two
        saved = list((self.tmp / "out").rglob("*.m4a"))
        self.assertEqual(len(saved), 2)

    def test_playing_one_says_there_is_no_room(self):
        ext = VoiceMemoExtractor()
        reading = _FullAfter(str(self.tmp / "temp"), [_memo(1)], room=0)
        with mock.patch.object(ext, "_find", return_value=(reading, _memo(1), None)):
            self.assertEqual(ext.get_audio(None, 1), {"error": NO_ROOM_TO_DECRYPT})


class _Backup:
    def __init__(self):
        self.saving = 0

    def transient_copies(self):
        backup_self = self

        class _Saving:
            def __enter__(self):
                backup_self.saving += 1

            def __exit__(self, *exc):
                backup_self.saving -= 1

        return _Saving()


def test_a_save_marks_its_decrypted_copies_as_only_needed_until_written():
    import main

    server = main.SidecarServer.__new__(main.SidecarServer)
    server.backup_manager = mock.Mock()
    opened = _Backup()
    server.backup_manager.open_backup_if_any.return_value = opened
    seen = {}
    server.methods = {
        "export_voice_memos": lambda params: seen.setdefault("export", opened.saving),
        "list_voice_memos": lambda params: seen.setdefault("list", opened.saving),
    }
    assert server.handle_request({"id": 1, "method": "export_voice_memos", "params": {"udid": UDID}})["result"] == 1
    assert server.handle_request({"id": 2, "method": "list_voice_memos", "params": {"udid": UDID}})["result"] == 0
    assert opened.saving == 0
    # No backup open (or one from an older library): the save just runs.
    server.backup_manager.open_backup_if_any.return_value = None
    seen.clear()
    assert server.handle_request({"id": 3, "method": "export_voice_memos", "params": {"udid": UDID}})["result"] == 0


def test_the_decrypted_files_of_an_engine_that_was_killed_are_removed(tmp_path, monkeypatch):
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    ended = subprocess.Popen([sys.executable, "-c", "pass"])
    ended.wait()
    gone = tmp_path / f"iosbackup_{ended.pid}-k3x9q2"
    mine = tmp_path / f"iosbackup_{os.getpid()}-a1b2c3"
    for folder in (gone, mine):
        folder.mkdir()
        (folder / "0a1b2c3d4e.m4a").write_bytes(b"a decrypted recording")
    remove_stale_temp_dirs("iosbackup_")
    assert not gone.exists()
    assert mine.exists()


@pytest.fixture
def opened(tmp_path):
    made = make_encrypted_backup(tmp_path / "made", UDID)
    manager = backup.BackupManager()
    assert manager.open_backup(UDID, password=PASSWORD, backup_dir=str(made))["status"] == "open"
    opened = manager.get_open_backup(UDID)
    if not callable(getattr(opened, "hold", None)):
        pytest.skip("this ios-backup-core doesn't budget its decrypted copies yet")
    yield opened
    manager.close_backup(UDID)


def test_a_video_the_window_plays_from_the_temp_folder_is_held(opened):
    extractor = PhotoExtractor()
    first = extractor.list_photos(opened, limit=1)["photos"][0]["file_hash"]
    given = extractor.get_file_for_app(opened, first)
    assert given["path"].startswith(opened._temp_dir)
    assert given["path"] in opened._held


def test_a_photo_save_leaves_nothing_on_the_librarys_budget(opened, tmp_path):
    result = PhotoExtractor().export_photos(opened, str(tmp_path / "saved"))
    assert result["exported"] == 12
    # Each photo's copy went once saved, off the library's budget too (the test backup's
    # sms.db isn't a real database, so it's counted there as well).
    assert not [path for path in opened._copies if path.endswith(".HEIC")]
    assert opened._copies_bytes == sum(copy.size for copy in opened._copies.values())
