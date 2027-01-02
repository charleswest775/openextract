"""Saving a chat's files (chat_media.py): names, and what a save does when a file or the folder fails.

The listing itself, and a save from real backups, are in test_rpc_contract.py
(list_chat_media, save_chat_media); here the stores are stand-ins, so each
failure can be made to happen.
"""

import errno
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import chat_media  # noqa: E402
from chat_media import ChatMedia, file_name, folder_name, picture_kind, picture_name  # noqa: E402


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
        items = self.items.get(chat_id, []) if isinstance(self.items, dict) else self.items
        return {"items": [dict(i, attachment=dict(i["attachment"])) for i in items], "total": len(items)}


class FakeMessages:
    """The Messages adapter: its library, and where each file is read from."""

    local_tz = timezone.utc

    def __init__(self, items, files, chats=()):
        self._inner = FakeInner(items)
        self.files = files  # backup filename -> path on disk (None: can't be read)
        self.chats = list(chats)

    def list_conversations(self, backup, contacts):
        return {"conversations": self.chats}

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


# ── Only the photos and videos, of several chats ─────────────────────────────

def test_a_photo_or_video_is_what_the_media_view_calls_one():
    fixture = Path(__file__).resolve().parents[2] / "scripts" / "fixtures" / "chat-pictures.json"
    cases = json.loads(fixture.read_text(encoding="utf-8"))["cases"]
    assert len(cases) > 10
    for case in cases:
        assert picture_kind(case) == case["picture"], case["what"]


def test_a_picture_is_named_by_its_chat_when_it_was_sent_and_who_sent_it():
    def name(chat="Karin Lindqvist", group=False, tz=timezone.utc, **more):
        base = {"date": T, "is_from_me": False, "sender": "Karin Lindqvist",
                "attachment": {"filename": "~/Library/SMS/Attachments/ab/IMG_1.HEIC", "transfer_name": "IMG_1.HEIC"}}
        return picture_name({**base, **more}, chat, group, tz)

    assert name() == "Karin Lindqvist 2021-06-01 12.00.heic"
    assert name(is_from_me=True) == "Karin Lindqvist 2021-06-01 12.00 from me.heic"
    assert name("Tuesday Crushers", True, sender="Theo Navarro") == "Tuesday Crushers 2021-06-01 12.00 from Theo Navarro.heic"
    assert name("Tuesday Crushers", True, is_from_me=True) == "Tuesday Crushers 2021-06-01 12.00 from me.heic"
    # The time on this computer's clock: the evening before, in California
    assert name(tz=timezone(timedelta(hours=-13))) == "Karin Lindqvist 2021-05-31 23.00.heic"
    assert name(date=None) == "Karin Lindqvist Unknown date.heic"
    # Names no file on Windows can have, or that would hide what a file is
    assert name('Mom/Dad: <3 "?*|') == "Mom Dad 3 2021-06-01 12.00.heic"
    assert name("...") == "Chat 2021-06-01 12.00.heic" == name(None)
    assert name("CON") == "CON 2021-06-01 12.00.heic"  # a device's name only on its own
    assert name("\u202eKarin\u200b\n") == "Karin 2021-06-01 12.00.heic"
    # The longest names there can be still leave room for a number, in the 255 bytes a name can have
    long = name("\U0001f9d7" * 300, True, sender="\u00e9" * 300)
    assert long.endswith(".heic") and len(long.encode("utf-8")) < 240 and long.encode("utf-8").decode("utf-8") == long
    # The extension that opens it: the file's, the one it was sent with, or its type's
    for attachment, extension in (
        ({"filename": "Media/ab/abcd.jpg", "transfer_name": "Photo"}, ".jpg"),
        ({"filename": "~/a/IMG", "transfer_name": "IMG_9.MOV"}, ".mov"),
        ({"filename": "~/a/IMG.2021", "transfer_name": "IMG.2021", "mime_type": "image/jpeg"}, ".jpg"),
        ({"filename": "~/a/IMG", "transfer_name": None, "mime_type": "video/quicktime"}, ".mov"),
        ({"filename": "~/a/IMG", "transfer_name": None, "mime_type": "image/x-new"}, ""),
    ):
        assert name(attachment=attachment) == f"Karin Lindqvist 2021-06-01 12.00{extension}", attachment


