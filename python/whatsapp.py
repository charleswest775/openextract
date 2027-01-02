"""
WhatsApp adapter.

Delegates reading (chats, pages, offsets, search, where a media file is) to
``ios_backup_core.extractors.whatsapp.WhatsAppExtractor``. Keeps what is
openextract's own:

  * ``get_attachment``: the library hands back a path on disk. The app wants
    the bytes (base64), or, to open a video or document in another app, a
    copy named with its real extension. A file too big to send in one
    JSON-RPC line comes back as ``too_large`` instead.
  * exports (txt, csv, html with the media in a folder beside it, and
    ``pdf_source``, the print-ready HTML Electron turns into a PDF). They
    reuse Messages' export helpers (file names, local dates, the attachment
    folder) but say things WhatsApp's way: arrival order, notices without a
    sender, replies, reactions, calls and locations.

Ids are ChatStorage.sqlite primary keys and overlap with sms.db's ROWIDs. A
WhatsApp id must never reach a Messages method, nor a Messages id this one:
each would quietly return the wrong rows rather than fail.
"""

import base64
import copy
import csv
import hashlib
import heapq
import html
import os
import plistlib
import sys
import uuid
from typing import Optional

import attachment_files
import pdf_parts
import search_text
from app_copies import AppCopies, temp_prefix
from export_progress import ChatSaveProgress
from messages import (
    EXPORT_FOOTER_HTML,
    MessageExtractor,
    PdfFolder,
    _ATTACHMENT_CSS,
    _BROWSER_IMAGE_EXTENSIONS,
    _HtmlAttachmentWriter,
    _IMAGE_EXTENSIONS,
    _ONLY_CSS,
    _PrintAttachmentWriter,
    _VIDEO_EXTENSIONS,
    _att_key,
    _visible,
    _without_lone_surrogates,
)
from save_order import newest_first, with_days_newest_first
from save_files import (
    CANT_READ,
    NO_ROOM,
    NO_ROOM_FOR_PDF,
    FileNotSaved,
    SaveStopped,
    log_failure,
    make_folder,
    new_page,
)

try:
    from ios_backup_core.extractors.whatsapp import (
        SHARED_DOMAIN,
        UNSUPPORTED,
        WhatsAppExtractor as _CoreWhatsAppExtractor,
    )
except ImportError:
    # An ios-backup-core from before WhatsApp support (ios-backup-core#28). The
    # engine must still start and every other section still work, so WhatsApp
    # answers as if it weren't in the backup (see _NoWhatsAppSupport).
    _CoreWhatsAppExtractor = None
    SHARED_DOMAIN = "AppDomainGroup-group.net.whatsapp.WhatsApp.shared"
    UNSUPPORTED = None

__all__ = ["WhatsAppExtractor", "SHARED_DOMAIN", "MAX_INLINE_BYTES"]

# What the app is told, in words for people. The words for one file are
# attachment_files', which Messages' attachments share.
NOT_IN_BACKUP = "WhatsApp is not in this backup"
FILE_NOT_IN_BACKUP = attachment_files.FILE_NOT_IN_BACKUP
FILE_UNREADABLE = attachment_files.FILE_UNREADABLE
FILE_NOT_COPIED = attachment_files.FILE_NOT_COPIED

# Why WhatsApp has nothing to show when the iPhone has WhatsApp but the backup
# has no ChatStorage.sqlite: WhatsApp's own end-to-end encrypted chat backup
# keeps its chats out of the iPhone's backup and only in iCloud (see
# _app_in_backup). The app explains it instead of hiding WhatsApp.
CHATS_LEFT_OUT = "chats_left_out"

# WhatsApp itself. WhatsApp Business (net.whatsapp.WhatsAppSMB) isn't read, so
# it doesn't count.
_APP_ID = "net.whatsapp.WhatsApp"
_APP_DOMAIN = f"AppDomain-{_APP_ID}"

# The library's words for the same things, which get_attachment translates.
_LIB_FILE_MISSING = "Attachment file not found in backup"
_LIB_NOT_IN_BACKUP = "WhatsApp is not in this backup"

# Biggest file sent inline as base64. Base64 makes it a third bigger, and the
# whole thing travels as one JSON line that Electron reads into memory, so a
# long video is better opened in another app (as_file). Read when a file is
# asked for, so a test can lower it here.
MAX_INLINE_BYTES = attachment_files.MAX_INLINE_BYTES

# Copies made for opening in another app (as_file) are app_copies.py's: a
# folder per engine under the system's temp folder, whose name starts with
# this, and a copy is ``openable`` only if its extension is a photo's, a
# video's, an audio file's or a document's.
_TEMP_PREFIX = temp_prefix("whatsapp")

# Rows per page while an export reads a chat (the engine's own read, not the
# app's paging).
_EXPORT_PAGE = 500

# Words for a kind of media, by the library's message_type.
_KIND_WORDS = {
    "image": "Photo",
    "video": "Video",
    "audio": "Audio",
    "document": "Document",
    "gif": "GIF",
    "sticker": "Sticker",
}

# The library names media that never made it into the backup with one of
# these labels instead of a file name; they aren't names to repeat.
_PLACEHOLDER_NAMES = {
    "Photo", "Video", "Audio", "Document", "GIF", "Sticker", "Attachment",
    "View-once photo", "View-once video", "View-once voice message", "Video message",
}

# What a quoted message was, when it had no text to show.
_QUOTE_KINDS = {
    "image": "Photo", "video": "Video", "audio": "Audio", "document": "Document",
    "gif": "GIF", "sticker": "Sticker", "contact": "Contact card",
    "shared_location": "Location", "live_location": "Live location",
    "link": "Link", "call": "Call", "poll": "Poll", "view_once": "View-once media",
}

# The CSV's Type column.
_TYPE_WORDS = {
    "text": "Text", "image": "Photo", "video": "Video", "audio": "Audio",
    "document": "Document", "gif": "GIF", "sticker": "Sticker",
    "contact": "Contact card", "shared_location": "Location",
    "live_location": "Live location", "link": "Link", "deleted": "Deleted",
    "view_once": "View once", "poll": "Poll", "call": "Call",
    "system": "WhatsApp notice", "unknown": "Other",
}

# Audio a browser plays: Messages' list plus WhatsApp's voice notes, which are
# Opus in an Ogg file (Chromium, Firefox and Safari 17+ play them).
_PLAYABLE_AUDIO = (".mp3", ".m4a", ".aac", ".wav", ".opus", ".ogg", ".oga")

# Longest quoted text repeated in an export before it is cut short.
_QUOTE_MAX = 120

_CSV_HEADER = ["Date", "Sender", "Sender Phone", "Text", "Is From Me", "Has Attachments", "Type", "Replying To",
               "Reactions"]
_MERGED_CSV_HEADER = ["Date", "Conversation", "Direction", "Sender", "Sender Phone", "Text", "Is From Me",
                      "Has Attachments", "Type", "Replying To", "Reactions"]

# A cell starting with one of these is a formula to Excel and LibreOffice. The
# sender writes the text (and the names), so "=HYPERLINK(...)" would become a
# live link that can send the cells around it away: such a cell gets a ' in
# front, which a spreadsheet takes as "this is text".
_FORMULA_START = ("=", "+", "-", "@", "\t", "\r")


