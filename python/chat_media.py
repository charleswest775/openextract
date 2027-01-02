"""
Every file sent in one chat, for the chat's Media view, and saving the ones it shows.

Listing is the library's list_chat_media (ios-backup-core): one item per file,
newest first, each carrying the attachment just as a page of messages has it,
so the app draws it with the same code. Messages' files get what the engine
adds to a page (``available``, ``uti``, ``is_sticker``); WhatsApp's already
say whether the backup has them.

Saving copies the files the screen shows (``attachment_ids``) into a folder
named for the chat inside the one chosen, under the names they were sent
with. Like every save, it never writes over a file (save_names.py): saving
again into the same folder finds what is already there and copies nothing
twice. Each file gets its message's date as its modified time.

Saving only the photos and videos of several chats (save_pictures) puts them
all in one folder, as plain files with no messages: what someone who wants
"every picture people sent me" can open, copy to a USB stick or import
elsewhere in one go (in-app report OE-326: the only way was a web page a chat,
its pictures in a folder beside each). One folder, not one a chat, so nothing
is left behind in a folder that went unopened. The names keep who and when:
"Karin Lindqvist 2026-06-28 12.16.jpg" sorts by chat, then by time. One person's
(People) are the same, from their Messages and WhatsApp chats together, in a
folder with their name.

Messages and WhatsApp ids overlap (both are their store's row ids), so
``source`` says which store every id belongs to and nothing crosses over.
"""

import os
import re
import sys
from typing import Optional

from export_progress import ExportProgress, ProgressCallback
from local_dates import local_datetime
from messages import _FILE_NAME_UNSAFE, _set_file_date, _visible
from save_files import CANT_READ, FileNotSaved, SaveStopped, saving_into, write_error
from save_names import SaveNames, copy_new, same_file

SOURCES = ("messages", "whatsapp")

# What a save of a chat's files is called when the chat has no name
_NO_NAME = "Chat"

# The folder save_pictures puts them in, after whose they are: "Messages", "WhatsApp" or a person's name
_PICTURES = "photos and videos"
_APP = {"messages": "Messages", "whatsapp": "WhatsApp"}

# The most of a chat's and a sender's name in a file's: with the date between them, "(2)" and an
# extension, inside the 255 bytes a name can have
_CHAT_CHARS, _CHAT_BYTES = 60, 120
_SENDER_CHARS, _SENDER_BYTES = 40, 80

# By extension, for a file whose type the store doesn't say, as the Media view tells
# (attachmentKind in src/lib/whatsapp.ts; scripts/fixtures/chat-pictures.json holds both to it)
_PICTURE_EXTENSIONS = {
    **dict.fromkeys(("jpg", "jpeg", "png", "gif", "heic", "heif", "webp", "bmp", "tif", "tiff"), "photo"),
    **dict.fromkeys(("mp4", "mov", "m4v", "3gp", "avi", "mkv", "webm"), "video"),
}
# And the extension for one sent with a name that has none
_EXTENSION_OF = {
    "image/jpeg": ".jpg", "image/heic": ".heic", "image/heif": ".heif", "image/png": ".png", "image/gif": ".gif",
    "image/webp": ".webp", "image/tiff": ".tif", "video/quicktime": ".mov", "video/mp4": ".mp4", "video/3gpp": ".3gp",
}


def _check_source(source) -> str:
    if source not in SOURCES:
        raise ValueError(f"source must be one of {', '.join(SOURCES)}")
    return source


def folder_name(chat_name: Optional[str]) -> str:
    """The folder a chat's files are saved in: "Karin media", safe on every system."""
    name = _visible(chat_name or "").strip()
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", name).strip(" .")
    # Room for " media" and a " (2)" within the 255 bytes Linux allows, never cutting a character in half
    name = name[:80].encode("utf-8")[:180].decode("utf-8", "ignore").rstrip(" .")
    return f"{name or _NO_NAME} media"


def file_name(attachment: dict) -> str:
    """The name a file was sent with, made safe to save under; "attachment" if it has none."""
    name = attachment.get("transfer_name") or os.path.basename(attachment.get("filename") or "") or "attachment"
    name = _visible(name).replace("\\", "/").rsplit("/", 1)[-1]
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", name).strip(" .") or "attachment"
    stem, ext = os.path.splitext(name)
    stem = stem[:80].encode("utf-8")[:180].decode("utf-8", "ignore").rstrip(" .") or "attachment"
    return stem + ext[:16]


