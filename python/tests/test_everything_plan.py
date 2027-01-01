"""
What Save everything will write, and the room it takes (python/everything_plan.py).

test_rpc_contract.py's plan_everything case compares the counts with what every save writes, on
whole generated backups. Here: a kind that can't be read, or whose photos are all in iCloud, and an
accessor whose list of files gives no sizes.
"""

from __future__ import annotations

import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from everything_plan import KINDS, EverythingPlan  # noqa: E402

INFO = {"device_name": "Riley's iPhone", "product_version": "18.5", "last_backup": "2026-01-02T03:04:05+00:00", "encrypted": True}


class Backup:
    info = INFO

    def __init__(self, files=()):
        self.files = files

    def list_files(self, domain=None, path_like=None, domain_like=None, details=False):
        start = (path_like or "").rstrip("%").split("%")[0]
        return [{"hash": f"h{i}", "domain": d, "path": p, "size": size} for i, (d, p, size) in enumerate(self.files)
                if (domain is None or d == domain) and (domain_like is None or domain_like.strip("%") in d)
                and p.startswith(start)]


def reads(**methods):
    """An extractor whose methods return these, whatever they're asked."""
    def answer(value):
        def method(*_args, **_kwargs):
            if isinstance(value, Exception):
                raise value
            return value
        return method
    return SimpleNamespace(**{name: answer(value) for name, value in methods.items()})


def app(**replaced):
    """The engine with nothing in the backup, but for what's replaced."""
    none = {"empty_reason": "not_in_backup"}
    return SimpleNamespace(**{
        "message_extractor": reads(list_conversations={"conversations": [], **none}),
        "whatsapp_extractor": reads(list_conversations={"conversations": [], **none}),
        "photo_extractor": reads(list_photos={"photos": [], "total": 0}, hidden_in_backup=0),
        "contact_resolver": reads(list_contacts={"contacts": []}),
        "call_extractor": reads(list_calls={"calls": [], "error": "Call history is only in encrypted backups.", "empty_reason": "requires_encryption"},
                                history_left_out=False),
        "voicemail_extractor": reads(list_voicemails={"voicemails": [], **none}),
        "voice_memo_extractor": reads(list_voice_memos={"voice_memos": [], **none}),
        "calendar_extractor": reads(list_events={"events": [], **none}, list_calendars={"calendars": []}),
        "note_extractor": reads(list_notes={"notes": []}),
        "files_extractor": reads(list_files={"files": []}),
        "browser_history_extractor": reads(list_browser_history={"visits": [], "total": 0}),
        "podcast_extractor": reads(list_podcasts={"podcasts": [], **none}),
        **replaced,
    })


def plan(backup=None, **replaced) -> dict:
    return EverythingPlan(app(**replaced)).plan(backup or Backup(), {})


def kind(name, backup=None, **replaced) -> dict:
    kinds = plan(backup, **replaced)["kinds"]
    assert [k["kind"] for k in kinds] == [name]
    return kinds[0]


def test_a_backup_with_nothing_in_it():
    assert plan() == {"iphone": "Riley's iPhone", "ios": "18.5", "backed_up": INFO["last_backup"], "encrypted": True, "kinds": [], "left_out": []}


def unencrypted(ios="18.5"):
    backup = Backup()
    backup.info = {**INFO, "encrypted": False, "product_version": ios}
    return backup


def test_what_an_unencrypted_backup_lacks_for_being_one():
    left_out = reads(list_calls={"calls": []}, history_left_out=True)
    assert plan(unencrypted(), call_extractor=left_out)["left_out"] == ["calls", "browser_history"]
    assert plan(Backup(), call_extractor=left_out)["left_out"] == [], "an encrypted one has what there is"
    # Its calls are there all the same when it has the call history (older iPhones)
    assert plan(unencrypted())["left_out"] == ["browser_history"]
    # Safari's history was in every backup before iOS 13: one without any had none
    assert plan(unencrypted("12.4.1"))["left_out"] == []
    assert plan(unencrypted(None))["left_out"] == ["browser_history"]