class _NoWhatsAppSupport:
    """Stands in for the library's extractor when ios-backup-core has none."""

    def __init__(self):
        print("[whatsapp] this ios-backup-core has no WhatsApp extractor; WhatsApp shows as not in the backup",
              file=sys.stderr, flush=True)

    def clear_cache(self):
        pass

    def has_whatsapp(self, backup):
        return {"has_whatsapp": False, "chats": 0, "messages": 0, "empty_reason": "not_in_backup"}

    def list_conversations(self, backup, contacts):
        return {"conversations": [], "empty_reason": "not_in_backup"}

    def get_messages(self, backup, chat_id, contacts, offset=0, limit=100, date_from=None, date_to=None):
        return {"messages": [], "total": 0, "next_offset": offset, "offset": offset, "limit": limit,
                "empty_reason": "not_in_backup"}

    def get_message_offset(self, backup, chat_id, message_id):
        return {"offset": 0, "found": False}

    def search_messages(self, backup, query, contacts, chat_id=None, date_from=None, date_to=None, limit=500):
        return {"results": [], "query": query, "empty_reason": "not_in_backup"}

    def get_attachment(self, backup, attachment_id, thumbnail=False):
        return {"error": _LIB_NOT_IN_BACKUP}


class _StoreProblem(Exception):
    """The store couldn't be read (or isn't there) while an export read it; ``result`` is what to return."""

    def __init__(self, result: dict):
        super().__init__(result.get("error"))
        self.result = result


def _problem(result: dict) -> Optional[dict]:
    """The error to return for a page or search result that says the store can't be read, else None."""
    reason = result.get("empty_reason")
    if result.get("error"):
        problem = {"error": result["error"]}
        if reason:
            problem["empty_reason"] = reason
        return problem
    if reason == "not_in_backup":
        return {"error": NOT_IN_BACKUP, "empty_reason": "not_in_backup"}
    return None


# ── Media files ──────────────────────────────────────────────────────────────
# The types, names and conversions are attachment_files', shared with Messages.

# The file types WhatsApp sends, both ways, the same on every system.
_mime_for = attachment_files.mime_for
_extension_for = attachment_files.extension_for


def _name_for_app(name: str, mime: str, thumbnail: bool) -> str:
    """A file name another app will open: the file's own name, safe on every system, with a real extension.

    WhatsApp's thumbnails end in ".thumb" though they are JPEG, and a name can
    lack an extension altogether; the system then wouldn't know what opens it.
    The MIME type supplies one then, but only one of app_copies'
    OPENABLE_EXTENSIONS: the sender declared that type, and "Invoice" sent as
    a program must not become "Invoice.exe".
    """
    return attachment_files.name_for_app(name, mime, "WhatsApp file", retype=thumbnail, retype_extensions=(".thumb",))