def _extension(name: Optional[str]) -> str:
    match = re.search(r"\.([A-Za-z0-9]+)$", name or "")
    return match.group(1).lower() if match else ""


def picture_kind(item: dict) -> Optional[str]:
    """"photo" or "video" for a file sent in a chat that is one: what its Media view has under Photos &
    videos (mediaKindOf in src/lib/chatMedia.ts). None for a sticker, or a picture sent as a document."""
    att, kind = item["attachment"], item.get("message_type")
    if kind == "sticker" or att.get("is_sticker") or kind == "document":
        return None
    if kind == "gif":
        return "photo"  # a video file in WhatsApp, but nobody would say they were sent a video
    known = {"image": "photo", "video": "video"}
    mime = (att.get("mime_type") or "").lower()
    if mime:
        return known.get(mime.split("/")[0])
    extension = _extension(att.get("filename")) or _extension(att.get("transfer_name"))
    return _PICTURE_EXTENSIONS.get(extension) if extension else known.get(kind)


def _name_part(text: Optional[str], chars: int, size: int) -> str:
    """A person's or a chat's name as part of a file's name, on every system."""
    text = " ".join(re.sub(_FILE_NAME_UNSAFE, " ", _visible(text or "")).split())
    return text[:chars].encode("utf-8")[:size].decode("utf-8", "ignore").strip(" .")


def picture_name(item: dict, chat_name: Optional[str], is_group: bool, tz=None) -> str:
    """"Karin Lindqvist 2026-06-28 12.16.jpg": the chat, when it was sent (local time) and, in a
    group, by whom: "Tuesday Crushers 2026-06-28 12.16 from Theo Navarro.jpg". One of the
    person's own ends in "from me"."""
    chat = _name_part(chat_name, _CHAT_CHARS, _CHAT_BYTES) or _NO_NAME
    sent = local_datetime(item.get("date"), tz)
    when = sent.strftime("%Y-%m-%d %H.%M") if sent is not None else "Unknown date"
    sender = "me" if item.get("is_from_me") else ""
    if is_group and not sender:
        sender = _name_part(item.get("sender"), _SENDER_CHARS, _SENDER_BYTES)
    return f"{chat} {when}{f' from {sender}' if sender else ''}{_picture_extension(item['attachment'])}"


def _picture_extension(att: dict) -> str:
    """".heic": the extension of the file itself or the name it was sent with, else its type's."""
    named = [e for e in (_extension(att.get("filename")), _extension(att.get("transfer_name"))) if e]
    known = next((e for e in named if e in _PICTURE_EXTENSIONS), None)
    by_type = _EXTENSION_OF.get((att.get("mime_type") or "").lower())
    return f".{known}" if known else by_type or (f".{named[0][:16]}" if named else "")


