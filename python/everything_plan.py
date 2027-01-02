"""
Before Save everything: how many of each kind of data it will write, and the room that takes.

The window (src/components/explore/SaveEverything.tsx) lists every kind this backup
has with its count, and says before it starts when a drive hasn't the room. So both
come from what the saves themselves read, never from the overview: that one counts
what a screen shows, which can be fewer (deleted voicemails, hidden photos, recordings
and notes in Recently Deleted), and someone who then found another number would wonder which was
right. Where the two differ, ``also`` says by how many. The saves are the ones each screen uses; src/lib/saveEverything.ts calls them.

The room is about what the copied files take, from the sizes the backup's own list of
files gives, so nothing is opened, decrypted or looked up on the drive, which takes
minutes for a big backup on a slow one. A kind whose size can't be told has none.
"""

from __future__ import annotations

import os
import sys
from typing import Optional

from ios_backup_core.db import is_io_error

from backup import DRIVE_READ_ERROR

# The kinds, as src/lib/saveEverything.ts names them.
KINDS = ("messages", "whatsapp", "photos", "contacts", "calls", "voicemail", "voice_memos", "calendar", "notes",
         "files", "browser_history", "podcasts")

# What a message takes in a chat's web page, its photos aside.
_PAGE_BYTES = 700
# A photo browsers can't show gets a JPEG for the page, beside the original (messages.HTML_PREVIEW_MAX_PX).
_NEEDS_PREVIEW = (".heic", ".heif", ".tif", ".tiff")
_PREVIEW_BYTES = 700_000
# A voicemail is saved as the iPhone's 13 kbit/s recording and as a 32 kbit/s MP3 (voicemail_audio.py).
_WITH_MP3 = 3.5