class WhatsAppExtractor:
    """Adapter wrapping ios-backup-core's WhatsAppExtractor."""

    def __init__(self):
        self._inner = _CoreWhatsAppExtractor() if _CoreWhatsAppExtractor is not None else _NoWhatsAppSupport()
        # Copies for other apps. Made as the engine starts, which is when the
        # copies an earlier engine left behind are removed.
        self._copies = AppCopies("whatsapp")
        self._export = _WhatsAppExport(self)
        self._app_found: dict[str, bool] = {}  # backup folder -> _app_in_backup()
        # Thumbnails made from photos (from_photo), kept for the next ask
        self._thumbnails = attachment_files.ThumbnailCache()

    @property
    def _temp_dir(self) -> Optional[str]:
        """This engine's folder of copies, once it has made one."""
        return self._copies.folder

    # Time zone exports show times in: None is the computer's own. Tests set one.
    @property
    def local_tz(self):
        return self._export.local_tz

    @local_tz.setter
    def local_tz(self, tz):
        self._export.local_tz = tz

    # ── Delegated reads ──────────────────────────────────────────────────────

    def clear_cache(self) -> None:
        self._inner.clear_cache()
        self._app_found.clear()
        self._thumbnails.clear()

    def has_whatsapp(self, backup) -> dict:
        return self._with_chats_left_out(backup, self._inner.has_whatsapp(backup))

    def list_conversations(self, backup, contacts: dict) -> dict:
        return self._with_chats_left_out(backup, self._inner.list_conversations(backup, contacts))

    def _with_chats_left_out(self, backup, result: dict) -> dict:
        """``result``, with empty_reason "chats_left_out" when the iPhone has WhatsApp but its chats aren't in the backup.

        Only the two answers that decide what the app shows (the home screen's
        counts and the chat list) say so. Nothing else is asked for without chats.
        """
        if (result.get("empty_reason") != "not_in_backup" or _CoreWhatsAppExtractor is None
                or not self._app_in_backup(backup)):
            return result
        return {**result, "empty_reason": CHATS_LEFT_OUT}

    def _app_in_backup(self, backup) -> bool:
        key = str(getattr(backup, "backup_dir", "") or id(backup))
        if key not in self._app_found:
            self._app_found[key] = _app_in_backup(backup)
        return self._app_found[key]

    def get_messages(self, backup, chat_id, contacts: dict, offset=0, limit=100,
                     date_from: Optional[str] = None, date_to: Optional[str] = None) -> dict:
        return _own_calls(self._inner.get_messages(backup, chat_id, contacts, offset, limit,
                                                   date_from=date_from, date_to=date_to))

    def get_message_offset(self, backup, chat_id, message_id) -> dict:
        return self._inner.get_message_offset(backup, chat_id, message_id)

    def search_messages(self, backup, query, contacts: dict, chat_id=None,
                        date_from: Optional[str] = None, date_to: Optional[str] = None, limit=500) -> dict:
        """The messages whose text, caption or document name has what ``query`` asks for, by the app's rules (search_text.py)."""
        finds = search_text.finder(query if isinstance(query, str) else "")

        def open_to_search(b):
            conn, schema, info = self._inner._open(b)
            if conn is not None:
                # The library asks for each text LIKE ? ESCAPE ?, and this is how SQLite lets an app say what LIKE finds
                conn.create_function("like", 3, lambda pattern, text, escape: finds(text))
            return conn, schema, info

        def search(library):
            return library.search_messages(backup, query, contacts, chat_id,
                                           date_from=date_from, date_to=date_to, limit=limit)

        by_the_rules = copy.copy(self._inner)
        by_the_rules._open = open_to_search
        result = search(by_the_rules)
        # A damaged text (not UTF-8) can't be handed to Python, and fails the search. The library reads past it
        return search(self._inner) if result.get("error") else result

    # ── One media file ───────────────────────────────────────────────────────

    def get_attachment(self, backup, attachment_id, thumbnail: bool = False, as_file: bool = False,
                       from_photo: bool = False) -> dict:
        """A media file (or its thumbnail) for the app.

        Default: ``{data (base64), mime_type, filename, size}``; HEIC, HEIF
        and TIFF photos come as an upright JPEG (attachment_files.inline_answer).
        ``thumbnail``: WhatsApp's own stored thumbnail (or a location's map
        preview), sent as it is. That is a small, soft picture, made to stand
        in while a photo downloads, and blurry at the size a chat shows it.
        ``thumbnail`` with ``from_photo``, for a photo: a sharp thumbnail made
        from the photo itself, as Messages' are, ``{data, mime_type:
        "image/jpeg", filename, size, width, height}`` with the whole photo's
        width and height, kept in memory for the next ask. When the photo
        isn't in the backup or can't be read, WhatsApp's stored thumbnail
        instead. Only for a photo: a video would be read whole (decrypted
        whole, in an encrypted backup) only to find it isn't one.
        ``as_file``: ``{path, mime_type, filename, size,
        openable}``, a copy named with its real extension. ``openable`` is True
        only for a photo, video, audio file or document, which the app may
        open in another app; anything else it only shows in its folder. Over
        MAX_INLINE_BYTES and not ``as_file``: ``{too_large: True, ...}`` with
        no data. A file that isn't in the backup, or a backup without
        WhatsApp, is ``{error, empty_reason: "not_in_backup"}``: common
        (media never downloaded, or left out of the backup), not a failure.
        An id that matches nothing is ``{error: "Attachment not found"}``.
        """
        thumbnail, as_file = bool(thumbnail), bool(as_file)
        if thumbnail and from_photo and not as_file:
            made = self._photo_thumbnail(backup, attachment_id)
            if made is not None:
                return made
        found = self._inner.get_attachment(backup, attachment_id, thumbnail=thumbnail)
        if found.get("error"):
            return self._attachment_error(found["error"])
        path, name = found.get("path"), found.get("filename") or ""
        # Without parameters ("audio/ogg; codecs=opus" is stored for voice notes):
        # the app puts it in a data: URL, where a space doesn't belong.
        mime = attachment_files.clean_mime(found.get("mime_type"))
        mime = mime or _mime_for(name) or "application/octet-stream"
        try:
            size = os.path.getsize(path)
        except (OSError, TypeError):
            return attachment_files.not_in_backup()
        if as_file:
            return self._copy_for_app(backup, attachment_id, thumbnail, path, mime, name, size)
        # A stored thumbnail is already JPEG; a HEIC or TIFF photo comes as one.
        return attachment_files.inline_answer(path, mime, name, size, MAX_INLINE_BYTES, convert=not thumbnail,
                                              log_label="whatsapp")

    def _photo_thumbnail(self, backup, attachment_id) -> Optional[dict]:
        """A thumbnail made from the photo itself (see get_attachment), or None when it can't be made."""
        key = (getattr(backup, "udid", ""), getattr(backup, "backup_dir", ""), attachment_id)
        cached = self._thumbnails.get(key)
        if cached is not None:
            return cached
        found = self._inner.get_attachment(backup, attachment_id, thumbnail=False)
        path, name = found.get("path"), found.get("filename") or ""
        if found.get("error") or not path:
            return None
        mime = attachment_files.clean_mime(found.get("mime_type")) or _mime_for(name) or ""
        if not attachment_files.is_picture(mime, name):
            return None
        try:
            size = os.path.getsize(path)
        except OSError:
            return None
        made = attachment_files.thumbnail(path)
        if made is None:
            return None
        jpeg, width, height = made
        result = {"data": base64.b64encode(jpeg).decode("ascii"), "mime_type": "image/jpeg",
                  "filename": name, "size": size, "width": width, "height": height}
        self._thumbnails.put(key, result)
        return result

    @staticmethod
    def _attachment_error(message: str) -> dict:
        if message == _LIB_FILE_MISSING:
            return {"error": FILE_NOT_IN_BACKUP, "empty_reason": "not_in_backup"}
        if message == _LIB_NOT_IN_BACKUP:
            return {"error": NOT_IN_BACKUP, "empty_reason": "not_in_backup"}
        if UNSUPPORTED and message == UNSUPPORTED:
            return {"error": message, "empty_reason": "unsupported_format"}
        # "Attachment not found" (no such id), or the store couldn't be read.
        return {"error": message}

    def _copy_for_app(self, backup, attachment_id, thumbnail, src, mime, name, size) -> dict:
        # One folder per backup and attachment: ids collide between backups.
        key = f"{attachment_id}-thumb" if thumbnail else str(attachment_id)
        file_name = _name_for_app(name, mime, thumbnail)
        copied = attachment_files.copy_for_app(self._copies, src, (getattr(backup, "udid", ""), key), file_name,
                                               log_label="whatsapp")
        if "error" in copied:
            return copied
        return {"path": copied["path"], "mime_type": mime, "filename": name, "size": size,
                "openable": copied["openable"]}

    # ── Exports ──────────────────────────────────────────────────────────────

    def export_conversation(self, backup, chat_id, contacts: dict, fmt: str, output_dir: str,
                            date_from: Optional[str] = None, date_to: Optional[str] = None,
                            query: Optional[str] = None, display_name: Optional[str] = None,
                            part: Optional[dict] = None, progress: Optional[ChatSaveProgress] = None,
                            message_ids: Optional[list] = None, beside: Optional[PdfFolder] = None) -> dict:
        """Save one chat: ``{file, message_count}``, or ``{error}`` (with ``empty_reason`` when WhatsApp isn't readable).
        ``part`` is one file of a PDF save split by year (pdf_parts.py). ``message_ids`` (only the messages
        the app's search for ``query`` found) and ``beside`` are as in MessageExtractor.export_conversation."""
        return self._export.export_conversation(backup, chat_id, contacts, fmt, output_dir,
                                                date_from=date_from, date_to=date_to, query=query,
                                                display_name=display_name, part=part, progress=progress,
                                                message_ids=message_ids, beside=beside)

    def export_conversations(self, backup, chat_ids: list, conversation_names: dict, contacts: dict,
                             fmt: str, output_dir: str, mode: str = "separate",
                             date_from: Optional[str] = None, date_to: Optional[str] = None,
                             query: Optional[str] = None, part: Optional[dict] = None,
                             progress: Optional[ChatSaveProgress] = None, message_ids: Optional[list] = None,
                             beside: Optional[PdfFolder] = None) -> dict:
        """Save several chats, one file each ("separate") or all in one ("merged"): ``{files, message_count}``.
        ``beside`` is as in MessageExtractor.export_conversations."""
        return self._export.export_conversations(backup, chat_ids, conversation_names, contacts, fmt, output_dir,
                                                 mode=mode, date_from=date_from, date_to=date_to, query=query,
                                                 part=part, progress=progress, message_ids=message_ids,
                                                 beside=beside)

    def plan_pdf_parts(self, backup, chat_ids: list, contacts: dict, merged: bool = False,
                       date_from: Optional[str] = None, date_to: Optional[str] = None,
                       query: Optional[str] = None, progress: Optional[ChatSaveProgress] = None,
                       message_ids: Optional[list] = None) -> dict:
        """How a PDF save of these chats should be split: see MessageExtractor.plan_pdf_parts."""
        return self._export.plan_pdf_parts(backup, chat_ids, contacts, merged=merged,
                                           date_from=date_from, date_to=date_to, query=query, progress=progress,
                                           message_ids=message_ids)


def _own_calls(result: dict) -> dict:
    """``result`` with a call the owner made that nobody answered called what Calls and the other saves call it
    (calls.py call_kind). The library says "Unanswered voice call", or "Missed" when that's WhatsApp's own record of it."""
    for message in result.get("messages") or []:
        call = message.get("call")
        if call and call.get("direction") == "outgoing" and call.get("outcome") in ("missed", "no_answer"):
            call["outcome"] = "no_answer"
            message["event_text"] = f"Outgoing {'video' if call.get('is_video') else 'voice'} call, not answered"
    return result