class ChatMedia:
    """A chat's files, listed and saved, for Messages and WhatsApp alike."""

    def __init__(self, message_extractor, whatsapp_extractor):
        self._messages = message_extractor
        self._whatsapp = whatsapp_extractor

    # ── Listing ──────────────────────────────────────────────────────────────

    def list_media(self, backup, contacts: dict, source: str, chat_id, date_from: Optional[str] = None,
                   date_to: Optional[str] = None) -> dict:
        """``{"items", "total"}``, newest first, or the library's ``error``/``empty_reason``."""
        if _check_source(source) == "messages":
            inner = self._messages._inner
            if not callable(getattr(inner, "list_chat_media", None)):
                return {"items": [], "total": 0, "error": _OLD_CORE}
            if not inner._get_sms_db(backup):
                return {"items": [], "total": 0, "empty_reason": "not_in_backup"}
            result = inner.list_chat_media(backup, chat_id, contacts, date_from=date_from, date_to=date_to)
            # The same extras a page of messages gets: whether each file is in the backup, its type
            self._messages._describe_attachments(backup, [{"attachments": [i["attachment"]]}
                                                          for i in result.get("items") or []])
            return result
        inner = self._whatsapp._inner
        if not callable(getattr(inner, "list_chat_media", None)):
            return {"items": [], "total": 0, "error": _OLD_CORE}
        return inner.list_chat_media(backup, chat_id, contacts, date_from=date_from, date_to=date_to)

    # ── Saving ───────────────────────────────────────────────────────────────

    def save_media(self, backup, contacts: dict, source: str, chat_id, output_dir: str, *,
                   chat_name: Optional[str] = None, attachment_ids=None, date_from: Optional[str] = None,
                   date_to: Optional[str] = None, on_progress: Optional[ProgressCallback] = None) -> dict:
        """Copy a chat's files into ``<output_dir>/<chat name> media``.

        ``attachment_ids``: the files the screen shows (the rest are left out);
        every file in the chat (within the dates) when it's None. Files the
        backup hasn't got are counted, not tried. Returns ``{exported,
        already_there, not_in_backup, errors, folder}``, or ``{error}`` when
        the save couldn't go on (no room, a folder it can't write to); the
        files saved before that stay.
        """
        listed = self.list_media(backup, contacts, source, chat_id, date_from=date_from, date_to=date_to)
        if listed.get("error"):
            return {"error": listed["error"]}
        items = listed.get("items") or []
        if attachment_ids is not None:
            wanted = {i for i in attachment_ids if isinstance(i, int) and not isinstance(i, bool)}
            items = [i for i in items if i["attachment"].get("attachment_id") in wanted]
        have = self._in_backup(backup, source, items)
        not_in_backup = len(items) - len(have)
        progress = ExportProgress(on_progress, len(have))
        progress.update(0, 0)
        if not have:
            return {"exported": 0, "already_there": 0, "not_in_backup": not_in_backup, "errors": 0,
                    "folder": None}
        folder = os.path.join(output_dir, folder_name(chat_name))
        copied = self._copy(backup, folder, [(source, i, file_name(i["attachment"])) for i in have], progress)
        return copied if "error" in copied else {**copied, "not_in_backup": not_in_backup}

    def save_pictures(self, backup, contacts: dict, chats: dict, output_dir: str, *, whose: Optional[str] = None,
                      message_ids: Optional[dict] = None, date_from: Optional[str] = None,
                      date_to: Optional[str] = None, on_looking: Optional[ProgressCallback] = None,
                      on_progress: Optional[ProgressCallback] = None) -> dict:
        """Copy every photo and video sent in these chats (between the dates) into one folder.

        ``chats``: {source: {chat_id: the name for its files, or None for the store's own}}.
        ``message_ids``, {source: ids}, keeps only those messages' files, for a source it has
        (a search on screen picked them out). The folder is "<whose> photos and videos" in
        ``output_dir`` (``whose``: a person's name; else the app the chats are in), and each
        file is named by its chat, when it was sent and who sent it (picture_name).
        ``on_looking`` hears of each chat looked through, and ``on_progress`` of each file
        after that. Returns save_media's counts, how many ``chats`` the files came from, and how
        many of all that were sent are ``videos``; or ``{error}`` when the save couldn't go on.
        """
        found = self._pictures(backup, contacts, chats, message_ids=message_ids, date_from=date_from, date_to=date_to,
                               on_looking=on_looking)
        if "error" in found:
            return found
        files, sent = [], {"not_in_backup": found["not_in_backup"], "videos": found["videos"]}
        for source in _APP:
            of_source = [(chat_id, items) for where, chat_id, items in found["chats"] if where == source]
            if not of_source:
                continue
            extractor = self._messages if source == "messages" else self._whatsapp
            listed = extractor.list_conversations(backup, contacts)
            if listed.get("error"):
                return {"error": listed["error"]}
            known = {c["chat_id"]: c for c in listed.get("conversations") or []}
            for chat_id, items in of_source:
                chat = known.get(chat_id, {})
                named = (chats[source][chat_id] or chat.get("display_name"), bool(chat.get("is_group")),
                         getattr(extractor, "local_tz", None))
                # Oldest first, so of several in one minute the first is the one without a number
                files += [(source, i, picture_name(i, *named)) for i in reversed(items)]
        progress = ExportProgress(on_progress, len(files))
        progress.update(0, 0)
        if not files:
            return {"exported": 0, "already_there": 0, "errors": 0, "chats": 0, "folder": None, **sent}
        whose = _name_part(whose, _CHAT_CHARS, _CHAT_BYTES) or " and ".join(_APP[source] for source in chats if chats[source])
        copied = self._copy(backup, os.path.join(output_dir, f"{whose} {_PICTURES}"), files, progress)
        return copied if "error" in copied else {**copied, "chats": len(found["chats"]), **sent}

    def count_pictures(self, backup, contacts: dict, chats: dict, date_from: Optional[str] = None,
                       date_to: Optional[str] = None, message_ids: Optional[dict] = None) -> dict:
        """How many files save_pictures would save from these chats between the dates, before anyone
        saves them: ``{"pictures", "not_in_backup", "videos", "chats"}`` (``videos``: how many of both;
        ``chats``: how many they come from), or ``{error}``."""
        found = self._pictures(backup, contacts, chats, message_ids=message_ids, date_from=date_from, date_to=date_to)
        return found if "error" in found else {
            "pictures": sum(len(items) for _, _, items in found["chats"]), "not_in_backup": found["not_in_backup"],
            "videos": found["videos"], "chats": len(found["chats"])}

    def _pictures(self, backup, contacts: dict, chats: dict, *, message_ids: Optional[dict] = None,
                  date_from: Optional[str] = None, date_to: Optional[str] = None,
                  on_looking: Optional[ProgressCallback] = None) -> dict:
        """The photos and videos sent in these chats that the backup has, newest first: ``{"chats",
        "not_in_backup", "videos"}``, ``chats`` being (source, chat_id, items) for each with any, or ``{error}``."""
        chats = {_check_source(source): names for source, names in chats.items() if names}
        looking, looked = ExportProgress(on_looking, sum(map(len, chats.values()))), 0
        looking.update(0, 0)
        found, not_in_backup, videos = [], 0, 0
        for source, names in chats.items():
            keep = (message_ids or {}).get(source)
            seen: set = set()
            for chat_id in names:
                result = self.list_media(backup, contacts, source, chat_id, date_from=date_from, date_to=date_to)
                if result.get("error"):
                    return {"error": result["error"]}
                pictures = []
                for item in result.get("items") or []:
                    # One message can be in two conversations with the same person: its files once
                    key = (item["message_id"], item["attachment"].get("attachment_id"))
                    if picture_kind(item) and (keep is None or item["message_id"] in keep) and key not in seen:
                        pictures.append(item)
                seen.update((i["message_id"], i["attachment"].get("attachment_id")) for i in pictures)
                have = self._in_backup(backup, source, pictures)
                not_in_backup += len(pictures) - len(have)
                videos += sum(picture_kind(i) == "video" for i in pictures)
                if have:
                    found.append((source, chat_id, have))
                looked += 1
                looking.update(looked, 0)
        return {"chats": found, "not_in_backup": not_in_backup, "videos": videos}

    def _in_backup(self, backup, source: str, items: list) -> list:
        """The files the backup has."""
        if source == "whatsapp":
            # As a WhatsApp save does: a file the library couldn't find may still be in the folder
            self._whatsapp._export._doubt_unavailable(backup, [{"attachments": [i["attachment"]]} for i in items])
        return [i for i in items if i["attachment"].get("available") is not False and i["attachment"].get("filename")]

    def _copy(self, backup, folder: str, files: list, progress: ExportProgress) -> dict:
        """Copy ``files``, (source, item, the name to give it) each, into ``folder``, over nothing that's there:
        ``{exported, already_there, errors, folder}``, or ``{error, folder}`` when it couldn't go on."""
        exported = already_there = errors = 0
        names = SaveNames()
        # From an encrypted backup each file is decrypted to a temp copy first: drop each once
        # it's saved, so the save needs room for one file there, not all of them (as Photos does)
        kept = backup.temp_copies() if callable(getattr(backup, "temp_copies", None)) else None
        try:
            os.makedirs(folder, exist_ok=True)
        except OSError as e:
            return {"error": write_error(e)}
        for source, item, name in files:
            reader = self._messages if source == "messages" else self._whatsapp._export
            att = item["attachment"]
            src = None
            try:
                src = reader._file_to_save(backup, att.get("filename") or "", True)
                if not src:
                    raise FileNotSaved(CANT_READ)
                # The folder's problem (no room, gone, not allowed) stops the save; one file's doesn't
                with saving_into(folder):
                    path, there = names.place(folder, name, lambda p, s=src: same_file(p, s))
                    if there:
                        already_there += 1
                    else:
                        copy_new(src, path)
                        _set_file_date(path, item.get("date"))
                exported += 1
            except SaveStopped as e:
                return {"error": str(e.after(exported - already_there, "file")), "folder": folder}
            except FileNotSaved:
                errors += 1
            except OSError as e:
                print(f"[chat_media] couldn't save attachment {att.get('attachment_id')}: {e}",
                      file=sys.stderr, flush=True)
                errors += 1
            finally:
                if kept is not None and src and src not in kept and callable(getattr(backup, "drop_temp_copy", None)):
                    backup.drop_temp_copy(src)
            progress.update(exported + errors, errors)
        return {"exported": exported, "already_there": already_there, "errors": errors, "folder": folder}


_OLD_CORE = "This version of OpenExtract's engine can't list a chat's files. Update OpenExtract and try again."
