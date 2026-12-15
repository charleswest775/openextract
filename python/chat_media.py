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

Messages and WhatsApp ids overlap (both are their store's row ids), so
``source`` says which store every id belongs to and nothing crosses over.
"""

import errno
import os
import re
import sys
from typing import Optional

from export_progress import ExportProgress, ProgressCallback
from messages import _set_file_date, _visible
from save_files import CANT_READ, FileNotSaved, SaveStopped, out_of_space, write_error
from save_names import SaveNames, copy_new, same_file

SOURCES = ("messages", "whatsapp")

# What a save of a chat's files is called when the chat has no name
_NO_NAME = "Chat"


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
        if source == "whatsapp":
            # As a WhatsApp save does: a file the library couldn't find may still be in the folder
            self._whatsapp._export._doubt_unavailable(backup, [{"attachments": [i["attachment"]]} for i in items])

        have = [i for i in items if i["attachment"].get("available") is not False and i["attachment"].get("filename")]
        not_in_backup = len(items) - len(have)
        folder = os.path.join(output_dir, folder_name(chat_name))
        exported = already_there = errors = 0
        progress = ExportProgress(on_progress, len(have))
        progress.update(0, 0)
        if not have:
            return {"exported": 0, "already_there": 0, "not_in_backup": not_in_backup, "errors": 0,
                    "folder": None}

        names = SaveNames()
        reader = self._messages if source == "messages" else self._whatsapp._export
        # From an encrypted backup each file is decrypted to a temp copy first: drop each once
        # it's saved, so the save needs room for one file there, not all of them (as Photos does)
        kept = backup.temp_copies() if callable(getattr(backup, "temp_copies", None)) else None
        try:
            os.makedirs(folder, exist_ok=True)
        except OSError as e:
            return {"error": write_error(e)}
        for item in have:
            att = item["attachment"]
            src = None
            try:
                src = reader._file_to_save(backup, att.get("filename") or "", True)
                if not src:
                    raise FileNotSaved(CANT_READ)
                path, there = names.place(folder, file_name(att), lambda p, s=src: same_file(p, s))
                if there:
                    already_there += 1
                else:
                    copy_new(src, path)
                    _set_file_date(path, item.get("date"))
                exported += 1
            except SaveStopped as e:
                return {"error": str(e.after(exported, "file", errors)), "folder": folder}
            except FileNotSaved:
                errors += 1
            except OSError as e:
                # The folder's problem (no room, gone, not allowed) stops the save; one file's name doesn't
                if out_of_space(e) or e.errno in _FOLDERS_PROBLEM or not os.path.isdir(folder):
                    return {"error": str(SaveStopped(write_error(e)).after(exported, "file", errors)),
                            "folder": folder}
                print(f"[chat_media] couldn't save attachment {att.get('attachment_id')}: {e}",
                      file=sys.stderr, flush=True)
                errors += 1
            finally:
                if kept is not None and src and src not in kept and callable(getattr(backup, "drop_temp_copy", None)):
                    backup.drop_temp_copy(src)
            progress.update(exported + errors, errors)
        return {"exported": exported, "already_there": already_there, "not_in_backup": not_in_backup,
                "errors": errors, "folder": folder}


_OLD_CORE = "This version of OpenExtract's engine can't list a chat's files. Update OpenExtract and try again."

_FOLDERS_PROBLEM = (errno.EACCES, errno.EPERM, errno.EROFS)