@pytest.fixture
def two_chats(tmp_path):
    """Karin's chat and a group, newest first as the library lists them, with files of every kind."""
    src = tmp_path / "backup"
    src.mkdir()

    def sent(n, name, minute, sender="Karin Lindqvist", mime="image/jpeg", mine=False):
        return {"message_id": n, "date": f"2021-06-01T12:{minute:02d}:00Z", "is_from_me": mine, "sender": sender,
                "message_type": "attachment",
                "attachment": {"attachment_id": n, "transfer_name": name, "filename": f"~/{n}/{name}", "mime_type": mime}}

    items = {
        1: [sent(6, "gone.jpg", 9), sent(5, "report.pdf", 8, mime="application/pdf"), sent(4, "b.jpg", 5, mine=True),
            sent(3, "same.jpg", 0), sent(2, "same.jpg", 0), sent(1, "c.mov", 0, mime="video/quicktime")],
        2: [sent(8, "same.jpg", 0, "Theo Navarro"), sent(7, "same.jpg", 0, "Karin Lindqvist")],
        3: [sent(9, "voice.caf", 0, mime="audio/x-caf")],
    }
    files = {}
    for item in [i for chat in items.values() for i in chat if i["message_id"] != 6]:
        path = src / f"f{item['message_id']}"
        path.write_bytes(f"file {item['message_id']}".encode())
        files[item["attachment"]["filename"]] = str(path)
    chats = [{"chat_id": 1, "display_name": "Karin L", "is_group": False},
             {"chat_id": 2, "display_name": "Tuesday Crushers", "is_group": True},
             {"chat_id": 3, "display_name": "Riley", "is_group": False}]
    return ChatMedia(FakeMessages(items, files, chats), None), files


FOLDER = "Messages photos and videos"


def chats(*ids):
    """These Messages conversations, by the names the list has for them."""
    return {"messages": dict.fromkeys(ids)}


def test_every_chats_pictures_go_in_one_folder_and_nothing_else(tmp_path, two_chats):
    media, files = two_chats
    backup, looked, done = FakeBackup(), [], []
    out = tmp_path / "out"
    result = media.save_pictures(backup, {}, {"messages": {1: "Karin Lindqvist", 2: None, 3: None}}, str(out),
                                 on_looking=lambda *a: looked.append(a), on_progress=lambda *a: done.append(a))
    assert result == {"exported": 6, "already_there": 0, "not_in_backup": 1, "errors": 0, "videos": 1, "chats": 2,
                      "folder": str(out / FOLDER)}
    saved = {p.name: p.read_text() for p in (out / FOLDER).iterdir()}
    assert os.listdir(out) == [FOLDER] and saved == {
        "Karin Lindqvist 2021-06-01 12.00.mov": "file 1",
        # Two in the same minute, the first sent without a number
        "Karin Lindqvist 2021-06-01 12.00.jpg": "file 2",
        "Karin Lindqvist 2021-06-01 12.00 (2).jpg": "file 3",
        "Karin Lindqvist 2021-06-01 12.05 from me.jpg": "file 4",
        # The list's own name for a chat the window sent none for
        "Tuesday Crushers 2021-06-01 12.00 from Karin Lindqvist.jpg": "file 7",
        "Tuesday Crushers 2021-06-01 12.00 from Theo Navarro.jpg": "file 8",
    }
    when = datetime(2021, 6, 1, 12, 5, tzinfo=timezone.utc).timestamp()
    assert abs((out / FOLDER / "Karin Lindqvist 2021-06-01 12.05 from me.jpg").stat().st_mtime - when) < 2
    assert looked[0] == (0, 3, 0) and looked[-1] == (3, 3, 0)
    assert done[0] == (0, 6, 0) and done[-1] == (6, 6, 0)
    assert len(backup.dropped) == 6  # each decrypted copy let go once saved


def test_saving_pictures_again_adds_only_what_isnt_there_and_replaces_nothing(tmp_path, two_chats):
    media, files = two_chats
    out = tmp_path / "out"
    first = media.save_pictures(FakeBackup(), {}, chats(1), str(out))
    assert (first["exported"], first["already_there"], first["chats"]) == (4, 0, 1)
    # Someone's own file, under the name a picture would get
    own = out / FOLDER / "Karin L 2021-06-01 12.05 from me.jpg"
    own.write_text("the person's own")
    again = media.save_pictures(FakeBackup(), {}, chats(1, 2), str(out))
    assert (again["exported"], again["already_there"], again["errors"]) == (6, 3, 0)
    assert own.read_text() == "the person's own"
    assert (out / FOLDER / "Karin L 2021-06-01 12.05 from me (2).jpg").read_text() == "file 4"
    assert len(os.listdir(out / FOLDER)) == 7


def test_counting_pictures_says_what_a_save_would_write(tmp_path, two_chats):
    media, files = two_chats
    assert media.count_pictures(FakeBackup(), {}, chats(1, 2, 3)) == {"pictures": 6, "not_in_backup": 1, "videos": 1, "chats": 2}
    assert media.count_pictures(FakeBackup(), {}, chats(2))["videos"] == 0
    files.clear()
    assert media.count_pictures(FakeBackup(), {}, chats(1, 2, 3)) == {
        "pictures": 0, "not_in_backup": 7, "videos": 1, "chats": 0}, "a video was sent, though it isn't here"
    assert not list(tmp_path.glob("out*"))