def test_firefoxs_history_doesnt_hide_that_safaris_is_missing():
    class History:
        def list_browser_history(self, _backup, browser, _offset, _limit):
            return {"visits": [], "total": 0 if browser == "safari" else 12}
    result = plan(unencrypted(), browser_history_extractor=History())
    assert result["left_out"] == ["browser_history"]
    assert [(k["kind"], k["count"]) for k in result["kinds"]] == [("browser_history", 12)]


def test_a_kind_that_cant_be_read_says_why_and_leaves_the_others():
    result = plan(
        podcast_extractor=reads(list_podcasts={"podcasts": [], "error": "The Podcasts library couldn't be read."}),
        whatsapp_extractor=reads(list_conversations={"conversations": [], "error": "Not read yet.", "empty_reason": "unsupported_format"}),
        note_extractor=reads(list_notes=RuntimeError("damaged")),
        contact_resolver=reads(list_contacts={"contacts": [{}, {}]}),
    )
    assert {k["kind"]: k.get("problem") for k in result["kinds"]} == {
        "whatsapp": "Not read yet.", "contacts": None, "notes": "damaged", "podcasts": "The Podcasts library couldn't be read."}


def test_whatsapp_whose_chats_arent_in_the_backup():
    left_out = {"conversations": [], "empty_reason": "chats_left_out"}
    assert "aren't in the backup" in kind("whatsapp", whatsapp_extractor=reads(list_conversations=left_out))["problem"]


def test_photos_that_are_all_in_icloud_are_said_with_none_to_save():
    listed = {"photos": [], "total": 5700, "in_backup": 0, "not_in_backup": 5700, "missing_from_folder": 0}
    assert kind("photos", photo_extractor=reads(list_photos=listed, hidden_in_backup=0)) == {
        "kind": "photos", "count": 0, "also": 0, "bytes": 0, "live": 0, "not_in_backup": 5700, "missing_from_folder": 0}


def test_every_photo_is_counted_with_the_size_of_what_is_saved_and_the_library_read_once():
    """A Live Photo's moving part, a sidecar and a photo in Recently Deleted aren't saved, so aren't room it needs.
    The original of an edited photo is, beside the edit, and is no photo more.
    Each page of the list costs about as much as all of it, so they're asked for together."""
    files = [("CameraRollDomain", f"Media/DCIM/100APPLE/IMG_{i:04}.HEIC", 1000) for i in range(2500)]
    edit = "Media/PhotoData/Mutations/DCIM/100APPLE/IMG_0000/Adjustments/FullSizeRender.jpg"
    backup = Backup(files + [("CameraRollDomain", "Media/DCIM/100APPLE/IMG_0001.MOV", 9999), ("CameraRollDomain", edit, 300)])

    class Photos:
        asked = 0

        def list_photos(self, _backup, offset, limit, album_id):
            assert album_id == "__library__"
            self.asked += 1
            rows = [{"file_hash": f"h{i}" if i % 2 else f"dcim:{files[i][1]}", "kind": "live_photo" if i < 3 else "photo"} for i in range(2500)]
            rows[0] = {**rows[0], "file_hash": f"dcim:{edit}", "original": {"file_hash": rows[0]["file_hash"], "filename": "IMG_0000.HEIC"}}
            return {"photos": rows[offset:offset + limit], "total": 2500, "not_in_backup": 0, "missing_from_folder": 0}

        def hidden_in_backup(self, _backup):
            return 7
    photos = Photos()
    entry = kind("photos", backup, photo_extractor=photos)
    assert (entry["count"], entry["also"], entry["bytes"], entry["live"]) == (2500, 7, 2_500_300, 3)
    assert photos.asked == 1


