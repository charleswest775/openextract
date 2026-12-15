"""Saving a chat's files (chat_media.py): names, and what a save does when a file or the folder fails.

The listing itself, and a save from real backups, are in test_rpc_contract.py
(list_chat_media, save_chat_media); here the stores are stand-ins, so each
failure can be made to happen.
"""

import errno
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import chat_media  # noqa: E402
from chat_media import ChatMedia, file_name, folder_name  # noqa: E402


def test_folder_name_is_the_chat_name_made_safe():
    assert folder_name("Karin") == "Karin media"
    assert folder_name("Mom/Dad: <3") == "Mom_Dad_ _3 media"
    assert folder_name("  ...  ") == "Chat media"
    assert folder_name(None) == "Chat media"
    assert folder_name("‮Karin​") == "Karin media"  # invisible characters can't hide a name
    long = folder_name("é" * 300)
    assert long.endswith(" media") and len(long.encode("utf-8")) <= 200


def test_file_name_is_the_name_it_was_sent_with():
    assert file_name({"transfer_name": "IMG_0001.HEIC"}) == "IMG_0001.HEIC"
    assert file_name({"transfer_name": None, "filename": "~/Library/SMS/Attachments/ab/12/IMG_7.JPG"}) == "IMG_7.JPG"
    assert file_name({"transfer_name": "..\\..\\evil.pdf"}) == "evil.pdf"
    assert file_name({"transfer_name": "a/b/report?.pdf"}) == "report_.pdf"
    assert file_name({}) == "attachment"
    assert file_name({"transfer_name": "x" * 400 + ".jpeg"}).endswith(".jpeg")


# ── A save, with stand-in stores ─────────────────────────────────────────────

class FakeInner:
    def __init__(self, items):
        self.items = items

    def _get_sms_db(self, backup):
        return "sms.db"

    def list_chat_media(self, backup, chat_id, contacts, date_from=None, date_to=None):
        return {"items": [dict(i, attachment=dict(i["attachment"])) for i in self.items], "total": len(self.items)}


class FakeMessages:
    """The Messages adapter: its library, and where each file is read from."""

    def __init__(self, items, files):
        self._inner = FakeInner(items)
        self.files = files  # backup filename -> path on disk (None: can't be read)

    def _describe_attachments(self, backup, messages):
        for m in messages:
            for a in m["attachments"]:
                a.setdefault("available", a["filename"] in self.files)

    def _file_to_save(self, backup, filename, keep):
        return self.files.get(filename)


class FakeBackup:
    """An encrypted backup: each file read is a temp copy, dropped once saved."""

    def __init__(self):
        self.dropped = []

    def temp_copies(self):
        return set()

    def drop_temp_copy(self, path):
        self.dropped.append(path)


T = "2021-06-01T12:00:00Z"


def item(n, name, filename=None):
    return {"message_id": n, "date": T, "attachment": {"attachment_id": n, "transfer_name": name,
                                                       "filename": filename or f"~/f{n}"}}


@pytest.fixture
def store(tmp_path):
    src = tmp_path / "backup"
    src.mkdir()
    files = {}
    for n in (1, 2, 3):
        p = src / f"f{n}"
        p.write_bytes(f"file {n}".encode())
        files[f"~/f{n}"] = str(p)
    items = [item(1, "a.jpg"), item(2, "b.pdf"), item(3, "c.mov")]
    return items, files


def save(media, out, backup=None, **kw):
    return media.save_media(backup or FakeBackup(), {}, "messages", 1, str(out), chat_name="Karin", **kw)


def test_a_save_copies_each_file_once_and_dates_it(tmp_path, store):
    items, files = store
    backup = FakeBackup()
    media = ChatMedia(FakeMessages(items, files), None)
    result = save(media, tmp_path / "out", backup)
    folder = tmp_path / "out" / "Karin media"
    assert result == {"exported": 3, "already_there": 0, "not_in_backup": 0, "errors": 0, "folder": str(folder)}
    assert sorted(os.listdir(folder)) == ["a.jpg", "b.pdf", "c.mov"]
    when = datetime(2021, 6, 1, 12, tzinfo=timezone.utc).timestamp()
    assert all(abs((folder / n).stat().st_mtime - when) < 2 for n in os.listdir(folder))
    assert sorted(backup.dropped) == sorted(files.values())  # each temp copy let go once saved
    # Two files sent with the same name are both kept
    twins = [item(1, "same.jpg"), item(2, "same.jpg")]
    result = save(ChatMedia(FakeMessages(twins, files), None), tmp_path / "twins")
    assert result["exported"] == 2
    assert sorted(os.listdir(tmp_path / "twins" / "Karin media")) == ["same (2).jpg", "same.jpg"]


def test_a_file_that_cant_be_read_is_counted_and_the_save_goes_on(tmp_path, store):
    items, files = store
    files["~/f2"] = None
    result = save(ChatMedia(FakeMessages(items, files), None), tmp_path / "out")
    assert (result["exported"], result["errors"]) == (2, 1)
    assert sorted(os.listdir(tmp_path / "out" / "Karin media")) == ["a.jpg", "c.mov"]


def test_files_not_in_the_backup_are_counted_not_tried(tmp_path, store):
    items, files = store
    del files["~/f3"]
    result = save(ChatMedia(FakeMessages(items, files), None), tmp_path / "out", attachment_ids=[2, 3, True])
    assert (result["exported"], result["not_in_backup"], result["errors"]) == (1, 1, 0)
    assert os.listdir(tmp_path / "out" / "Karin media") == ["b.pdf"]


def test_a_full_drive_stops_the_save_and_says_how_far_it_got(tmp_path, store, monkeypatch):
    items, files = store
    real = chat_media.copy_new
    calls = []

    def copy(src, path):
        calls.append(path)
        if len(calls) == 2:
            raise OSError(errno.ENOSPC, "No space left on device")
        real(src, path)

    monkeypatch.setattr(chat_media, "copy_new", copy)
    result = save(ChatMedia(FakeMessages(items, files), None), tmp_path / "out")
    assert set(result) == {"error", "folder"} and "The file saved before that is complete" in result["error"], result
    assert len(calls) == 2 and os.listdir(tmp_path / "out" / "Karin media") == ["a.jpg"]


def test_a_folder_it_cant_make_is_an_error(tmp_path, store):
    items, files = store
    blocker = tmp_path / "out"
    blocker.write_text("a file, not a folder")
    result = save(ChatMedia(FakeMessages(items, files), None), blocker)
    assert set(result) == {"error"}


def test_an_unknown_source_is_refused():
    with pytest.raises(ValueError):
        ChatMedia(None, None).list_media(FakeBackup(), {}, "sms", 1)