def _app_in_backup(backup) -> bool:
    """Whether the iPhone this backup came from has WhatsApp, chats or not.

    Asked only when ChatStorage.sqlite isn't in the backup. With WhatsApp's
    end-to-end encrypted chat backup turned on (WhatsApp > Settings > Chats >
    Chat Backup), WhatsApp keeps its chats out of the iPhone's backup and only
    in iCloud (WhatsApp-Chat-Exporter issue #84), but the backup still lists
    the app: in Info.plist's "Installed Applications", in Manifest.plist's
    "Applications" (both plain, even in an encrypted backup), or as files of
    its own in Manifest.db.
    """
    for name, key in (("Info.plist", "Installed Applications"), ("Manifest.plist", "Applications")):
        try:
            with open(os.path.join(backup.backup_dir, name), "rb") as f:
                apps = plistlib.load(f).get(key)
        except Exception:  # missing or damaged: Manifest.db may still say
            continue
        if isinstance(apps, (list, dict)) and _APP_ID in apps:
            return True
    for domain in (_APP_DOMAIN, SHARED_DOMAIN):
        try:
            if backup.list_files(domain=domain):
                return True
        except Exception as e:
            print(f"[whatsapp] could not list {domain}: {e}", file=sys.stderr, flush=True)
    return False


# ── How a message reads in an export ────────────────────────────────────────

def _one_line(text) -> str:
    return " ".join(str(text or "").split())


def _coords(location) -> str:
    """"45.52, -122.68" for a location with coordinates, else ""."""
    if not location:
        return ""
    lat, lon = location.get("latitude"), location.get("longitude")
    if not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
        return ""

    def fmt(value: float) -> str:
        return f"{value:.6f}".rstrip("0").rstrip(".")

    return f"{fmt(lat)}, {fmt(lon)}"


def _quote_text(quoted) -> str:
    """"Riley Sample: Hello from Riley", for a reply's "Replying to"."""
    if not quoted:
        return ""
    who = "You" if quoted.get("is_from_me") else (quoted.get("sender") or "Unknown member")
    snippet = _one_line(quoted.get("text")) or _QUOTE_KINDS.get(quoted.get("message_type"), "Message")
    if len(snippet) > _QUOTE_MAX:
        snippet = snippet[:_QUOTE_MAX - 1].rstrip() + "…"
    return f"{who}: {snippet}"


def _reactions_text(reactions) -> str:
    """"❤️ Riley, 👍 You"."""
    parts = []
    for r in reactions or []:
        if not r.get("emoji"):
            continue
        who = "You" if r.get("is_from_me") else (r.get("sender") or "Unknown member")
        parts.append(f"{r['emoji']} {who}")
    return ", ".join(parts)


def _is_system(msg) -> bool:
    return msg.get("message_type") == "system"


def _media_kind(msg, att) -> str:
    """"Photo", "Video", "Voice message"... for an attachment, from its message's type or else its MIME type."""
    msg_type = msg.get("message_type")
    if msg_type == "view_once":
        return msg.get("event_text") or "View-once media"
    if msg_type == "audio" and (att.get("filename") or "").lower().endswith(".opus"):
        return "Voice message"  # what WhatsApp records with the microphone button
    if msg_type in _KIND_WORDS:
        return _KIND_WORDS[msg_type]
    mime = (att.get("mime_type") or "").lower()
    name = (att.get("filename") or att.get("transfer_name") or "").lower()
    if mime.startswith("image/") or name.endswith(_IMAGE_EXTENSIONS):
        return "Photo"
    if mime.startswith("video/") or name.endswith(_VIDEO_EXTENSIONS):
        return "Video"
    if mime.startswith("audio/"):
        return "Audio"
    return "File"


def _media_name(att) -> str:
    """The file's name, or "" when the library only has a placeholder label for it."""
    name = _visible(att.get("transfer_name") or os.path.basename(att.get("filename") or ""))
    if not att.get("filename") and name in _PLACEHOLDER_NAMES:
        return ""
    return name


def _media_label(msg, att, missing: bool, unreadable: bool = False, problem: Optional[str] = None) -> str:
    """"Photo: IMG_1.jpg", "Photo not in this backup", "Document not in this backup: notes.pdf".

    ``unreadable``: the backup has the file, but it couldn't be read or
    converted ("Photo couldn't be read: IMG_1.heic"). Saying "not in this
    backup" then would be untrue. ``problem``: the save's own words for why
    the file isn't saved (save_files.py).
    """
    kind, name = _media_kind(msg, att), _media_name(att)
    if missing:
        kind = f"{kind} not in this backup"
    elif problem or unreadable:
        kind = f"{kind} {problem or CANT_READ}"
    return f"{kind}: {name}" if name else kind


def _id_part(value) -> str:
    """An attachment id as part of a file name in an export's folder.

    The library's ids are integer row ids. A hand-made store can make them
    text ("/../../x"), which must not reach a path: such an id gets a random
    name, as Messages' writers do.
    """
    if isinstance(value, int) and not isinstance(value, bool):
        return str(value)
    return f"x{uuid.uuid4().hex[:12]}"


def _sender_phone(msg) -> str:
    """The number a WhatsApp message came from: the member's, or the owner's
    for one I sent. "" for a notice, and for someone WhatsApp only knows by
    a private ID (a "...@lid" handle, which is no phone number)."""
    handle = msg.get("sender_handle") or ""
    return handle if handle.startswith("+") else ""


def _csv_cell(value):
    """A CSV cell a spreadsheet won't take for a formula (see _FORMULA_START)."""
    if isinstance(value, str) and value.startswith(_FORMULA_START):
        return "'" + value
    return value