class EverythingPlan:
    """``app`` holds the extractors the saves use (main.py's SidecarServer)."""

    def __init__(self, app):
        self._app = app

    def plan(self, backup, contacts: dict, only: Optional[str] = None) -> dict:
        """Whose backup it is (``iphone``, ``ios``, ``backed_up``, ``encrypted``), and ``kinds``, the kinds
        of data it has something of, in KINDS' order: ``[{"kind", "count", "bytes", ...}]``.

        ``count`` is what the save writes and ``bytes`` about how much room that takes, or
        None. A kind that's in the backup but couldn't be read has ``problem``, why, in
        words for people, and no count; one that only some of could be has ``incomplete``
        beside its count. ``left_out``: the kinds the iPhone kept out, wholly or
        in part, because the backup isn't encrypted. ``also`` is how many of ``count`` the main page's
        number leaves out, so the window can say so beside the bigger one: hidden photos, deleted
        voicemails, recordings, notes and files in Recently Deleted, and events in calendars that aren't the
        person's own (holidays, subscriptions, birthdays, Found in Mail). The rest of an entry:
          messages, whatsapp: ``chats``;
          photos: ``not_in_backup`` (only in iCloud), ``missing_from_folder`` (OE-102), and
          how many are ``live`` (saved as their still picture);
          voice_memos: ``count`` is the recordings whose audio is in the backup,
          ``not_in_backup`` the others, which the save's spreadsheet lists;
          podcasts: ``followed``, how many a subscription list would hold;
          whatsapp: ``left_out`` when its chats aren't in the backup, which isn't damage.

        ``only`` counts one of KINDS, and says of that one alone whether it was left out: the window asks
        for them one by one, so closing it leaves the engine no more than one to finish.
        """
        sizes = _Sizes(backup)
        asked = KINDS if only is None else [k for k in KINDS if k == only]
        kinds = []
        for kind in asked:
            try:
                entry = getattr(self, f"_{kind}")(backup, contacts, sizes)
            except Exception as e:  # noqa: BLE001  one kind's trouble isn't the others'
                print(f"[everything] couldn't count {kind}: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
                entry = {"problem": DRIVE_READ_ERROR if is_io_error(e) else str(e) or type(e).__name__}
            if entry:
                kinds.append({"kind": kind, **entry})
        info = getattr(backup, "info", None) or {}
        encrypted = bool(info.get("encrypted", getattr(backup, "encrypted", False)))
        return {"iphone": info.get("device_name"), "ios": info.get("product_version"), "backed_up": info.get("last_backup"),
                "encrypted": encrypted, "kinds": kinds,
                "left_out": [] if encrypted else self._left_out(backup, contacts, info.get("product_version"), asked)}

    def _left_out(self, backup, contacts, ios, asked) -> list:
        """What an unencrypted backup lacks for being one, of the kinds ``asked`` about: the call history,
        and Safari's history since iOS 13 (an older iPhone's backup without any had none). One that
        can't be read isn't said to be missing."""
        checks = {
            "calls": lambda: self._app.call_extractor.history_left_out(
                backup, self._app.call_extractor.list_calls(backup, contacts, limit=999999)),
            "browser_history": lambda: _version(ios) >= 13
            and not self._app.browser_history_extractor.list_browser_history(backup, "safari", 0, 1).get("total"),
        }
        out = []
        for kind, check in checks.items():
            try:
                if kind in asked and check():
                    out.append(kind)
            except Exception as e:  # noqa: BLE001  the rest of the plan stands without it
                print(f"[everything] couldn't check {kind}: {type(e).__name__}", file=sys.stderr, flush=True)
        return out

    def _chats(self, listed: dict, bytes_of_files: Optional[int]) -> Optional[dict]:
        chats = listed.get("conversations") or []
        if not chats:
            return None
        messages = sum(c.get("message_count") or 0 for c in chats)
        room = None if bytes_of_files is None else bytes_of_files + _PAGE_BYTES * messages
        return {"count": messages, "chats": len(chats), "bytes": room}

    def _messages(self, backup, contacts, sizes) -> Optional[dict]:
        listed = self._app.message_extractor.list_conversations(backup, contacts)
        return _problem(listed) or self._chats(listed, sizes.chat_files(domain="MediaDomain", path_like="Library/SMS/Attachments/%"))

    def _whatsapp(self, backup, contacts, sizes) -> Optional[dict]:
        listed = self._app.whatsapp_extractor.list_conversations(backup, contacts)
        if listed.get("empty_reason") == "chats_left_out":
            return {"problem": "WhatsApp is on this iPhone, but its chats aren't in the backup.", "left_out": True}
        return _problem(listed) or self._chats(listed, sizes.chat_files(domain_like="%net.whatsapp.%", path_like="Message/Media/%"))

    def _photos(self, backup, _contacts, sizes) -> Optional[dict]:
        # What export_photos goes through: every photo, hidden ones too
        from photos import EVERY_PHOTO, LIBRARY

        listed = self._app.photo_extractor.list_photos(backup, 0, EVERY_PHOTO, album_id=LIBRARY)
        photos = listed["photos"]
        left_out = {key: listed.get(key) or 0 for key in ("not_in_backup", "missing_from_folder")}
        if not photos and not any(left_out.values()):
            return None
        # An edited one's original is saved beside it
        files = [*photos, *(p["original"] for p in photos if p.get("original"))]
        return {"count": len(photos), "also": self._app.photo_extractor.hidden_in_backup(backup),
                "bytes": sizes.photos([f.get("file_hash") for f in files]),
                "live": sum(1 for p in photos if p.get("kind") == "live_photo"), **left_out, **_incomplete(listed)}

    def _contacts(self, backup, _contacts, _sizes) -> Optional[dict]:
        return _counted(self._app.contact_resolver.list_contacts(backup), "contacts")

    def _calls(self, backup, contacts, _sizes) -> Optional[dict]:
        return _counted(self._app.call_extractor.list_calls(backup, contacts, limit=999999), "calls")

    def _voicemail(self, backup, contacts, sizes) -> Optional[dict]:
        listed = self._app.voicemail_extractor.list_voicemails(backup, contacts, include_deleted=True)
        found = _counted(listed, "voicemails")
        if found and "count" in found:
            found["also"] = sum(1 for v in listed["voicemails"] if v.get("is_deleted"))
            recordings = sizes.total(domain="HomeDomain", path_like="Library/Voicemail/%.amr")
            found["bytes"] = None if recordings is None else int(recordings * _WITH_MP3)
        return found

    def _voice_memos(self, backup, _contacts, sizes) -> Optional[dict]:
        listed = self._app.voice_memo_extractor.list_voice_memos(backup)
        if _problem(listed):
            return _problem(listed)
        memos = listed.get("voice_memos") or []
        if not memos:
            return None
        with_audio = sum(1 for m in memos if m.get("audio_available"))
        deleted = sum(1 for m in memos if m.get("audio_available") and m.get("is_deleted"))
        room = [sizes.total(domain_like="%VoiceMemos%", path_like="Recordings/%"),
                sizes.total(domain="MediaDomain", path_like="Media/Recordings/%")]
        return {"count": with_audio, "also": deleted, "not_in_backup": len(memos) - with_audio,
                "bytes": None if None in room else sum(room)}

    def _calendar(self, backup, contacts, _sizes) -> Optional[dict]:
        listed = self._app.calendar_extractor.list_events(backup, contacts=contacts)
        found = _counted(listed, "events")
        if found and "count" in found:
            calendars = self._app.calendar_extractor.list_calendars(backup).get("calendars") or []
            others = {c.get("id") for c in calendars if c.get("kind") != "normal"}
            found["also"] = sum(1 for e in listed["events"] if e.get("calendar_id") in others)
        return found

    def _notes(self, backup, _contacts, _sizes) -> Optional[dict]:
        listed = self._app.note_extractor.list_notes(backup)
        listed = listed if isinstance(listed, dict) else {"notes": listed}
        found = _counted(listed, "notes")
        if found and "count" in found:
            found["also"] = sum(1 for n in listed["notes"] if n.get("is_deleted"))
        return found

    def _files(self, backup, _contacts, _sizes) -> Optional[dict]:
        files = self._app.files_extractor.list_files(backup).get("files") or []
        return {"count": len(files), "also": sum(1 for f in files if f.get("is_deleted")),
                "bytes": sum(f.get("size") or 0 for f in files)} if files else None

    def _browser_history(self, backup, _contacts, _sizes) -> Optional[dict]:
        listed = self._app.browser_history_extractor.list_browser_history(backup, "all", 0, 1)
        return {"count": listed["total"], "bytes": None, **_incomplete(listed)} if listed.get("total") else _problem(listed)

    def _podcasts(self, backup, _contacts, _sizes) -> Optional[dict]:
        listed = self._app.podcast_extractor.list_podcasts(backup)
        found = _counted(listed, "podcasts")
        if found and "count" in found:
            found["followed"] = sum(1 for p in listed["podcasts"] if p.get("followed") and p.get("feed_url"))
        return found


def _version(ios) -> int:
    """18 for "18.5"; one that isn't known counts as a new one."""
    first = str(ios or "").split(".")[0]
    return int(first) if first.isdigit() else 99


def _problem(listed: dict) -> Optional[dict]:
    """Why a kind that's in the backup couldn't be read. Having none of it isn't a problem, nor is
    call history an unencrypted backup never holds."""
    if not listed.get("error") or listed.get("empty_reason") in ("not_in_backup", "no_records", "requires_encryption"):
        return None
    return {"problem": str(listed["error"])}


def _incomplete(listed: dict) -> dict:
    return {"incomplete": str(listed["incomplete"])} if listed.get("incomplete") else {}


def _counted(listed: dict, key: str) -> Optional[dict]:
    records = listed.get(key) or []
    return {"count": len(records), "bytes": None, **_incomplete(listed)} if records else _problem(listed)


class _Sizes:
    """Sizes of a backup's files, by its own list of them. None when the list doesn't say."""

    def __init__(self, backup):
        self._backup = backup

    def _files(self, **which) -> Optional[list]:
        try:
            return self._backup.list_files(details=True, **which)
        except TypeError:  # an accessor with no details to give
            return None

    def total(self, **which) -> Optional[int]:
        files = self._files(**which)
        return None if files is None else sum(f.get("size") or 0 for f in files)

    def chat_files(self, **which) -> Optional[int]:
        """The files sent in chats, with the JPEGs a page gets of photos browsers can't show."""
        files = self._files(**which)
        if files is None:
            return None
        previews = sum(1 for f in files if os.path.splitext(f["path"])[1].lower() in _NEEDS_PREVIEW)
        return sum(f.get("size") or 0 for f in files) + previews * _PREVIEW_BYTES

    def photos(self, hashes: list) -> Optional[int]:
        """The files list_photos gave these file_hashes for: a fileID, or "dcim:<path>" in an encrypted backup."""
        size = {}
        for prefix in ("Media/DCIM/", "Media/PhotoData/CPLAssets/", "Media/PhotoData/Mutations/"):
            files = self._files(domain="CameraRollDomain", path_like=prefix + "%")
            if files is None:
                return None
            for f in files:
                size[f["hash"]] = size["dcim:" + f["path"]] = f.get("size") or 0
        return sum(size.get(h, 0) for h in hashes)