def test_chats_with_no_pictures_make_no_folder(tmp_path, two_chats):
    media, files = two_chats
    out = tmp_path / "out"
    nothing = {"exported": 0, "already_there": 0, "not_in_backup": 0, "errors": 0, "videos": 0, "chats": 0, "folder": None}
    assert media.save_pictures(FakeBackup(), {}, chats(3, 99), str(out)) == nothing
    files.clear()
    assert media.save_pictures(FakeBackup(), {}, chats(1, 2), str(out)) == {**nothing, "not_in_backup": 7, "videos": 1}
    assert not out.exists()


def test_a_picture_that_cant_be_read_is_counted_and_a_full_drive_stops(tmp_path, two_chats, monkeypatch):
    media, files = two_chats
    files["~/2/same.jpg"] = None
    result = media.save_pictures(FakeBackup(), {}, chats(1, 2), str(tmp_path / "out"))
    assert (result["exported"], result["errors"], result["not_in_backup"]) == (5, 1, 1)

    def full(src, path):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(chat_media, "copy_new", full)
    stopped = media.save_pictures(FakeBackup(), {}, chats(1, 2), str(tmp_path / "full"))
    assert set(stopped) == {"error", "folder"} and "enough space" in stopped["error"]


class FakeWhatsApp:
    """The WhatsApp adapter, whose files are read by its exporter."""

    local_tz = timezone.utc

    def __init__(self, items, files, chats):
        self._inner = FakeInner(items)
        self._export = FakeMessages(items, files)
        self._export._doubt_unavailable = lambda backup, messages: None
        self.chats = chats

    def list_conversations(self, backup, contacts):
        return {"conversations": self.chats}


def test_one_persons_pictures_from_both_apps_go_in_one_folder_with_their_name(tmp_path, two_chats):
    media, files = two_chats
    # Chat 1 in WhatsApp is Karin too, under another name; its message 4 isn't Messages' message 4
    (tmp_path / "wa").write_bytes(b"from WhatsApp")
    files["Media/wa.jpg"] = str(tmp_path / "wa")
    sent = {"message_id": 4, "date": "2021-06-01T12:00:00Z", "is_from_me": False, "sender": "K", "message_type": "image",
            "attachment": {"attachment_id": 1, "transfer_name": "Photo", "filename": "Media/wa.jpg", "mime_type": "image/jpeg", "available": True}}
    gone = {**sent, "message_id": 5, "attachment": {**sent["attachment"], "attachment_id": 2, "available": False}}
    media._whatsapp = FakeWhatsApp({1: [gone, sent]}, files, [{"chat_id": 1, "display_name": "K 🐕", "is_group": False}])
    # Her message 2 is in a second conversation with her as well: saved once
    media._messages._inner.items[4] = [i for i in media._messages._inner.items[1] if i["message_id"] == 2]
    media._messages.chats.append({"chat_id": 4, "display_name": "karin@example.org", "is_group": False})
    karin = {"messages": {1: "Karin", 4: "Karin"}, "whatsapp": {1: "Karin"}}
    looked = []
    result = media.save_pictures(FakeBackup(), {}, karin, str(tmp_path / "out"), whose="Karin: Mom",
                                 on_looking=lambda *a: looked.append(a))
    folder = tmp_path / "out" / "Karin Mom photos and videos"
    assert result == {"exported": 5, "already_there": 0, "not_in_backup": 2, "errors": 0, "videos": 1, "chats": 2, "folder": str(folder)}
    assert {p.name: p.read_text() for p in folder.iterdir()} == {
        "Karin 2021-06-01 12.00.mov": "file 1", "Karin 2021-06-01 12.00.jpg": "file 2", "Karin 2021-06-01 12.00 (2).jpg": "file 3",
        "Karin 2021-06-01 12.05 from me.jpg": "file 4", "Karin 2021-06-01 12.00 (3).jpg": "from WhatsApp"}
    assert looked[-1] == (3, 3, 0)
    # A search left some of the messages: only their files, each app by its own ids
    some = media.save_pictures(FakeBackup(), {}, karin, str(tmp_path / "some"), whose="Karin",
                               message_ids={"messages": {4}, "whatsapp": {5}})
    assert (some["exported"], some["not_in_backup"], some["chats"]) == (1, 1, 1)
    assert os.listdir(some["folder"]) == ["Karin 2021-06-01 12.05 from me.jpg"]
    # None of an app's messages is not the same as all of them
    none = media.save_pictures(FakeBackup(), {}, karin, str(tmp_path / "none"), message_ids={"messages": set(), "whatsapp": {4}})
    assert (none["exported"], Path(none["folder"]).name) == (1, "Messages and WhatsApp photos and videos")