class _WhatsAppExport(MessageExtractor):
    """Messages' export machinery, reading WhatsApp and writing it WhatsApp's way.

    Inherits the file naming, local dates and HTML escaping from
    MessageExtractor; reads pages and search results from the WhatsApp
    adapter and media from WhatsApp's own domain. Keeps the chat in arrival
    order (``sort``), never re-sorting by date.
    """

    def __init__(self, source: "WhatsAppExtractor"):
        # No Messages extractor underneath: an sms.db read from here would be
        # a bug (the ids overlap), so make it fail loudly instead.
        self._inner = None
        self._source = source

    # ── reading ──────────────────────────────────────────────────────────────

    def get_messages(self, backup, chat_id, contacts, offset=0, limit=100, date_from=None, date_to=None):
        page = self._source.get_messages(backup, chat_id, contacts, offset, limit,
                                         date_from=date_from, date_to=date_to)
        self._doubt_unavailable(backup, page.get("messages") or [])
        return page

    @staticmethod
    def _doubt_unavailable(backup, messages: list) -> None:
        """Media the library marked as not in the backup, but which may be, is saved or said to be unreadable.

        The library takes a list of files it couldn't read for an empty one, and
        keeps it. A file's name in the backup's folder is the SHA-1 of its domain
        and path, so the folder can be asked directly (OpenBackup.may_hold).
        """
        may_hold = getattr(backup, "may_hold", None)
        if not callable(may_hold):
            return
        for msg in messages:
            for att in msg.get("attachments") or []:
                rel = att.get("filename")
                if att.get("available", True) or not rel:
                    continue
                domain = att.get("domain") or SHARED_DOMAIN
                if may_hold(hashlib.sha1(f"{domain}-{rel}".encode("utf-8", "replace")).hexdigest()):
                    att["available"] = True

    def search_messages(self, backup, query, contacts, chat_id=None, date_from=None, date_to=None, limit=500):
        return self._source.search_messages(backup, query, contacts, chat_id,
                                            date_from=date_from, date_to=date_to, limit=limit)

    def _media_domain(self, backup, filename: str) -> str:
        """The domain that holds a media file the library gave out (``filename``, ``thumbnail_path``).

        Nearly always WhatsApp's shared app group; the library finds files WhatsApp
        kept in its other domains too, and says which (ios-backup-core's
        media_domain; an older one without it only reads the shared group).
        """
        media_domain = getattr(self._source._inner, "media_domain", None)
        if callable(media_domain):
            try:
                return media_domain(backup, filename) or SHARED_DOMAIN
            except Exception as e:  # the shared group is still worth a try
                print(f"[whatsapp] could not tell where a media file is: {e}", file=sys.stderr, flush=True)
        return SHARED_DOMAIN

    def _attachment_file_path(self, backup, filename: str) -> Optional[str]:
        """Where a WhatsApp media file ("Message/Media/...") is on disk, or None."""
        if not filename:
            return None
        try:
            path = backup.get_file(filename, domain=self._media_domain(backup, filename))
        except Exception as e:  # a damaged entry must cost one file, not the export
            print(f"[whatsapp] could not extract a media file: {e}", file=sys.stderr, flush=True)
            return None
        if not path or not os.path.exists(path):
            return None
        return path

    def _backup_places(self, filename: str, backup=None) -> list:
        """(path, domain) where the backup keeps a media file the library gave out."""
        if not filename:
            return []
        return [(filename, self._media_domain(backup, filename) if backup is not None else SHARED_DOMAIN)]

    def _collect_messages_for_chat(self, backup, chat_id, contacts, date_from=None, date_to=None, query=None,
                                   part=None, progress=None, window=True, message_ids=None):
        """Every message in a chat, in arrival order. Raises _StoreProblem when the store can't be read.
        ``part`` keeps one file's months of a PDF save split by year (pdf_parts.py); ``window`` and
        ``message_ids`` as in MessageExtractor._collect_messages_for_chat."""
        if part and window and not date_from and not date_to:
            date_from, date_to = pdf_parts.query_window(part, self.local_tz)
        progress = progress or ChatSaveProgress()
        pages, offset = [], 0
        while True:
            batch = self.get_messages(backup, chat_id, contacts, offset, _EXPORT_PAGE,
                                      date_from=date_from, date_to=date_to)
            problem = _problem(batch)
            if problem:
                raise _StoreProblem(problem)
            messages = batch.get("messages") or []
            pages.append(messages)
            next_offset = batch.get("next_offset", offset + len(messages))
            progress.read(next_offset, batch.get("total", 0))
            if not messages or next_offset >= batch.get("total", 0) or next_offset <= offset:
                break
            offset = next_offset
        # Each page is the next-older batch, in order within itself.
        messages = [m for page in reversed(pages) for m in page]
        if message_ids is not None:
            keep = set(message_ids)
            messages = [m for m in messages if m["message_id"] in keep]
        elif query:
            result = self.search_messages(backup, query, contacts, chat_id,
                                          date_from=date_from, date_to=date_to, limit=100000)
            problem = _problem(result)
            if problem:
                raise _StoreProblem(problem)
            hits = result.get("results") or []
            wanted = {r["message_id"] for r in hits}
            kept = [m for m in messages if m["message_id"] in wanted]
            # Search orders by date; keep the chat's own order, the way the app shows it.
            seen = {m["message_id"] for m in kept}
            kept += [{**r, "message_type": "text", "has_attachments": False, "attachments": []}
                     for r in hits if r["message_id"] not in seen]
            messages = kept
        if part:
            messages = [m for m in messages if pdf_parts.in_part(self._local_datetime(m.get("date")), part)]
        return messages

    @staticmethod
    def _print_images(msg) -> int:
        """How many pictures a message puts in a PDF: photos, stills for videos, maps."""
        n = 0
        for att in msg.get("attachments") or []:
            mime = (att.get("mime_type") or "").lower()
            if (_PrintAttachmentWriter._is_image(att) or mime.startswith("video/")
                    or (att.get("filename") or "").lower().endswith(_VIDEO_EXTENSIONS)):
                n += 1
        if not msg.get("attachments") and (msg.get("location") or {}).get("thumbnail_path"):
            n += 1
        return n

    def plan_pdf_parts(self, backup, chat_ids, contacts, merged=False, date_from=None, date_to=None, query=None,
                       progress=None, message_ids=None):
        try:
            return super().plan_pdf_parts(backup, chat_ids, contacts, merged=merged,
                                          date_from=date_from, date_to=date_to, query=query, progress=progress,
                                          message_ids=message_ids)
        except _StoreProblem as e:
            return e.result

    # ── one chat ─────────────────────────────────────────────────────────────

    _FORMATS = ("txt", "csv", "html", "pdf_source")

    def export_conversation(self, backup, chat_id, contacts, fmt, output_dir,
                            date_from=None, date_to=None, query=None, display_name=None, part=None, progress=None,
                            message_ids=None, beside=None):
        if fmt not in self._FORMATS:
            return {"error": f"Unsupported format: {fmt}"}
        display_name = _without_lone_surrogates(display_name)
        try:
            messages = self._collect_messages_for_chat(backup, chat_id, contacts, date_from, date_to, query,
                                                       part=part, progress=progress, message_ids=message_ids)
            if self._part_came_up_short(part, len(messages), "WhatsApp"):
                messages = self._collect_messages_for_chat(backup, chat_id, contacts, date_from, date_to, query,
                                                           part=part, progress=progress, window=False,
                                                           message_ids=message_ids)
        except _StoreProblem as e:
            return e.result
        make_folder(output_dir, NO_ROOM_FOR_PDF if fmt == "pdf_source" else NO_ROOM)
        base = (self._get_filename_for_message_export(display_name, self._first_and_last_dated(messages), query)
                or f"whatsapp_chat_{chat_id}{self._matching_in_name(query)}")
        if fmt == "txt":
            return self._write_txt(messages, output_dir, base)
        if fmt == "csv":
            return self._write_csv(messages, output_dir, base)
        if fmt == "html":
            return self._write_html(messages, output_dir, base, display_name,
                                    _WhatsAppHtmlMedia(self, backup), progress=progress, query=query)
        return self._write_html(messages, output_dir, base, display_name,
                                _WhatsAppPrintMedia(self, backup, output_dir, beside), progress=progress, query=query)

    def _first_and_last_dated(self, messages) -> list:
        """The earliest- and latest-dated messages, for the days in a file name.

        Messages' naming takes the first and last message, which in arrival
        order can be backwards: a last message stamped by a clock that runs
        behind would name the file "Mar 1 2024 - Feb 28 2024".
        """
        dated = [(dt, m) for m in messages if (dt := self._local_datetime(m.get("date"))) is not None]
        if not dated:
            return []
        return [min(dated, key=lambda d: d[0])[1], max(dated, key=lambda d: d[0])[1]]

    # ── several chats ────────────────────────────────────────────────────────

    def export_conversations(self, backup, chat_ids, conversation_names, contacts, fmt, output_dir,
                             mode="separate", date_from=None, date_to=None, query=None, part=None, progress=None,
                             message_ids=None, beside=None):
        if fmt not in self._FORMATS:
            return {"error": f"Unsupported format: {fmt}"}
        progress = progress or ChatSaveProgress()
        names = {k: _without_lone_surrogates(v) for k, v in (conversation_names or {}).items()}
        if mode == "merged":
            return self._export_merged(backup, chat_ids, names, contacts, fmt, output_dir,
                                       date_from=date_from, date_to=date_to, query=query, part=part,
                                       progress=progress, message_ids=message_ids, beside=beside)
        files, total, failed_files, missing_files, not_in_backup = [], 0, 0, 0, 0
        for index, chat_id in enumerate(chat_ids):
            progress.start_chat(index)
            try:
                result = self.export_conversation(backup, chat_id, contacts, fmt, output_dir,
                                                  date_from=date_from, date_to=date_to, query=query,
                                                  display_name=names.get(chat_id), part=part, progress=progress,
                                                  message_ids=message_ids)
            except SaveStopped as e:
                if fmt == "pdf_source":  # a PDF's pages are only staged: none of them is saved yet
                    raise
                raise e.after(len(files), "chat", failed_files) from None
            if result.get("error"):
                # An unreadable store fails every chat: say so rather than
                # handing back fewer files than were asked for.
                return result
            files.append(result["file"])
            total += result["message_count"]
            failed_files += result.get("failed_files", 0)
            missing_files += result.get("missing_files", 0)
            not_in_backup += result.get("files_not_in_backup", 0)
        return {"files": files, "message_count": total,
                **({"failed_files": failed_files} if fmt in ("html", "pdf_source") else {}),
                **({"missing_files": missing_files} if fmt == "html" else {}),
                **({"files_not_in_backup": not_in_backup} if fmt == "pdf_source" else {})}

    def _export_merged(self, backup, chat_ids, conversation_names, contacts, fmt, output_dir,
                       date_from=None, date_to=None, query=None, part=None, progress=None, message_ids=None,
                       beside=None):
        progress = progress or ChatSaveProgress()
        def collect(window):
            chats = []
            for index, chat_id in enumerate(chat_ids):
                progress.start_chat(index)
                msgs = self._collect_messages_for_chat(backup, chat_id, contacts, date_from, date_to, query,
                                                       part=part, progress=progress, window=window,
                                                       message_ids=message_ids)
                name = conversation_names.get(chat_id) or f"WhatsApp chat {chat_id}"
                chats.append([{**m, "_conversation": name} for m in msgs])
            return chats

        try:
            chats = collect(window=True)
            if self._part_came_up_short(part, sum(len(c) for c in chats), "merged WhatsApp"):
                chats = collect(window=False)
        except _StoreProblem as e:
            return e.result
        # Interleave the chats by date, but never reorder one chat: a merge
        # keeps each chat's arrival order even where its dates disagree.
        messages = list(heapq.merge(*chats, key=lambda m: m.get("date") or ""))
        progress.one_file()
        make_folder(output_dir, NO_ROOM_FOR_PDF if fmt == "pdf_source" else NO_ROOM)
        # One part of a PDF save split by year: "all_whatsapp_chats 2019-2021"
        label = pdf_parts.file_label(part)
        base = "all_whatsapp_chats" + self._matching_in_name(query) + (f" {label}" if label else "")
        if fmt == "txt":
            result = self._write_txt(messages, output_dir, base, merged=True)
        elif fmt == "csv":
            result = self._write_csv(messages, output_dir, base, merged=True)
        elif fmt == "html":
            result = self._write_html(messages, output_dir, base, "",
                                      _WhatsAppHtmlMedia(self, backup), merged=True, progress=progress, query=query)
        else:
            result = self._write_html(messages, output_dir, base, "",
                                      _WhatsAppPrintMedia(self, backup, output_dir, beside), merged=True, progress=progress,
                                      query=query)
        return {"files": [result.pop("file")], **result}

    # ── text of one message ──────────────────────────────────────────────────

    def _body_text(self, msg) -> str:
        """What a message says, for TXT and CSV, without its reply or reactions."""
        text = msg.get("text") or ""
        event = msg.get("event_text") or ""
        msg_type = msg.get("message_type")
        if _is_system(msg):
            return event or "WhatsApp notice"
        if msg.get("attachments"):
            labels = " ".join(f"[{_media_label(msg, a, not a.get('available', True))}]" for a in msg["attachments"])
            return f"{text} {labels}" if text.strip() else labels
        if msg.get("location") or msg_type in ("shared_location", "live_location"):
            parts = [f"[{event or 'Location'}]", _coords(msg.get("location"))]
            if text.strip():
                parts.append(text)
            return " ".join(p for p in parts if p)
        if msg_type == "contact":
            return f"[Contact card: {_one_line(text)}]" if text.strip() else "[Contact card]"
        if event and text.strip():
            return f"[{event}] {text}"
        if text.strip():
            return text
        if event:
            return f"[{event}]"
        return "[No content]"

    def _line_text(self, msg) -> str:
        """The whole message for a TXT line: reply, what it says, reactions."""
        parts = []
        if msg.get("quoted"):
            parts.append(f"[Replying to {_quote_text(msg['quoted'])}]")
        parts.append(self._body_text(msg))
        reactions = _reactions_text(msg.get("reactions"))
        if reactions:
            parts.append(f"[Reactions: {reactions}]")
        return " ".join(parts)

    # ── writers ──────────────────────────────────────────────────────────────

    def _write_txt(self, messages, output_dir, base, merged=False):
        filepath = os.path.join(output_dir, self._unused_name(output_dir, base, ".txt"))
        with new_page(filepath, encoding="utf-8-sig") as f:  # named once whole
            for msg in newest_first(messages):
                date = self._readable_date(msg.get("date"))
                where = ""
                if merged:
                    direction = "in" if _is_system(msg) else ("to" if msg.get("is_from_me") else "from")
                    where = f"({direction} {msg['_conversation']}) "
                sender = "" if _is_system(msg) else f"{msg.get('sender') or 'Unknown member'}: "
                f.write(f"[{date}] {where}{sender}{self._line_text(msg)}\n")
        return {"file": filepath, "message_count": len(messages)}

    def _write_csv(self, messages, output_dir, base, merged=False):
        filepath = os.path.join(output_dir, self._unused_name(output_dir, base, ".csv"))
        with new_page(filepath, newline="", encoding="utf-8-sig") as f:  # named once whole
            writer = csv.writer(f)
            writer.writerow(_MERGED_CSV_HEADER if merged else _CSV_HEADER)
            for msg in newest_first(messages):
                row = [
                    self._csv_date(msg.get("date")),
                    msg.get("sender") or "",
                    _sender_phone(msg),
                    self._body_text(msg),
                    bool(msg.get("is_from_me")),
                    bool(msg.get("has_attachments")),
                    _TYPE_WORDS.get(msg.get("message_type"), "Other"),
                    _quote_text(msg.get("quoted")),
                    _reactions_text(msg.get("reactions")),
                ]
                if merged:
                    direction = "Notice" if _is_system(msg) else ("Sent" if msg.get("is_from_me") else "Received")
                    row[1:1] = [msg["_conversation"], direction]
                writer.writerow([_csv_cell(cell) for cell in row])
        return {"file": filepath, "message_count": len(messages)}

    def _days_and_times(self, messages):
        """[(msg, day heading or "", time)] for an HTML export, newest first (save_order.py)."""
        return with_days_newest_first(messages, lambda m: self._local_datetime(m.get("date")),
                                      lambda m: m.get("date") or "")

    def _bubble_html(self, msg, media) -> str:
        """Inner HTML of one message bubble."""
        esc = self._html_escape
        parts = []
        quoted = msg.get("quoted")
        if quoted:
            who = "You" if quoted.get("is_from_me") else (quoted.get("sender") or "Unknown member")
            snippet = (quoted.get("text") or "").strip() or _QUOTE_KINDS.get(quoted.get("message_type"), "Message")
            if len(snippet) > 300:
                snippet = snippet[:299].rstrip() + "…"
            parts.append(f'<div class="quote"><div class="quote-who">{esc(who)}</div>'
                         f'<div class="quote-text">{esc(snippet, preserve_newlines=True)}</div></div>')
        text = msg.get("text") or ""
        event = msg.get("event_text") or ""
        text_html = f'<div class="text">{esc(text, preserve_newlines=True)}</div>' if text.strip() else ""
        msg_type = msg.get("message_type")
        if msg.get("attachments"):
            parts += [media.render(a, msg) for a in msg["attachments"]]
            parts.append(text_html)
        elif msg.get("location") or msg_type in ("shared_location", "live_location"):
            location = msg.get("location") or {}
            parts.append(media.render_map(location))
            parts.append(f'<div class="event">{esc(event or "Location")}</div>')
            coords = _coords(location)
            if coords:
                parts.append(f'<div class="coords">{esc(coords)}</div>')
            parts.append(text_html)
        elif msg_type == "contact":
            label = f"Contact card: {_one_line(text)}" if text.strip() else "Contact card"
            parts.append(f'<div class="event">{esc(label)}</div>')
        else:
            if event:
                parts.append(f'<div class="event">{esc(event)}</div>')
            parts.append(text_html)
            if not event and not text.strip():
                parts.append('<div class="event">No content</div>')
        preview = msg.get("link_preview") or {}
        if preview.get("title") or preview.get("summary"):
            lines = [f'<div class="link-title">{esc(preview["title"])}</div>' if preview.get("title") else "",
                     f'<div class="link-summary">{esc(preview["summary"])}</div>' if preview.get("summary") else "",
                     f'<div class="link-url">{esc(preview["url"])}</div>' if preview.get("url") else ""]
            parts.append(f'<div class="link-preview">{"".join(lines)}</div>')
        reactions = _reactions_text(msg.get("reactions"))
        if reactions:
            parts.append(f'<div class="reactions">{esc(reactions)}</div>')
        return "".join(p for p in parts if p)

    def _write_html(self, messages, output_dir, base, display_name, media, merged=False, progress=None,
                    query=None):
        progress = progress or ChatSaveProgress()
        filepath = os.path.join(output_dir, self._unused_name(output_dir, base, ".html", getattr(media, "beside", None)))
        media.begin(filepath)
        esc = self._html_escape
        safe_name = html.escape(display_name) if display_name else ""
        if merged:
            title = heading = "WhatsApp chats"
        else:
            title = f"WhatsApp chat: {safe_name}" if safe_name else "WhatsApp chat"
            heading = safe_name
        with new_page(filepath, media) as f:
            f.write(f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>{title}</title>
<style>
{_WHATSAPP_CSS}{_ONLY_CSS}{_ATTACHMENT_CSS}{_WHATSAPP_PRINT_CSS}</style></head><body>
""")
            if heading:
                f.write(f'<h1 class="conv-title">{heading}</h1>\n')
            f.write(self._matching_line(query))
            for msg, day, when in progress.saving(self._days_and_times(messages)):
                if day:
                    f.write(f'<div class="day">{esc(day)}</div>\n')
                meta = esc(when)
                if merged:
                    direction = "in" if _is_system(msg) else ("to" if msg.get("is_from_me") else "from")
                    meta += f' <span class="conv-label">({direction} {esc(msg["_conversation"])})</span>'
                if msg.get("starred"):
                    meta += ' <span class="star" title="Starred">★</span>'
                f.write(f'<div class="meta">{meta}</div>\n')
                if _is_system(msg):
                    f.write(f'<div class="system">{esc(msg.get("event_text") or "WhatsApp notice")}</div>\n')
                    continue
                if not msg.get("is_from_me"):
                    f.write(f'<div class="sender">{esc(msg.get("sender") or "Unknown member")}</div>\n')
                css = "sent" if msg.get("is_from_me") else "received"
                f.write(f'<div class="msg {css}">{self._bubble_html(msg, media)}</div>\n')
            f.write(EXPORT_FOOTER_HTML)
            f.write("</body></html>")
        return {"file": filepath, "message_count": len(messages), **media.outcome()}


_WHATSAPP_CSS = """body { font-family: -apple-system, "Segoe UI", sans-serif; max-width: 640px; margin: 0 auto; padding: 20px; background: #efeae2; color: #111b21; }
.msg { margin: 6px 0; padding: 8px 12px; border-radius: 12px; max-width: 75%; clear: both; box-shadow: 0 1px 1px rgba(0,0,0,0.08); }
.sent { background: #d9fdd3; float: right; border-top-right-radius: 4px; }
.received { background: #ffffff; float: left; border-top-left-radius: 4px; }
.meta { font-size: 11px; color: #667781; clear: both; text-align: center; margin: 12px 0 4px; }
.day { font-size: 12px; font-weight: 600; color: #54656f; clear: both; text-align: center; margin: 0 0 4px; padding-top: 24px; }
.sender { font-size: 11px; color: #1f7a4d; font-weight: 600; margin-bottom: 2px; clear: both; }
.conv-title { font-size: 18px; color: #111b21; margin-bottom: 20px; text-align: center; }
.conv-label { font-size: 10px; color: #8696a0; font-style: italic; }
.system { clear: both; width: fit-content; max-width: 80%; margin: 4px auto 8px; padding: 5px 12px; border-radius: 8px; background: #fff3c4; color: #54656f; font-size: 12px; text-align: center; }
.quote { border-left: 3px solid #25d366; background: rgba(0,0,0,0.05); border-radius: 6px; padding: 4px 8px; margin-bottom: 6px; font-size: 13px; }
.quote-who { font-weight: 600; font-size: 12px; color: #1f7a4d; }
.quote-text { opacity: 0.85; }
.event { font-style: italic; opacity: 0.85; }
.coords { font-size: 12px; opacity: 0.8; }
.map { display: block; max-width: 100%; border-radius: 8px; margin-bottom: 4px; }
.reactions { font-size: 12px; margin-top: 4px; opacity: 0.85; }
.link-preview { margin-top: 6px; padding: 6px 8px; border-radius: 6px; background: rgba(0,0,0,0.05); font-size: 12px; }
.link-title { font-weight: 600; }
.link-url { opacity: 0.7; word-break: break-all; }
.star { color: #c99400; }
.msg img.sticker { max-width: 160px; max-height: 160px; border-radius: 0; }
"""

_WHATSAPP_PRINT_CSS = """@media print {
  body { background: #fff; }
  .msg { box-shadow: none; border: 1px solid #ddd; }
  .system { break-inside: avoid; }
}
"""


# ── Media in HTML and PDF exports ───────────────────────────────────────────

def _thumb_src(att: dict) -> str:
    return att.get("thumbnail_path") or ""


class _WhatsAppHtmlMedia(_HtmlAttachmentWriter):
    """Copies WhatsApp media beside an HTML export and shows it.

    Photos, GIFs and stickers show, videos and voice notes play (Opus voice
    notes included), documents link to their file. Media the backup doesn't
    have, or that can't be read or saved, gets a label saying which, over its
    thumbnail when the backup kept one.
    Files are named "wa<id>-<name>", so they never collide with Messages'
    "<id>-<name>" in the same folder.
    """

    @staticmethod
    def _file_name(att: dict) -> str:
        return "wa" + _HtmlAttachmentWriter._file_name(att)

    def _copy_extra(self, key: str, rel: str, counts: bool = True) -> Optional[str]:
        """Copy a thumbnail or map preview (JPEG whatever its extension) once; its file name, or None.

        ``counts``: failing to is one of the save's failed files; not for the
        thumbnail of a file that is counted as failed itself.
        """
        if key in self._written:
            return self._written[key]
        name = None
        try:
            # The library gives these paths only for files the backup lists
            src = self._extractor._file_to_save(self._backup, rel, True)
            if src:
                self._put(src, f"{key}.jpg")
                name = f"{key}.jpg"
        except FileNotSaved as e:
            self._failed(key, e, counts)
        self._written[key] = name
        return name

    def render(self, att: dict, msg: dict) -> str:
        esc = MessageExtractor._html_escape
        available = att.get("available", True)
        name = self._copy(att) if available else None
        # Counted as the main page does (missing_data.py): nobody can get view-once media back
        if not available and msg.get("message_type") not in ("sticker", "view_once"):
            self.files_missing += 1
        if name is None:
            # Not in the backup, or listed in it but it couldn't be read or copied.
            label = esc(_media_label(msg, att, missing=not available, unreadable=available,
                                     problem=self._problems.get(_att_key(att))))
            thumb_key = f"wa{_id_part(att.get('attachment_id'))}-thumb"
            thumb = (self._copy_extra(thumb_key, _thumb_src(att), counts=not available)
                     if _thumb_src(att) else None)
            if thumb:
                src = self._href(thumb)
                return f'<img src="{src}" alt="{label}"><div class="attachment-label">{label}</div>'
            html_label = f'<div class="attachment-label">{label}</div>'
            if not available and thumb_key in self._problems:  # the small picture was all the backup had
                html_label += f'<div class="attachment-label">{esc(f"Preview {self._problems[thumb_key]}")}</div>'
            return html_label

        href = self._href(name)
        title = esc(_visible(att.get("transfer_name") or "") or name)
        mime = (att.get("mime_type") or "").lower()
        ext = self._ext(att)
        sticker = ' class="sticker"' if msg.get("message_type") == "sticker" else ""

        if _PrintAttachmentWriter._is_image(att):
            if ext in _BROWSER_IMAGE_EXTENSIONS:
                return f'<a href="{href}"><img{sticker} src="{href}" alt="{title}" loading="lazy"></a>'
            preview = self._preview(att, name)
            if preview:
                src = self._href(preview)
                return f'<a href="{src}"><img{sticker} src="{src}" alt="{title}" loading="lazy"></a>'
            return (f'<div class="attachment-label"><a href="{href}">{esc(_media_label(msg, att, False))}</a></div>'
                    + self._preview_note(att))

        if mime.startswith("video/") or ext in _VIDEO_EXTENSIONS:
            return (f'<video controls preload="metadata" src="{href}#t=0.001" title="{title}"></video>'
                    f'<div class="attachment-link"><a href="{href}">{title}</a></div>')

        if mime.startswith("audio/") and ext in _PLAYABLE_AUDIO:
            return (f'<audio controls preload="none" src="{href}" title="{title}"></audio>'
                    f'<div class="attachment-link"><a href="{href}">{title}</a></div>')

        return f'<div class="attachment-label"><a href="{href}">{esc(_media_label(msg, att, False))}</a></div>'

    def render_map(self, location: dict) -> str:
        rel = (location or {}).get("thumbnail_path")
        if not rel:
            return ""
        key = f"wamap{_id_part(location.get('attachment_id'))}"
        name = self._copy_extra(key, rel)
        if not name:
            problem = self._problems.get(key)
            if problem:
                return f'<div class="attachment-label">{MessageExtractor._html_escape(f"Map {problem}")}</div>'
            return ""
        return f'<img class="map" src="{self._href(name)}" alt="Map">'


class _WhatsAppPrintMedia(_PrintAttachmentWriter):
    """Writes WhatsApp photos (and stills for videos and maps) as JPEG next to the PDF's HTML.

    Everything else gets a label, "not in this backup" when the backup lacks
    it, and a copy beside the PDF as in Messages. Files are named "wa<id>.jpg", "wa<id>-thumb.jpg" and "wamap<id>.jpg".
    """

    @staticmethod
    def _copier(extractor, backup) -> _HtmlAttachmentWriter:
        return _WhatsAppHtmlMedia(extractor, backup)

    def _jpeg(self, key: str, rel: str) -> Optional[str]:
        """``attachments/<key>.jpg`` from a media file, written once; None if it can't be."""
        if key in self._written:
            return self._written[key]
        out = None
        name = f"{key}.jpg"
        dest = os.path.join(self._dir, name)
        if os.path.exists(dest):
            out = f"{self.SUBDIR}/{name}"
        else:
            try:
                src = self._extractor._file_to_save(self._backup, rel, True) if rel else None
                if src and self._draw(src, dest):
                    out = f"{self.SUBDIR}/{name}"
                    self.images_written += 1
            except FileNotSaved as e:
                self._problems[key] = e.problem
                log_failure(f"{key} isn't in the PDF", e)
        if out is None:
            self.images_missing += 1
        self._written[key] = out
        return out

    def render(self, att: dict, msg: dict) -> str:
        esc = MessageExtractor._html_escape
        key = f"wa{_id_part(att.get('attachment_id'))}"
        available = att.get("available", True)
        mime = (att.get("mime_type") or "").lower()
        is_video = mime.startswith("video/") or (att.get("filename") or "").lower().endswith(_VIDEO_EXTENSIONS)
        image = self._is_image(att)
        picture = self._jpeg(key, att.get("filename") or "") if image and available else None
        name = self._copy_beside(att, msg.get("date")) if self._every or (available and not picture) else None
        if picture:
            css = ' class="sticker"' if msg.get("message_type") == "sticker" else ""
            return f'<img{css} src="{esc(picture)}" alt="{esc(_visible(att.get("transfer_name") or "") or "Photo")}">'
        problem = None
        if available and not name and (self._files or (image and msg.get("message_type") != "document")):
            # In the backup, but it couldn't be read, converted or copied. With nowhere to copy it, a document
            # that happens to be a picture (a camera's RAW file) keeps the label every other document gets.
            problem = self._problem(att, key) or CANT_READ
            self._failed_files.add(key)
        elif not available and (image or (self._files and msg.get("message_type") != "view_once")):
            self._missing_files.add(key)
        still = None
        if (image or is_video) and _thumb_src(att):
            still = self._jpeg(f"{key}-thumb", _thumb_src(att))
        label = f'<div class="attachment-label">{esc(_media_label(msg, att, missing=not available, problem=problem))}</div>'
        if name:
            label += self._saved_as(name)
        return f'<img src="{esc(still)}" alt="">{label}' if still else label

    def render_map(self, location: dict) -> str:
        rel = (location or {}).get("thumbnail_path")
        if not rel:
            return ""
        out = self._jpeg(f"wamap{_id_part(location.get('attachment_id'))}", rel)
        return f'<img class="map" src="{MessageExtractor._html_escape(out)}" alt="Map">' if out else ""