def test_one_kind_can_be_counted_alone_and_only_that_one_is_read():
    """The window asks for them one by one, so that closing it ends the count."""
    unread = reads(list_photos=AssertionError("photos weren't asked for"), hidden_in_backup=0)
    replaced = {"contact_resolver": reads(list_contacts={"contacts": [{}, {}]}), "photo_extractor": unread,
                "call_extractor": reads(list_calls={"calls": []}, history_left_out=True)}
    alone = {k: EverythingPlan(app(**replaced)).plan(unencrypted(), {}, k) for k in KINDS if k != "photos"}
    assert [(k["kind"], k["count"]) for k in alone["contacts"]["kinds"]] == [("contacts", 2)]
    assert alone["contacts"]["iphone"] == "Riley's iPhone"
    # What's left out is said once, by the kind itself: together they say what the whole count does
    assert {k: part["left_out"] for k, part in alone.items() if part["left_out"]} == {"calls": ["calls"], "browser_history": ["browser_history"]}


def test_how_many_of_a_count_the_main_page_leaves_out():
    """Said beside the bigger number, so nobody wonders which one is right."""
    def also(name, **replaced):
        entry = kind(name, **replaced)
        return entry["count"], entry["also"]
    voicemails = [{"id": 1, "is_deleted": False}, {"id": 2, "is_deleted": True}, {"id": 3, "is_deleted": True}]
    assert also("voicemail", voicemail_extractor=reads(list_voicemails={"voicemails": voicemails})) == (3, 2)
    # Of the recordings saved, which are those there's audio of
    memos = [{"audio_available": True}, {"audio_available": True, "is_deleted": True}, {"audio_available": False, "is_deleted": True}]
    assert also("voice_memos", voice_memo_extractor=reads(list_voice_memos={"voice_memos": memos})) == (2, 1)
    calendars = [{"id": 1, "kind": "normal"}, {"id": 2, "kind": "holidays"}, {"id": 3, "kind": "suggestions"}]
    events = [{"calendar_id": i} for i in (1, 1, 2, 3, 99)]  # 99: a calendar that isn't listed counts as the person's own
    assert also("calendar", calendar_extractor=reads(list_events={"events": events}, list_calendars={"calendars": calendars})) == (5, 2)
    files = [{"size": 1, "is_deleted": False}, {"size": 1, "is_deleted": True}]
    assert also("files", files_extractor=reads(list_files={"files": files})) == (2, 1)
    notes = [{"note_id": 1, "is_deleted": False}, {"note_id": 2, "is_deleted": True}, {"note_id": 3}]
    assert also("notes", note_extractor=reads(list_notes={"notes": notes})) == (3, 1)


def test_recordings_with_no_audio_in_the_backup_are_counted_apart():
    memos = {"voice_memos": [{"audio_available": True}, {"audio_available": False}, {"audio_available": False}]}
    entry = kind("voice_memos", voice_memo_extractor=reads(list_voice_memos=memos))
    assert (entry["count"], entry["not_in_backup"]) == (1, 2)


def test_the_room_chats_take_is_their_files_and_a_jpeg_of_each_photo_browsers_cant_show():
    backup = Backup([("MediaDomain", "Library/SMS/Attachments/a/IMG_1.HEIC", 2_000_000), ("MediaDomain", "Library/SMS/Attachments/b/clip.mov", 5_000_000),
                     ("MediaDomain", "Media/Recordings/x.m4a", 9_000_000)])
    listed = {"conversations": [{"message_count": 10}, {"message_count": 20}]}
    entry = kind("messages", backup, message_extractor=reads(list_conversations=listed))
    assert (entry["count"], entry["chats"]) == (30, 2)
    assert 7_500_000 < entry["bytes"] < 8_000_000


def test_a_list_of_files_without_sizes_leaves_the_room_unknown():
    class NoDetails(Backup):
        def list_files(self, domain=None, path_like=None):
            return []
    entry = kind("messages", NoDetails(), message_extractor=reads(list_conversations={"conversations": [{"message_count": 3}]}))
    assert entry == {"kind": "messages", "count": 3, "chats": 1, "bytes": None}


def test_every_kind_has_a_way_to_be_counted():
    assert all(callable(getattr(EverythingPlan, f"_{name}")) for name in KINDS)
