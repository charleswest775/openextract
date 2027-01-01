"""
Message extraction adapter.

Delegates raw extraction (list_conversations, get_messages, search_messages)
to ``ios_backup_core.extractors.messages.MessageExtractor``. Keeps the
openextract-only behaviour:

  * ``get_attachment(backup, attachment_id, thumbnail, as_file)`` — the
    library lists each message's attachments but doesn't hand over a file.
    The app wants the bytes (base64; HEIC and TIFF photos as JPEG), a small
    JPEG thumbnail of a picture, or a copy named with its real extension to
    open or play (as_file), the way WhatsApp's media comes (whatsapp.py); the
    shared part is attachment_files.py. get_messages adds to each attachment
    whether its file is in the backup (``available``), its ``uti`` and
    ``is_sticker``.
  * ``export_conversation`` / ``export_conversations`` (txt, csv, html with
    its attachments in a folder beside it, and ``pdf_source``, the print-ready
    HTML with images that Electron turns into a PDF) — file export is out of
    scope for the library.

Re-exports the utility constants/functions that the rest of the openextract
sidecar imports from this module:

    APPLE_EPOCH, NANOSECOND_THRESHOLD,
    apple_date_to_iso, iso_to_apple_date, parse_attributed_body
"""

import base64
import csv
import html
import io
import os
import re
import sqlite3
import sys
import threading
import uuid
import unicodedata
from datetime import datetime
from typing import NamedTuple, Optional
from urllib.parse import quote

from ios_backup_core.db import is_io_error, is_listed, reopens_after_io_error
from ios_backup_core.extractors.messages import MessageExtractor as _CoreMessageExtractor
from ios_backup_core.text import parse_attributed_body  # noqa: F401  (re-export)
from ios_backup_core.timestamps import (
    APPLE_EPOCH,           # noqa: F401  (re-export)
    NANOSECOND_THRESHOLD,  # noqa: F401  (re-export)
    apple_to_iso as apple_date_to_iso,
    iso_to_apple as iso_to_apple_date,
)

from local_dates import (
    MONTHS as _MONTHS,
    csv_date,
    format_day,
    format_time,
    local_datetime,
    readable_date,
)
import message_counts
import search_text
import pdf_parts
from export_progress import ChatSaveProgress
from save_order import newest_first, with_days_newest_first
from save_files import (
    CANT_READ,
    NO_ROOM,
    NO_ROOM_FOR_PDF,
    TOO_SLOW,
    FileNotSaved,
    SaveStopped,
    copy_whole,
    log_failure,
    make_folder,
    new_page,
    remove,
    write_error,
    write_whole,
)

__all__ = [
    "MessageExtractor",
    "apple_date_to_iso",
    "iso_to_apple_date",
    "parse_attributed_body",
    "APPLE_EPOCH",
    "NANOSECOND_THRESHOLD",
]

# One small grey line at the end of HTML and PDF exports. To remove it, make
# this an empty string; nothing else depends on it.
EXPORT_FOOTER_HTML = (
    '<footer style="clear: both; padding-top: 32px; text-align: center; '
    'font-size: 10px; color: #999;">Made with OpenExtract, free at '
    '<a href="https://www.openextract.app" style="color: inherit;">openextract.app</a>'
    '</footer>\n'
)

# Longest side, in pixels, of images written for a PDF export. Big enough to
# look sharp on a printed page, small enough that a long thread stays a
# reasonable file size.
PDF_IMAGE_MAX_PX = 1600

# Longest side of the JPEG copy an HTML export writes for a photo browsers
# can't show (HEIC, TIFF). The original is saved beside it.
HTML_PREVIEW_MAX_PX = 2048

# Styles for images, players and attachment labels inside bubbles, plus page
# breaks for the PDF.
_ATTACHMENT_CSS = """.msg img { display: block; max-width: 100%; max-height: 420px; border-radius: 12px; margin: 2px 0; }
.msg video { display: block; max-width: 100%; max-height: 420px; border-radius: 12px; margin: 2px 0; background: #000; }
.msg audio { display: block; width: 260px; max-width: 100%; margin: 2px 0; }
.msg a { color: inherit; }
.msg .text { margin-top: 6px; }
.attachment-label { font-style: italic; opacity: 0.85; }
.attachment-link { font-size: 12px; opacity: 0.85; }
.attachment-label, .attachment-link { overflow-wrap: anywhere; }
@media print {
  body { background: #fff; max-width: none; }
  .msg { float: none; width: fit-content; break-inside: avoid; }
  .msg img { max-height: 360px; }
  .sent { margin-left: auto; }
  .received { margin-right: auto; }
  .day, .meta, .sender { break-after: avoid; }
}
"""

# The line under the title of a page with only the messages a search found.
_ONLY_CSS = """.only { font-size: 13px; color: #555; }
.conv-title + .only { text-align: center; margin: -12px 0 20px; }
"""

# What can't go in an export's file name: characters Windows refuses (macOS
# only refuses "/" and ":"), control characters, and the invisible marks that
# reverse the direction of text, which can disguise a name.
_FILE_NAME_UNSAFE = r'[<>:"/\\|?*\x00-\x1f\x7f‪-‮⁦-⁩]'

# Names Windows keeps for devices, with or without an extension ("CON.txt").
_WINDOWS_DEVICE_NAMES = {"CON", "PRN", "AUX", "NUL",
                         *(f"COM{n}" for n in range(1, 10)), *(f"LPT{n}" for n in range(1, 10))}

# Longest conversation name kept in a file name, so the whole path stays well
# inside Windows' 260-character limit.
_FILE_NAME_MAX_NAME = 60
# And of what was searched for, in the name of a file with only what it found.
_FILE_NAME_MAX_QUERY = 40

# What exports write for a message with no text and no attachment file. The
# engine says what happened in event_text for a group change, an unsent
# message or a FaceTime call ("Karin added Theo to the conversation"); other
# such messages get a label by message_type. Anything else is a
# "Conversation update": the engine calls rows it can't name "system" (and
# some "location"), so a more specific label wouldn't be true. The thread
# view (src/lib/messageEvents.ts) uses the same words.
_EVENT_LABELS = {
    "location_started_by_me": "You started sharing your location",
    "location_stopped_by_me": "You stopped sharing your location",
    "location_started_by_them": "Started sharing their location",
    "location_stopped_by_them": "Stopped sharing their location",
    "audio": "Audio message not in this backup",
    "attachment": "Attachment",
    "link": "Link",
    "payment": "Apple Pay payment",
    "digital_touch": "Digital Touch message",
    "handwriting": "Handwritten message",
    "fitness": "Fitness activity",
    "game": "Game message",
    "app": "Message from an iMessage app",
}
_EVENT_FALLBACK = "Conversation update"

# Extensions we try to render as images when sms.db has no mime type.
_IMAGE_EXTENSIONS = (
    ".jpg", ".jpeg", ".png", ".gif", ".heic", ".heif", ".webp", ".bmp", ".tif", ".tiff",
)

# Images every browser shows as they are; other photos get a JPEG copy.
_BROWSER_IMAGE_EXTENSIONS = (".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp")

# Videos, for an old backup whose sms.db has no mime type.
_VIDEO_EXTENSIONS = (".mov", ".mp4", ".m4v")

# Audio most browsers play. iMessage voice messages (.caf) and old .amr ones
# only get a link, which opens them in another app.
_BROWSER_AUDIO_EXTENSIONS = (".mp3", ".m4a", ".aac", ".wav")

# The folder of files beside a web page: "Mom.html" and "Mom_attachments".
ATTACHMENTS_SUFFIX = "_attachments"

# What get_attachment says when there's nothing to give. Matched by the app
# and the contract tests, so they keep their words.
ATTACHMENT_NOT_FOUND = "Attachment not found"  # no attachment has that id
SMS_DB_NOT_FOUND = "sms.db not found"

# What list_conversations says of an sms.db that's in the backup and can't be read
MESSAGES_UNREADABLE = "Messages are in this backup but could not be read. The backup may be incomplete or damaged."

# How sms.db names an attachment's file: "~/Library/SMS/Attachments/ab/12/<GUID>/IMG_1234.jpeg",
# and in some backups by its full path on the iPhone. The backup lists it
# without either start, in MediaDomain (older ones sometimes in HomeDomain).
_ATTACHMENT_PATH_PREFIXES = ("~/", "/private/var/mobile/", "/var/mobile/")
_ATTACHMENT_DOMAINS = ("MediaDomain", "HomeDomain")

# Ids or paths per IN (...) query: well inside SQLite's limit on parameters,
# which is 999 in builds before 3.32.
_IN_CHUNK = 500

_heif_registered = False

# Longest one picture may take to open and turn into a JPEG. A photo takes well under a
# second. One the converter gets stuck on (a damaged file, a kind it can't handle, a drive
# that stops answering) held a whole save, with no progress for the app to see, until the
# app gave up on it an hour later (OE-351). Now it gets a label in its place
# ("[Image couldn't be opened in time: IMG_1.HEIC]") and the save goes on.
_CONVERT_TIMEOUT_S = 60.0
# Pictures still opening past their time, each in a thread that can't be stopped. Once this
# many are, no more are tried until one finishes: whatever jammed them would most likely jam
# the next ones too, and each keeps memory (and maybe a processor) busy until the engine quits.
_MAX_STUCK = 3
_stuck: list = []
# Pictures that took too long once, so a save doesn't wait for them again
_too_slow: set = set()


def _save_as_jpeg(src_path: str, dest_path: str, max_px: int) -> bool:
    """Write an image (HEIC included) as an upright JPEG no bigger than
    ``max_px`` on its longest side. Returns False, leaving nothing behind,
    if the image can't be read. Raises FileNotSaved(TOO_SLOW), leaving
    nothing behind, if reading it takes too long (_in_time). Raises if the
    JPEG can't be written, as save_files.write_whole does."""
    global _heif_registered
    try:
        from PIL import Image, ImageOps
    except ImportError:
        return False
    if not _heif_registered:
        try:
            import pillow_heif
            pillow_heif.register_heif_opener()
        except Exception:
            pass
        _heif_registered = True

    def convert() -> Optional[bytes]:
        try:
            with Image.open(src_path) as opened:
                img = ImageOps.exif_transpose(opened)
                img.thumbnail((max_px, max_px))
                if img.mode not in ("RGB", "L"):
                    rgba = img.convert("RGBA")
                    flat = Image.new("RGB", rgba.size, (255, 255, 255))
                    flat.paste(rgba, mask=rgba.getchannel("A"))
                    img = flat
                # In memory first: Pillow raises OSError both for a damaged picture and for a full disk
                jpeg = io.BytesIO()
                img.save(jpeg, "JPEG", quality=85)
                return jpeg.getvalue()
        except Exception:
            return None

    jpeg = _in_time(convert, src_path)
    if jpeg is None:
        return False
    write_whole(dest_path, jpeg)
    return True


def _in_time(convert, key: str):
    """``convert()``'s answer, waited for _CONVERT_TIMEOUT_S at most.

    It runs in a thread of its own, the only way to stop waiting for a
    converter stuck in Pillow's or libheif's code, or on a drive that doesn't
    answer. Past its time, it raises FileNotSaved(TOO_SLOW); the thread goes
    on by itself and its answer is dropped. It raises the same at once, without
    trying, for a picture (``key``) that took too long before, and while
    _MAX_STUCK others are still going.
    """
    _stuck[:] = [t for t in _stuck if t.is_alive()]
    if key in _too_slow or len(_stuck) >= _MAX_STUCK:
        raise FileNotSaved(TOO_SLOW)
    answer: list = []
    worker = threading.Thread(target=lambda: answer.append(convert()), name="open-picture", daemon=True)
    worker.start()
    worker.join(_CONVERT_TIMEOUT_S)
    if worker.is_alive():
        _stuck.append(worker)
        _too_slow.add(key)
        # Without the path: it has names in it, and this log goes into reports
        print(f"[save] a picture took over {_CONVERT_TIMEOUT_S:g} s to open, so the save went on without waiting"
              f" ({len(_stuck)} still opening)", file=sys.stderr, flush=True)
        raise FileNotSaved(TOO_SLOW)
    return answer[0] if answer else None


def _relative_attachment_path(sms_filename) -> str:
    """Where the backup lists an attachment: sms.db's file name without "~/" or "/private/var/mobile/"; "" if none."""
    if not isinstance(sms_filename, str):
        return ""
    for prefix in _ATTACHMENT_PATH_PREFIXES:
        if sms_filename.startswith(prefix):
            return sms_filename[len(prefix):]
    return sms_filename


def _attachment_rowid(value) -> Optional[int]:
    """An attachment id as sms.db's ROWID: the app sends a number; None for anything that can't be one."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().isascii() and value.strip().isdigit():
        return int(value)
    return None


def _nothing_known(att: dict) -> bool:
    """No type and no name: a photo or file whose record iOS removed, keeping the
    message. ios-backup-core lists each one with no id and available False, so
    it's an "Attachment not in this backup" in every save, as on screen
    (src/lib/whatsapp.ts nothingKnown)."""
    return not (att.get("mime_type") or _visible(att.get("transfer_name") or "").strip()
                or _visible(att.get("filename") or "").strip())


def _att_key(att: dict):
    """What a save's writer remembers an attachment by: its id, or the attachment itself without one."""
    att_id = att.get("attachment_id")
    return att_id if isinstance(att_id, int) else ("object", id(att))


def _chunks(items: list, size: int = _IN_CHUNK):
    for start in range(0, len(items), size):
        yield items[start:start + size]


def _manifest_rows(backup, paths: list) -> Optional[list]:
    """(relativePath, domain, fileID) of each file the backup lists at one of ``paths``; None if its list can't be read.

    An encrypted backup's list is read through its decrypted copy, an
    unencrypted one's straight from Manifest.db (or what ios-backup-core
    built from an iOS 9 Manifest.mbdb). The domain is checked by the caller:
    the query goes by relativePath alone, which Manifest.db indexes.
    """
    rows: list = []

    def run(execute) -> None:
        for chunk in _chunks(paths):
            marks = ",".join("?" * len(chunk))
            rows.extend(execute(f"SELECT relativePath, domain, fileID FROM Files WHERE relativePath IN ({marks})",
                                chunk))

    if getattr(backup, "encrypted", False):
        decrypted = getattr(backup, "_decrypted_backup", None)
        if decrypted is None:
            return None
        with decrypted.manifest_db_cursor() as cur:
            run(lambda sql, args: cur.execute(sql, args).fetchall())
        return rows
    get_conn = getattr(backup, "_get_manifest_conn", None)  # kept open while the backup is
    conn = get_conn() if callable(get_conn) else None
    if conn is None:
        return None
    run(lambda sql, args: conn.execute(sql, args).fetchall())
    return rows


def _files_in_backup(backup, relative_paths) -> Optional[set]:
    """Which of these attachment paths the backup has; None when its list of files can't be read.

    A file counts when the backup lists it in MediaDomain or HomeDomain and
    its folder holds it: a backup copied only partway lists files it hasn't
    got (OE-102). A folder that can't be looked in counts as holding it
    (OpenBackup.may_hold). One query for the lot, so a page of messages costs one look
    at the list however many attachments it has.
    """
    paths = sorted({p for p in relative_paths if p})
    if not paths:
        return set()
    rows = _manifest_rows(backup, paths)
    if rows is None:
        return None
    locate = getattr(backup, "locate_file", None)
    may_hold = getattr(backup, "may_hold", None)
    present: set = set()
    for rel, domain, file_id in rows:
        if rel in present or domain not in _ATTACHMENT_DOMAINS:
            continue
        if callable(locate):
            if not (isinstance(file_id, str) and file_id):
                continue
            if not locate(file_id) and not (callable(may_hold) and may_hold(file_id)):
                continue
        present.add(rel)
    return present


def _without_lone_surrogates(text):
    """A conversation name with half an emoji in it (a lone surrogate, which
    JSON.stringify sends as "\\ud83c") can't be written as UTF-8, so the export
    failed. Show that half as "�" instead."""
    if not isinstance(text, str):
        return text
    return "".join("�" if "\ud800" <= ch <= "\udfff" else ch for ch in text)



def _sender_address(msg) -> str:
    """The number or email a message came from, for a CSV: the other
    person's, or this phone's own for one I sent ("" when the backup
    doesn't say which of my addresses sent it)."""
    return msg.get("sender_handle") or ""


def _csv_row_writer(f):
    """Writes CSV rows whose cells a spreadsheet won't run as formulas: anyone
    can text "=HYPERLINK(...)", and a number like "+15035550107" would become
    15035550107 (record_document.csv_cell, as the other saves write them)."""
    from record_document import csv_cell  # record_document imports this module
    writer = csv.writer(f)
    return lambda row: writer.writerow([csv_cell(cell) for cell in row])


def _visible(text: str) -> str:
    """A sent file's name without invisible format characters, for saving and showing it.

    A direction mark makes "Invoice<RLO>fdp.exe" read as "Invoiceexe.pdf", a
    program posing as a document. The same rule as app_copies.visible, which
    imports this module, so it can't be imported from there.
    """
    return "".join(ch for ch in (text or "") if unicodedata.category(ch) not in ("Cf", "Zl", "Zp"))

def _counts_as_message(written) -> bool:
    """Whether a (message, day, time) being written is a message, and not a reaction."""
    return not written[0].get("is_reaction")


class PdfFolder(NamedTuple):
    """Where the files a PDF can't show go: "Mom_attachments" in ``folder``, the folder "Mom.pdf" goes in.

    The PDF is printed after the engine is done (electron/pdfExport.ts), so until it's
    there the folder's name has ``unfinished`` on its end: a save that's cut short
    never leaves some of a chat's recordings in a folder that looks like all of them.
    """

    folder: str
    unfinished: str = ""


class MessageExtractor:
    """Adapter wrapping the ios-backup-core MessageExtractor.

    Forwards list_conversations and get_messages directly to the inner
    extractor; search_messages asks it for the texts and goes by the app's
    own rules (search_text.py). Keeps openextract's get_attachment and export
    methods (txt/csv/html, separate/merged) inline because the library does
    not provide them.
    """

    # Time zone exports show times in. None is the computer's own, as the
    # app uses; tests set a fixed one.
    local_tz = None

    def __init__(self):
        self._inner = _CoreMessageExtractor()
        # Imported here: app_copies imports this module.
        from app_copies import AppCopies
        from attachment_files import ThumbnailCache
        # Copies for other apps (as_file). Made as the engine starts, which is
        # when the copies an earlier engine left behind are removed.
        self._copies = AppCopies("messages")
        self._thumbnails = ThumbnailCache()
        self._counts: dict = {}  # sms.db's path -> its MessageCounts

    def close_databases(self) -> None:
        """
        Let go of the sms.db files read so far, which the library otherwise keeps open until the
        engine stops. Windows won't move a folder with a file open in it, and on a Mac the open
        file follows the folder into the Trash and would be shown as whatever backup is next at
        that path. The next call opens what it needs again.
        """
        self._inner.close()
        self._counts.clear()

    # The name reopens_after_io_error calls.
    close = close_databases

    # ── Delegated raw-extraction methods ─────────────────────────────────────

    def list_conversations(self, backup, contacts: dict) -> dict:
        """The library's list, with ``message_count`` the messages alone (message_counts.py).

        ``row_count`` is the library's own count, every row a conversation pages through: what
        reading all of it, or how far along that is, goes by.
        """
        # No sms.db (a backup that stopped early, or one of a device that never
        # had Messages) means no conversations: a calm empty, like Voicemail's,
        # not a read error with a Report button. The library says "sms.db not
        # found" as an error, so ask it where sms.db is rather than read that.
        # One that's listed and can't be read is an error, in plain words.
        unreadable = {"conversations": [], "error": MESSAGES_UNREADABLE}
        if not self._inner._get_sms_db(backup):
            return unreadable if is_listed(backup, self._inner.SMS_DB_PATH) else {"conversations": [], "empty_reason": "not_in_backup"}
        try:
            result = self._inner.list_conversations(backup, contacts)
            for conv in result.get("conversations") or []:
                conv["row_count"] = conv["message_count"]
                conv["message_count"] = self._messages_in(backup, conv["chat_id"])
            return result
        except sqlite3.Error as e:
            if is_io_error(e):
                raise  # the drive's trouble, which can pass: main.py has words for it
            print(f"[messages] could not read sms.db: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
            return unreadable

    @reopens_after_io_error  # it counts on the library's connection
    def _messages_in(self, backup, chat_id: int, date_from: Optional[str] = None,
                     date_to: Optional[str] = None) -> int:
        """How many messages a conversation has, in the dates given (message_counts.py)."""
        db_path = self._inner._get_sms_db(backup)
        conn = self._inner._get_conn(db_path, backup)
        if db_path not in self._counts:
            self._counts[db_path] = message_counts.MessageCounts(conn)
        return self._counts[db_path].in_chat(conn, chat_id, date_from, date_to)

    def get_messages(self, backup, chat_id: int, contacts: dict,
                     offset: int = 0, limit: int = 100,
                     date_from: Optional[str] = None,
                     date_to: Optional[str] = None) -> dict:
        """The library's page, with ``message_total``: how many messages there are to show.

        ``total`` counts every row, reactions too, as the offsets do: page by it, and show
        ``message_total``.
        """
        result = self._inner.get_messages(
            backup, chat_id, contacts, offset, limit,
            date_from=date_from, date_to=date_to,
        )
        if "total" in result:
            result["message_total"] = self._messages_in(backup, chat_id, date_from, date_to)
        self._describe_attachments(backup, result.get("messages") or [])
        return result

    def search_messages(self, backup, query: str, contacts: dict,
                        chat_id: Optional[int] = None,
                        date_from: Optional[str] = None,
                        date_to: Optional[str] = None,
                        limit: int = 500) -> dict:
        """The messages whose text has what ``query`` asks for, oldest first, by the app's rules (search_text.py)."""
        # The library's own search only finds a text as written. "" is in all of them, and a LIMIT of -1 is none.
        every = self._inner.search_messages(
            backup, "", contacts, chat_id, date_from=date_from, date_to=date_to, limit=-1,
        )
        finds = search_text.finder(query)
        return {**every, "query": query, "results": [m for m in every["results"] if finds(m["text"])][:limit]}

    # ── openextract-only: where one message sits in its conversation ─────────

    def get_message_offset(self, backup, chat_id: int, message_id: int) -> dict:
        """How many of a conversation's messages come before this one: ``{"offset", "found"}``.

        get_messages pages from the newest message down, by date (the library
        keeps the order, so this counts in it too), so this is the offset of
        the page that starts at the message. The UI uses it to open a long
        conversation at a message a search found.
        """
        return self._inner.get_message_offset(backup, chat_id, message_id)

    # ── openextract-only: what a page's attachments are ──────────────────────

    def _describe_attachments(self, backup, messages: list) -> None:
        """Add ``available``, ``uti`` and ``is_sticker`` to each attachment on a page of messages.

        ``available``: whether the backup has the file (see _files_in_backup),
        so the app can say a photo isn't in the backup without asking for it.
        One look at the backup's list of files for the whole page. True for
        every file when that list can't be read; get_attachment then says.
        ``uti``: Apple's name for the type ("public.jpeg",
        "com.apple.coreaudio-format"), or None. ``is_sticker``: False when
        sms.db doesn't say. Never fails the page: anything that can't be read
        is left at those defaults.
        """
        attachments = [a for m in messages for a in (m.get("attachments") or []) if isinstance(a, dict)]
        if not attachments:
            return
        try:
            details = self._attachment_details(backup, [a.get("attachment_id") for a in attachments])
        except Exception as e:  # noqa: BLE001  extras: the page must still come back
            print(f"[messages] couldn't read attachment types: {e}", file=sys.stderr, flush=True)
            details = {}
        try:
            present = _files_in_backup(backup, (_relative_attachment_path(a.get("filename")) for a in attachments))
        except Exception as e:  # noqa: BLE001
            print(f"[messages] couldn't look attachments up in the backup's list of files: {e}",
                  file=sys.stderr, flush=True)
            present = None
        for att in attachments:
            rel = _relative_attachment_path(att.get("filename"))
            att["available"] = bool(rel) and (present is None or rel in present)
            att["uti"], att["is_sticker"] = details.get(att.get("attachment_id"), (None, False))

    def _attachment_details(self, backup, ids: list) -> dict:
        """{attachment id: (uti, is_sticker)} from sms.db, in one query per _IN_CHUNK ids."""
        ids = sorted({i for i in ids if isinstance(i, int) and not isinstance(i, bool)})
        db_path = self._inner._get_sms_db(backup) if ids else None
        if not db_path:
            return {}
        conn = self._inner._get_conn(db_path, backup)
        columns = {row[1] for row in conn.execute("PRAGMA table_info(attachment)")}
        uti = "uti" if "uti" in columns else "NULL"
        sticker = "is_sticker" if "is_sticker" in columns else "0"
        details = {}
        for chunk in _chunks(ids):
            marks = ",".join("?" * len(chunk))
            for row in conn.execute(f"SELECT ROWID, {uti}, {sticker} FROM attachment WHERE ROWID IN ({marks})", chunk):
                details[row[0]] = (row[1] if isinstance(row[1], str) and row[1] else None, bool(row[2]))
        return details

    # ── openextract-only: one attachment's file ──────────────────────────────

    @reopens_after_io_error  # it reads sms.db on the library's connection (_attachment_row)
    def get_attachment(self, backup, attachment_id, thumbnail: bool = False, as_file: bool = False,
                       on_progress=None) -> dict:
        """One attachment for the app, the way WhatsApp's media comes (whatsapp.py).

        Default: ``{data (base64), mime_type, filename, size}``. The file is
        sent byte for byte, except a HEIC, HEIF or TIFF photo, which comes as
        an upright JPEG. Over attachment_files.MAX_INLINE_BYTES (after that):
        ``{too_large: True, mime_type, filename, size}`` with no data.

        ``thumbnail``: a picture as a small upright JPEG, ``{data, mime_type:
        "image/jpeg", filename, size, width, height}``, where width and height
        are the whole picture's as it is shown. Kept in memory for the next
        ask. Anything else, or a picture that can't be read, is
        ``{no_thumbnail: True, mime_type, filename, size}``: not a failure.

        ``as_file`` (which wins over ``thumbnail``): ``{path, mime_type,
        filename, size, openable}``, a copy under its own name in this engine's
        folder of copies (app_copies.py), for another app to open or the app to
        play. Always a copy, even of an encrypted backup's decrypted file, so
        the app finds every such file in one place. ``openable`` is True only
        for a photo, video, audio file or document. ``on_progress(bytes copied,
        bytes in all)`` is called while a big copy is made.

        ``filename`` is the name it was sent with, ``size`` the file's bytes.
        An id no attachment has is ``{error: "Attachment not found"}``; a file
        the backup hasn't got (never downloaded, or left out of it) is
        ``{error, empty_reason: "not_in_backup"}``; a backup without sms.db is
        ``{error: "sms.db not found"}``.
        """
        import attachment_files as files  # here, not at the top: see attachment_files

        thumbnail, as_file = bool(thumbnail), bool(as_file)
        rowid = _attachment_rowid(attachment_id)
        cache_key = (getattr(backup, "udid", ""), getattr(backup, "backup_dir", ""), rowid)
        if thumbnail and not as_file and rowid is not None:
            cached = self._thumbnails.get(cache_key)
            if cached is not None:
                return cached

        db_path = self._inner._get_sms_db(backup)
        if not db_path:
            return {"error": SMS_DB_NOT_FOUND}
        row = self._attachment_row(db_path, backup, rowid) if rowid is not None else None
        if row is None:
            return {"error": ATTACHMENT_NOT_FOUND}
        sms_filename = row["filename"] or ""
        name = row["transfer_name"] or os.path.basename(sms_filename)
        mime = (files.clean_mime(row["mime_type"]) or files.mime_for(name) or files.mime_for(sms_filename)
                or "application/octet-stream")

        if thumbnail and not as_file and not files.is_picture(mime, name):
            # Nothing to draw. Said without reading the file, which an encrypted
            # backup would first decrypt whole (a long video) only for this.
            return {"no_thumbnail": True, "mime_type": mime, "filename": name, "size": row["total_bytes"]}

        path = self._attachment_file_path(backup, sms_filename)
        try:
            size = os.path.getsize(path) if path else None
        except OSError:
            size = None
        if size is None:
            return files.not_in_backup()

        if as_file:
            return self._copy_for_app(backup, rowid, path, mime, name, size, on_progress)
        if thumbnail:
            made = files.thumbnail(path)
            if made is None:
                return {"no_thumbnail": True, "mime_type": mime, "filename": name, "size": size}
            jpeg, width, height = made
            result = {"data": base64.b64encode(jpeg).decode("ascii"), "mime_type": "image/jpeg",
                      "filename": name, "size": size, "width": width, "height": height}
            self._thumbnails.put(cache_key, result)
            return result
        return files.inline_answer(path, mime, name, size, log_label="messages")

    def _attachment_row(self, db_path: str, backup, rowid: int):
        """sms.db's row for an attachment (filename, mime_type, transfer_name, total_bytes), or None."""
        conn = self._inner._get_conn(db_path, backup)
        schema = self._inner._schema(db_path, conn)
        # Older sms.db files have neither transfer_name nor total_bytes.
        transfer_name = "transfer_name" if schema.get("has_transfer_name") else "NULL"
        total_bytes = "total_bytes" if schema.get("has_total_bytes") else "NULL"
        return conn.execute(
            f"SELECT filename, mime_type, {transfer_name} AS transfer_name, {total_bytes} AS total_bytes "
            "FROM attachment WHERE ROWID = ?",
            (rowid,),
        ).fetchone()

    def _copy_for_app(self, backup, rowid: int, src: str, mime: str, name: str, size: int, on_progress) -> dict:
        import attachment_files as files

        file_name = files.name_for_app(name, mime, "Attachment")
        # A folder per backup and attachment: ids collide between backups.
        copied = files.copy_for_app(self._copies, src, (getattr(backup, "udid", ""), rowid), file_name,
                                    on_progress, log_label="messages")
        if "error" in copied:
            return copied
        return {"path": copied["path"], "mime_type": mime, "filename": name, "size": size,
                "openable": copied["openable"]}

    @staticmethod
    def _attachment_file_path(backup, sms_filename: str) -> Optional[str]:
        """Return the on-disk path of an attachment in the backup, or None.

        sms.db names the file "~/Library/SMS/Attachments/ab/12/<GUID>/IMG_1234.jpeg"
        (or by its full path on the iPhone; see _relative_attachment_path).
        Attachments live in MediaDomain, older ones sometimes in HomeDomain.
        An encrypted backup's file is decrypted to a temp file first.
        """
        relative_path = _relative_attachment_path(sms_filename)
        if not relative_path:
            return None
        file_path = backup.get_file(relative_path, domain="MediaDomain")
        if not file_path:
            file_path = backup.get_file(relative_path, domain="HomeDomain")
        if not file_path or not os.path.exists(file_path):
            return None
        return file_path

    @staticmethod
    def _backup_places(sms_filename: str, backup=None) -> list:
        """(path, domain) of each place the backup may keep an attachment's file.

        ``backup`` isn't needed here; WhatsApp's media (whatsapp.py) asks it which domain a file is in.
        """
        relative_path = _relative_attachment_path(sms_filename)
        return [(relative_path, domain) for domain in _ATTACHMENT_DOMAINS] if relative_path else []

    def _file_to_save(self, backup, filename: str, listed: bool) -> Optional[str]:
        """The file to copy into a save; None only when the backup hasn't got it.

        ``listed``: the backup has the file (an attachment's ``available``), so
        finding nothing is a failure to read it. It's then looked for again
        (OpenBackup.get_file_again): that's how a full temp folder is told
        apart, and stops the save. Any other failure raises FileNotSaved.
        """
        if not filename:
            return None
        try:
            src = self._attachment_file_path(backup, filename)
            again = getattr(backup, "get_file_again", None)
            if not src and listed and callable(again):
                src = next(filter(None, (again(*place) for place in self._backup_places(filename, backup))), None)
        except SaveStopped:
            raise
        except Exception as e:  # a damaged entry must cost one file, not the save
            raise FileNotSaved(CANT_READ) from e
        if not src and listed:
            raise FileNotSaved(CANT_READ)
        return src

    # ── openextract-only: conversation export to disk ────────────────────────

    @staticmethod
    def _sort_messages_chronologically(messages: list) -> list:
        """Oldest-first order, which file names and PDF parts go by (the writers turn it
        round: save_order.py).

        ``get_messages`` returns pages of the *newest* remaining rows (each page
        is chronological within itself). Concatenating those pages without a
        final sort puts newer days before older ones — see GitHub issue #82.
        """
        return sorted(
            messages,
            key=lambda m: (m.get("date") or "", m.get("message_id") or 0),
        )

    def export_conversation(self, backup, chat_id: int, contacts: dict,
                            fmt: str, output_dir: str,
                            date_from: Optional[str] = None,
                            date_to: Optional[str] = None,
                            query: Optional[str] = None,
                            display_name: Optional[str] = None,
                            part: Optional[dict] = None,
                            progress: Optional[ChatSaveProgress] = None,
                            message_ids: Optional[list] = None,
                            beside: Optional[PdfFolder] = None) -> dict:
        """Export a conversation to the specified format, with optional date/search
        filters. ``part`` is one file of a PDF save split by year (pdf_parts.py).
        ``beside`` (``pdf_source``): where the files a PDF can't show go (PdfFolder);
        the result's ``media_folder`` is their folder, when there are any.
        ``progress`` hears how far it has got (export_progress.py).
        ``message_ids``: the messages the app's search found, which it shows (it also knows
        accents, several words and phone numbers); then only they are saved, and ``query`` is
        what was searched for, which the file says."""
        progress = progress or ChatSaveProgress()
        display_name = _without_lone_surrogates(display_name)
        all_messages = self._collect_messages_for_chat(
            backup, chat_id, contacts, date_from, date_to, query, part=part, progress=progress,
            message_ids=message_ids,
        )
        if self._part_came_up_short(part, len(all_messages), "messages"):
            all_messages = self._collect_messages_for_chat(
                backup, chat_id, contacts, date_from, date_to, query, part=part, progress=progress,
                window=False, message_ids=message_ids,
            )

        if fmt == "txt":
            return self._export_txt(all_messages, chat_id, output_dir, display_name, query)
        elif fmt == "csv":
            return self._export_csv(all_messages, chat_id, output_dir, display_name, query)
        elif fmt == "html":
            return self._export_html(
                all_messages, chat_id, output_dir, display_name,
                attachments=_HtmlAttachmentWriter(self, backup), progress=progress, query=query,
            )
        elif fmt == "pdf_source":
            return self._export_html(
                all_messages, chat_id, output_dir, display_name,
                attachments=_PrintAttachmentWriter(self, backup, output_dir, beside), progress=progress, query=query,
            )
        else:
            return {"error": f"Unsupported format: {fmt}"}

    def _attachment_label(self, msg) -> str:
        """Return a clean text label for a message's attachments."""
        attachments = msg.get("attachments") or []
        if not attachments:
            return "[Attachment]"
        parts = []
        for a in attachments:
            if _nothing_known(a):
                parts.append("[Attachment not in this backup]")
                continue
            name = _visible(a.get("transfer_name") or a.get("filename") or "")
            mime = a.get("mime_type") or ""
            if mime.startswith("image/"):
                kind = "Image"
            elif mime.startswith("video/"):
                kind = "Video"
            elif mime.startswith("audio/"):
                kind = "Audio"
            else:
                kind = "File"
            label = f"[{kind}: {name}]" if name else f"[{kind}]"
            parts.append(label)
        return " ".join(parts)

    @staticmethod
    def _event_label(msg) -> str:
        """Label for a message with no text and no attachment file, e.g.
        "[Karin added Theo to the conversation]" or "[You started sharing
        your location]". Only a message flagged as having attachments we know
        nothing about is an "[Attachment]"."""
        if msg.get("has_attachments"):
            return "[Attachment]"
        if msg.get("event_text"):
            return f"[{msg['event_text']}]"
        return f"[{_EVENT_LABELS.get(msg.get('message_type'), _EVENT_FALLBACK)}]"

    def _message_text(self, msg) -> str:
        """Return the display text for a message, replacing binary attachment data with labels."""
        if msg.get("has_attachments"):
            label = self._attachment_label(msg)
            text = (msg.get("text") or "").strip()
            return f"{text} {label}".strip() if text else label
        return msg.get("text") or self._event_label(msg)

    @staticmethod
    def _html_escape(value, preserve_newlines: bool = False) -> str:
        """Escape a user-derived value for safe inclusion in exported HTML."""
        escaped = html.escape(str(value)) if value is not None else ""
        if preserve_newlines:
            escaped = escaped.replace("\r\n", "\n").replace("\n", "<br>")
        return escaped

    # ── Dates in exports ─────────────────────────────────────────────────────
    # The engine gives each message's date in UTC ("2024-07-05T16:10:09+00:00").
    # Exports show it in local time, the way the app's thread view does
    # (src/lib/dates.ts): "Jul 5, 2024" for a day, "9:10 AM" for a time. The
    # helpers are in local_dates.py, shared with the other saves.

    def _local_datetime(self, iso) -> Optional[datetime]:
        """A message's date in local time, or None if it has none we can read."""
        return local_datetime(iso, self.local_tz)

    _format_day = staticmethod(format_day)
    _format_time = staticmethod(format_time)

    def _readable_date(self, iso) -> str:
        """"Jul 5, 2024, 9:10 AM", for a TXT line that reads on its own."""
        return readable_date(iso, self.local_tz)

    def _csv_date(self, iso) -> str:
        """"2024-07-05T09:10:09-07:00": the engine's moment, in local time."""
        return csv_date(iso, self.local_tz)

    def _with_day_and_time(self, messages):
        """[(msg, day, time)] for an HTML export, newest first: day is "Jul 5, 2024"
        on the first one written of each local day and "" on the rest, time is
        "9:10 AM". A message without a readable date gets its raw date."""
        return with_days_newest_first(messages, lambda m: self._local_datetime(m.get("date")),
                                      lambda m: m.get("date") or "")

    def _get_filename_for_message_export(self, display_name, messages, query=None) -> str:
        """File name, without extension, saying who a conversation is with and
        which days it covers, in local time: "Karin Lindqvist, Jul 5 2024 -
        Jun 21 2026", "Karin Lindqvist, Jul 5 2024" for one day, or just
        "Karin Lindqvist" for no messages (a date filter that matched nothing).
        With only the messages a search found, it says so, or it would pass for the
        whole conversation: "Karin Lindqvist, messages matching lilac, Apr 2 2025".
        ``messages`` must be sorted oldest-first.

        Safe on Windows and macOS. Returns "" when the name has nothing usable,
        so callers can fall back to ``conversation_<chat_id>``.
        """
        import re

        name = " ".join(re.sub(_FILE_NAME_UNSAFE, " ", str(display_name or "")).split())
        # A leading dot hides a file on a Mac, Windows drops trailing dots and
        # spaces, and a trailing comma would double the one added below.
        name = name[:_FILE_NAME_MAX_NAME].lstrip(". ").rstrip(" .,")
        if not name:
            return ""
        if name.split(".")[0].rstrip().upper() in _WINDOWS_DEVICE_NAMES:
            name = f"_{name}"
        name += self._matching_in_name(query)

        def first_date(msgs):
            dates = (self._local_datetime(m.get("date")) for m in msgs)
            return next((dt for dt in dates if dt is not None), None)

        first, last = first_date(messages), first_date(reversed(messages))
        if first is None:
            return name
        days = [f"{_MONTHS[dt.month - 1]} {dt.day} {dt.year}" for dt in (first, last)]
        return f"{name}, {days[0]}" if days[0] == days[1] else f"{name}, {days[0]} - {days[1]}"

    @staticmethod
    def _matching_in_name(query) -> str:
        """", messages matching lilac", for the name of a file with only the messages a search found; else ""."""
        words = _visible(_without_lone_surrogates(query) or "")
        words = " ".join(re.sub(_FILE_NAME_UNSAFE, " ", words).split())[:_FILE_NAME_MAX_QUERY].strip(" .,")
        return f", messages matching {words}" if words else ", only some messages" if query else ""

    def _matching_line(self, query) -> str:
        """The line under a page's title saying the same: 'Only messages that match “lilac”'."""
        return f'<p class="only">Only messages that match “{self._html_escape(_without_lone_surrogates(query))}”</p>\n' if query else ""

    @staticmethod
    def _unused_name(output_dir, base, ext, beside: Optional[PdfFolder] = None) -> str:
        """"Mom.txt", or "Mom (2).txt" if that exists, so saving again never
        overwrites a file. The PDF export does the same (electron/newFile.ts).

        A web page needs "Mom_attachments" unused too: that folder is another save's
        (its page moved, another backup's, or People's), and files in it would be replaced.
        So does a PDF, in the folder it goes in (``beside``), and there "Mom.pdf" as well:
        the two then match, and the PDF can name its folder."""
        def taken(stem: str) -> bool:
            names = [stem + ext] + ([stem + ATTACHMENTS_SUFFIX] if ext == ".html" else [])
            paths = [os.path.join(output_dir, name) for name in names]
            if beside:
                paths += [os.path.join(beside.folder, stem + end) for end in (".pdf", ATTACHMENTS_SUFFIX)]
            return any(os.path.lexists(path) for path in paths)

        stem, n = base, 2
        while taken(stem):
            stem = f"{base} ({n})"
            n += 1
        return f"{stem}{ext}"

    def _export_txt(self, messages, chat_id, output_dir, display_name = "", query=None):
        base = self._get_filename_for_message_export(display_name, messages, query)
        filename = self._unused_name(output_dir, base or f"conversation_{chat_id}{self._matching_in_name(query)}", ".txt")
        filepath = os.path.join(output_dir, filename)
        with new_page(filepath, encoding="utf-8-sig") as f:  # named once whole
            for msg in newest_first(messages):
                date = self._readable_date(msg["date"])
                sender = msg["sender"]
                text = self._message_text(msg) or "[No content]"
                f.write(f"[{date}] {sender}: {text}\n")
        return {"file": filepath, **message_counts.in_save(messages)}

    def _export_csv(self, messages, chat_id, output_dir, display_name = "", query=None):
        base = self._get_filename_for_message_export(display_name, messages, query)
        filename = self._unused_name(output_dir, base or f"conversation_{chat_id}{self._matching_in_name(query)}", ".csv")
        filepath = os.path.join(output_dir, filename)
        with new_page(filepath, newline="", encoding="utf-8-sig") as f:  # named once whole
            write = _csv_row_writer(f)
            write(["Date", "Sender", "Sender Phone/Email", "Text", "Is From Me", "Has Attachments"])
            for msg in newest_first(messages):
                write([
                    self._csv_date(msg["date"]), msg["sender"], _sender_address(msg), self._message_text(msg),
                    msg["is_from_me"], msg["has_attachments"]
                ])
        return {"file": filepath, **message_counts.in_save(messages)}

    def _message_html(self, msg, attachments=None) -> str:
        """Inner HTML of one message bubble.

        ``attachments`` draws each attachment: ``_HtmlAttachmentWriter`` (the
        HTML export) shows photos, videos and audio and links every file;
        ``_PrintAttachmentWriter`` (the PDF export) draws images and names
        the rest. Without one every attachment gets a label. A message with
        no text and no attachment file gets a label saying what it is.
        """
        text = self._html_escape(msg.get("text") or "", preserve_newlines=True)
        if msg.get("attachments"):
            when = msg.get("date")
            parts = [
                attachments.render(a, when=when)
                if attachments is not None
                else _PrintAttachmentWriter._label(a)
                for a in msg["attachments"]
            ]
            if text:
                parts.append(f'<div class="text">{text}</div>')
            return "".join(parts)
        if text:
            return text
        return f'<div class="attachment-label">{self._html_escape(self._event_label(msg))}</div>'

    def _export_html(self, messages, chat_id, output_dir, display_name = "",
                     attachments=None, progress: Optional[ChatSaveProgress] = None, query=None):
        progress = progress or ChatSaveProgress()
        base = self._get_filename_for_message_export(display_name, messages, query)
        filename = self._unused_name(output_dir, base or f"conversation_{chat_id}{self._matching_in_name(query)}", ".html",
                                     getattr(attachments, "beside", None))
        filepath = os.path.join(output_dir, filename)
        if attachments is not None:
            attachments.begin(filepath)
        safe_name = html.escape(display_name) if display_name else ""
        title = f"Conversation Export: {safe_name}" if safe_name else "Conversation Export"
        with new_page(filepath, attachments) as f:
            f.write(f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>{title}</title>
<style>
body {{ font-family: -apple-system, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; background: #f5f5f5; }}
.msg {{ margin: 8px 0; padding: 10px 14px; border-radius: 18px; max-width: 75%; clear: both; }}
.sent {{ background: #007AFF; color: white; float: right; border-bottom-right-radius: 4px; }}
.received {{ background: #E9E9EB; color: black; float: left; border-bottom-left-radius: 4px; }}
.meta {{ font-size: 11px; color: #888; clear: both; text-align: center; margin: 12px 0 4px; }}
.day {{ font-size: 12px; font-weight: 600; color: #555; clear: both; text-align: center; margin: 0 0 4px; padding-top: 24px; }}
.sender {{ font-size: 11px; color: #666; margin-bottom: 2px; }}
.conv-title {{ font-size: 18px; color: #333; margin-bottom: 20px; text-align: center; }}
{_ONLY_CSS}{_ATTACHMENT_CSS}</style></head><body>
""")
            if safe_name:
                f.write(f'<h1 class="conv-title">{safe_name}</h1>\n')
            f.write(self._matching_line(query))
            for msg, day, time in progress.saving(self._with_day_and_time(messages), _counts_as_message):
                css_class = "sent" if msg["is_from_me"] else "received"
                text = self._message_html(msg, attachments)
                if day:
                    f.write(f'<div class="day">{day}</div>\n')
                f.write(f'<div class="meta">{self._html_escape(time)}</div>\n')
                if not msg["is_from_me"]:
                    f.write(f'<div class="sender">{self._html_escape(msg["sender"])}</div>\n')
                f.write(f'<div class="msg {css_class}">{text}</div>\n')
            f.write(EXPORT_FOOTER_HTML)
            f.write("</body></html>")
        return {"file": filepath, **message_counts.in_save(messages),
                **(attachments.outcome() if attachments is not None else {})}

    # ── Multi-conversation export ────────────────────────────────────────────

    def export_conversations(self, backup, chat_ids: list, conversation_names: dict,
                             contacts: dict, fmt: str, output_dir: str,
                             mode: str = "separate",
                             date_from: Optional[str] = None,
                             date_to: Optional[str] = None,
                             query: Optional[str] = None,
                             part: Optional[dict] = None,
                             progress: Optional[ChatSaveProgress] = None,
                             message_ids: Optional[list] = None,
                             beside: Optional[PdfFolder] = None) -> dict:
        """Export multiple conversations.

        mode="separate" — one file per conversation.
        mode="merged"   — all messages in a single file, newest first,
                          with explicit sender/recipient context on each line.
        ``part`` is one file of a PDF save split by year (pdf_parts.py).
        ``message_ids`` and ``query`` are export_conversation's, over all of them. So is ``beside``,
        in "merged" mode: a PDF of each conversation is asked for one at a time (electron/pdfExport.ts).
        """
        progress = progress or ChatSaveProgress()
        conversation_names = {k: _without_lone_surrogates(v) for k, v in conversation_names.items()}
        if mode == "merged":
            return self._export_merged(
                backup, chat_ids, conversation_names, contacts, fmt, output_dir,
                date_from=date_from, date_to=date_to, query=query, part=part, progress=progress,
                message_ids=message_ids, beside=beside,
            )

        make_folder(output_dir, NO_ROOM_FOR_PDF if fmt == "pdf_source" else NO_ROOM)
        files = []
        total_count = 0
        reactions = 0
        failed_files = 0
        missing_files = 0
        not_in_backup = 0
        for index, chat_id in enumerate(chat_ids):
            progress.start_chat(index)
            try:
                result = self.export_conversation(
                    backup, chat_id, contacts, fmt, output_dir,
                    date_from=date_from, date_to=date_to, query=query,
                    display_name=conversation_names.get(chat_id), part=part, progress=progress,
                    message_ids=message_ids,
                )
            except SaveStopped as e:
                if fmt == "pdf_source":  # a PDF's pages are only staged: none of them is saved yet
                    raise
                raise e.after(len(files), "conversation", failed_files) from None
            if "error" not in result:
                files.append(result["file"])
                total_count += result["message_count"]
                reactions += result["reaction_count"]
                failed_files += result.get("failed_files", 0)
                missing_files += result.get("missing_files", 0)
                not_in_backup += result.get("files_not_in_backup", 0)
        return {"files": files, "message_count": total_count, "reaction_count": reactions,
                **({"failed_files": failed_files} if fmt in ("html", "pdf_source") else {}),
                **({"missing_files": missing_files} if fmt == "html" else {}),
                **({"files_not_in_backup": not_in_backup} if fmt == "pdf_source" else {})}

    def _collect_messages_for_chat(self, backup, chat_id, contacts,
                                   date_from=None, date_to=None, query=None, part=None, progress=None,
                                   window=True, message_ids=None):
        """Collect all messages for a single chat (with optional filters).
        ``message_ids`` keeps just those the app's search found; ``query`` alone searches here.
        ``part`` keeps one file's months of a PDF save split by year; with
        ``window`` the engine is asked for just those months' dates (quicker),
        otherwise the whole chat is read and the part's months kept here."""
        progress = progress or ChatSaveProgress()
        if part and window and not date_from and not date_to:
            date_from, date_to = pdf_parts.query_window(part, self.local_tz)
        all_messages = []
        offset = messages_read = 0
        while True:
            batch = self.get_messages(
                backup, chat_id, contacts, offset, 500,
                date_from=date_from, date_to=date_to
            )
            all_messages.extend(batch["messages"])
            messages_read += message_counts.in_save(batch["messages"])["message_count"]
            progress.read(messages_read, batch.get("message_total", batch["total"]))
            if offset + 500 >= batch["total"]:
                break
            offset += 500
        if message_ids is not None:
            keep = set(message_ids)
            all_messages = [m for m in all_messages if m["message_id"] in keep]
        elif query:
            # search_messages picks the matches, but its results lack the attachment
            # details every format reads (has_attachments, attachments, message_type),
            # so export each match's full message. A match get_messages hides (a
            # location balloon) keeps its search result.
            by_id = {msg["message_id"]: msg for msg in all_messages}
            result = self.search_messages(
                backup, query, contacts, chat_id,
                date_from=date_from, date_to=date_to, limit=100000
            )
            all_messages = [
                by_id.get(msg["message_id"]) or {**msg, "has_attachments": False, "attachments": []}
                for msg in result["results"]
            ]
        if part:
            all_messages = [m for m in all_messages
                            if pdf_parts.in_part(self._local_datetime(m.get("date")), part)]
        return self._sort_messages_chronologically(all_messages)

    @staticmethod
    def _part_came_up_short(part: Optional[dict], got: int, what: str) -> bool:
        """Whether one file of a split PDF save read fewer messages than the plan
        counted for it. The plan reads the whole chat and the file reads only its
        months' dates, so this means the date filter lost messages (feedback#221:
        a filter in the wrong time unit left five of seven files empty). The
        caller then reads the whole chat again, as the plan did."""
        planned = (part or {}).get("messages")
        if not isinstance(planned, int) or got >= planned:
            return False
        print(f"[pdf-parts] {what} part {part.get('label')!r} read {got} of {planned} planned messages;"
              " reading the whole chat instead", file=sys.stderr, flush=True)
        return True

    # ── Planning a PDF save ──────────────────────────────────────────────────

    @staticmethod
    def _print_images(msg) -> int:
        """How many pictures a message puts in a PDF (_PrintAttachmentWriter draws images only)."""
        return sum(1 for att in (msg.get("attachments") or []) if _PrintAttachmentWriter._is_image(att))

    def plan_pdf_parts(self, backup, chat_ids: list, contacts: dict, merged: bool = False,
                       date_from: Optional[str] = None, date_to: Optional[str] = None,
                       query: Optional[str] = None,
                       progress: Optional[ChatSaveProgress] = None,
                       message_ids: Optional[list] = None) -> dict:
        """How a PDF save of these conversations should be split (pdf_parts.py):
        ``{groups: [{chat_ids, split, messages, images, parts}]}``, one group per
        file the save would otherwise write (each chat, or all of them merged)."""
        progress = progress or ChatSaveProgress()
        groups = []
        chats_read = 0
        for ids in ([list(chat_ids)] if merged else [[c] for c in chat_ids]):
            counts: dict = {}
            for chat_id in ids:
                progress.start_chat(chats_read)
                chats_read += 1
                msgs = self._collect_messages_for_chat(backup, chat_id, contacts, date_from, date_to, query,
                                                       progress=progress, message_ids=message_ids)
                pdf_parts.count_by_month(msgs, self._local_datetime, self._print_images, counts)
            groups.append({"chat_ids": ids, **pdf_parts.plan(counts)})
        return {"groups": groups}

    def _export_merged(self, backup, chat_ids, conversation_names, contacts,
                       fmt, output_dir, date_from=None, date_to=None, query=None, part=None, progress=None,
                       message_ids=None, beside=None):
        """Merge messages from multiple conversations into one file, sorted by timestamp."""
        progress = progress or ChatSaveProgress()
        def collect(window):
            collected = []
            for index, chat_id in enumerate(chat_ids):
                progress.start_chat(index)
                msgs = self._collect_messages_for_chat(
                    backup, chat_id, contacts, date_from, date_to, query, part=part, progress=progress,
                    window=window, message_ids=message_ids,
                )
                conv_name = conversation_names.get(chat_id, f"Chat {chat_id}")
                for msg in msgs:
                    msg["_conversation"] = conv_name
                collected.extend(msgs)
            return collected

        all_messages = collect(window=True)
        if self._part_came_up_short(part, len(all_messages), "merged messages"):
            all_messages = collect(window=False)

        all_messages.sort(key=lambda m: m.get("date") or "")
        progress.one_file()

        if fmt == "txt":
            return self._export_merged_txt(all_messages, output_dir, query)
        elif fmt == "csv":
            return self._export_merged_csv(all_messages, output_dir, query)
        elif fmt == "html":
            return self._export_merged_html(
                all_messages, output_dir, attachments=_HtmlAttachmentWriter(self, backup), progress=progress,
                query=query,
            )
        elif fmt == "pdf_source":
            return self._export_merged_html(
                all_messages, output_dir,
                attachments=_PrintAttachmentWriter(self, backup, output_dir, beside),
                part_label=pdf_parts.file_label(part), progress=progress, query=query,
            )
        else:
            return {"error": f"Unsupported format: {fmt}"}

    def _export_merged_txt(self, messages, output_dir, query=None):
        name = "all_conversations" + self._matching_in_name(query)
        filepath = os.path.join(output_dir, self._unused_name(output_dir, name, ".txt"))
        with new_page(filepath, encoding="utf-8-sig") as f:  # named once whole
            for msg in newest_first(messages):
                date = self._readable_date(msg["date"])
                sender = msg["sender"]
                conv = msg["_conversation"]
                direction = "to" if msg["is_from_me"] else "from"
                text = self._message_text(msg) or "[No content]"
                f.write(f"[{date}] ({direction} {conv}) {sender}: {text}\n")
        return {"files": [filepath], **message_counts.in_save(messages)}

    def _export_merged_csv(self, messages, output_dir, query=None):
        name = "all_conversations" + self._matching_in_name(query)
        filepath = os.path.join(output_dir, self._unused_name(output_dir, name, ".csv"))
        with new_page(filepath, newline="", encoding="utf-8-sig") as f:  # named once whole
            write = _csv_row_writer(f)
            write(["Date", "Conversation", "Direction", "Sender", "Sender Phone/Email", "Text",
                   "Is From Me", "Has Attachments"])
            for msg in newest_first(messages):
                direction = "Sent" if msg["is_from_me"] else "Received"
                write([
                    self._csv_date(msg["date"]), msg["_conversation"], direction,
                    msg["sender"], _sender_address(msg), self._message_text(msg),
                    msg["is_from_me"], msg["has_attachments"]
                ])
        return {"files": [filepath], **message_counts.in_save(messages)}

    def _export_merged_html(self, messages, output_dir, attachments=None, part_label="", progress=None, query=None):
        progress = progress or ChatSaveProgress()
        # One part of a PDF save split by year: "all_conversations 2019-2021"
        name = "all_conversations" + self._matching_in_name(query) + (f" {part_label}" if part_label else "")
        filepath = os.path.join(output_dir, self._unused_name(output_dir, name, ".html", getattr(attachments, "beside", None)))
        if attachments is not None:
            attachments.begin(filepath)
        with new_page(filepath, attachments) as f:
            f.write("""<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Merged Conversations Export</title>
<style>
body { font-family: -apple-system, sans-serif; max-width: 700px; margin: 0 auto; padding: 20px; background: #f5f5f5; }
.msg { margin: 8px 0; padding: 10px 14px; border-radius: 18px; max-width: 75%; clear: both; }
.sent { background: #007AFF; color: white; float: right; border-bottom-right-radius: 4px; }
.received { background: #E9E9EB; color: black; float: left; border-bottom-left-radius: 4px; }
.meta { font-size: 11px; color: #888; clear: both; text-align: center; margin: 12px 0 4px; }
.day { font-size: 12px; font-weight: 600; color: #555; clear: both; text-align: center; margin: 0 0 4px; padding-top: 24px; }
.sender { font-size: 11px; color: #666; margin-bottom: 2px; }
.conv-label { font-size: 10px; color: #999; font-style: italic; }
""" + _ONLY_CSS + _ATTACHMENT_CSS + """</style></head><body>
<h2>Merged Conversations</h2>
""")
            f.write(self._matching_line(query))
            for msg, day, time in progress.saving(self._with_day_and_time(messages), _counts_as_message):
                css_class = "sent" if msg["is_from_me"] else "received"
                text = self._message_html(msg, attachments)
                conv = self._html_escape(msg["_conversation"])
                direction = "to" if msg["is_from_me"] else "from"
                if day:
                    f.write(f'<div class="day">{day}</div>\n')
                f.write(f'<div class="meta">{self._html_escape(time)} <span class="conv-label">({direction} {conv})</span></div>\n')
                if not msg["is_from_me"]:
                    f.write(f'<div class="sender">{self._html_escape(msg["sender"])}</div>\n')
                f.write(f'<div class="msg {css_class}">{text}</div>\n')
            f.write(EXPORT_FOOTER_HTML)
            f.write("</body></html>")
        return {"files": [filepath], **message_counts.in_save(messages),
                **(attachments.outcome() if attachments is not None else {})}


class _PrintAttachmentWriter:
    """Writes a message's images next to a print-ready HTML file, and what a page can't show beside the PDF.

    Used only for the PDF export: the HTML and its ``attachments/`` folder go
    into a temporary folder that Electron renders to PDF and then deletes, so
    the file names here never reach the user. Images are converted to JPEG
    (HEIC included), turned upright and scaled down to ``PDF_IMAGE_MAX_PX``.

    Videos, audio and other files, and a picture that can't be drawn, get a
    short text label. With ``beside`` the file itself is copied into a folder
    beside the PDF, made only when there is one, and the label says its name
    there. Without it, or when the file is missing from the backup or can't be
    read, the label is all there is, so one bad attachment never fails the
    export. No room to write stops it (save_files.py).
    """

    SUBDIR = "attachments"
    no_room = NO_ROOM_FOR_PDF

    def __init__(self, extractor: "MessageExtractor", backup, output_dir: str, beside: Optional[PdfFolder] = None):
        self._extractor = extractor
        self._backup = backup
        self._dir = os.path.join(output_dir, self.SUBDIR)
        self._written: dict = {}
        self._problems: dict = {}
        self.images_written = 0
        self.images_missing = 0
        # What has only a label in its place: in the backup but not readable, or not in it
        self._failed_files: set = set()
        self._missing_files: set = set()
        self.beside = beside
        self._files = self._copier(extractor, backup) if beside else None
        self._every = False

    @staticmethod
    def _copier(extractor, backup) -> "_HtmlAttachmentWriter":
        """What copies files beside the PDF: the web page's writer, so they have the same names there."""
        return _HtmlAttachmentWriter(extractor, backup)

    def keep_every(self, files: "_HtmlAttachmentWriter") -> None:
        """Copy with ``files``, whose folder is its owner's to begin and take back, and the photos drawn here too."""
        self._files, self._every = files, True

    def begin(self, html_path: str) -> None:
        """Images go into ``attachments/`` beside the page, which needs no setting up; the other files beside the PDF."""
        if self._files:
            self._files.begin(os.path.join(self.beside.folder, os.path.basename(html_path)), self.beside.unfinished)

    def take_back(self) -> None:
        """Remove what was copied beside the PDF; Electron deletes the temporary folder."""
        if self._files:
            self._files.take_back()

    def outcome(self) -> dict:
        """What the save's result says about its files: how many have only a label in the PDF, each counted
        once (OE-393 read those labels as errors, and nothing after the save explained them), and the folder
        beside it, by the name it gets once the PDF is there."""
        counts = {"failed_files": len(self._failed_files), "files_not_in_backup": len(self._missing_files)}
        if self._files and self._files.files_written:
            counts["media_folder"] = os.path.join(self.beside.folder, self._files._rel)
        return counts

    @staticmethod
    def _is_image(att: dict) -> bool:
        mime = (att.get("mime_type") or "").lower()
        if mime.startswith("image/"):
            return mime != "image/svg+xml"
        name = (att.get("filename") or att.get("transfer_name") or "").lower()
        return name.endswith(_IMAGE_EXTENSIONS)

    @staticmethod
    def _label(att: dict, missing: bool = False, href: Optional[str] = None, problem: Optional[str] = None) -> str:
        """``[Video: clip.mov]`` and the like; a link to the file if ``href`` is given."""
        name = _visible(att.get("transfer_name") or os.path.basename(att.get("filename") or ""))
        mime = (att.get("mime_type") or "").lower()
        if _PrintAttachmentWriter._is_image(att):
            kind = "Image"
        elif mime.startswith("video/"):
            kind = "Video"
        elif mime.startswith("audio/"):
            kind = "Audio"
        elif _nothing_known(att):
            kind = "Attachment"
            missing = True  # its record is gone, and its file with it
        else:
            kind = "File"
        if problem:
            kind = f"{kind} {problem}"
        elif missing:
            kind = f"{kind} not in this backup"
        label = MessageExtractor._html_escape(f"[{kind}: {name}]" if name else f"[{kind}]")
        if href:
            label = f'<a href="{href}">{label}</a>'
        return f'<div class="attachment-label">{label}</div>'

    def _convert(self, src_path: str, dest_path: str) -> bool:
        return _save_as_jpeg(src_path, dest_path, PDF_IMAGE_MAX_PX)

    def _draw(self, src_path: str, dest_path: str) -> bool:
        """_convert into the staging folder. No room there is this computer's, wherever the PDF is going."""
        try:
            os.makedirs(self._dir, exist_ok=True)
            return self._convert(src_path, dest_path)
        except OSError as e:
            log_failure("a PDF stopped", e)
            raise SaveStopped(write_error(e, self.no_room)) from None

    def _copy_beside(self, att: dict, when: Optional[str]) -> Optional[str]:
        """Copy a file into the folder beside the PDF, once; its name there, or None."""
        if self._files is None:
            return None
        try:
            return self._files._copy(att, when=when)
        except OSError as e:  # the chosen folder's problem, not this computer's as in _draw
            raise SaveStopped.because(e, self._files.no_room) from None

    def _saved_as(self, name: str) -> str:
        esc = MessageExtractor._html_escape
        return f'<div class="attachment-link">Saved as {esc(name)} in the “{esc(self._files._rel)}” folder</div>'

    def _problem(self, att: dict, key) -> Optional[str]:
        """Why a file couldn't be drawn or copied (save_files.py); ``key`` is what _problems has it by."""
        return (self._files and self._files._problems.get(_att_key(att))) or self._problems.get(key)

    def _picture(self, att: dict) -> Optional[str]:
        """The JPEG of an image, as the page names it; None when it can't be drawn.

        attachment_id is sms.db's ROWID, unique within the backup, so it
        names the file. Several conversations exported into one folder (or
        the same image forwarded twice) then share one copy.
        """
        att_id = att.get("attachment_id")
        if isinstance(att_id, int) and att_id in self._written:
            return self._written[att_id]
        rel = None
        name = f"{att_id}.jpg" if isinstance(att_id, int) else f"x{uuid.uuid4().hex}.jpg"
        dest = os.path.join(self._dir, name)
        if os.path.exists(dest):
            rel = f"{self.SUBDIR}/{name}"
        else:
            try:
                src = self._extractor._file_to_save(self._backup, att.get("filename") or "",
                                                    att.get("available") is True)
                if src:
                    if not self._draw(src, dest):
                        raise FileNotSaved(CANT_READ)
                    rel = f"{self.SUBDIR}/{name}"
                    self.images_written += 1
            except FileNotSaved as e:
                self._problems[_att_key(att)] = e.problem
                log_failure(f"attachment {att_id} isn't in the PDF", e)
        if rel is None:
            self.images_missing += 1
        if isinstance(att_id, int):
            self._written[att_id] = rel
        return rel

    def render(self, att: dict, when: Optional[str] = None) -> str:
        """Return the HTML for one attachment inside a message bubble."""
        key = _att_key(att)
        image = self._is_image(att)
        picture = self._picture(att) if image else None
        # An image neither drawn nor with a problem was looked for, and isn't in the backup
        wanted = not picture and (not image or key in self._problems)
        name = self._copy_beside(att, when) if wanted or self._every else None
        if picture:
            alt = MessageExtractor._html_escape(_visible(att.get("transfer_name") or "") or "Image")
            return f'<img src="{picture}" alt="{alt}">'
        if name:
            return self._label(att) + self._saved_as(name)
        if not image and self._files is None:
            return self._label(att)
        problem = self._problem(att, key)
        (self._failed_files if problem else self._missing_files).add(key)
        return self._label(att, missing=True, problem=problem)


def _set_file_date(path: str, iso) -> None:
    """Give a saved attachment the date its message was sent, so Finder and Explorer sort by it.

    Sets the modified and accessed times (on a Mac an earlier modified time
    moves the created date back too). Skips a missing or unreadable date, and
    one the drive can't store.
    """
    dt = local_datetime(iso)
    if dt is None:
        return
    try:
        stamp = dt.timestamp()
        os.utime(path, (stamp, stamp))
    except (OverflowError, OSError):
        pass


class _HtmlAttachmentWriter:
    """Saves a message's attachments beside an HTML export and shows them.

    Every file is copied as it is into a folder named after the page
    (``Mom.html`` gets ``Mom_attachments/``), so the two can be moved or
    shared together. Photos and GIFs show in the bubble, videos and common
    audio get a player, and everything links to its file, so a format the
    browser can't play (HEVC video on some PCs, voice messages) still opens
    in another app. Photos browsers can't show (HEIC, TIFF) also get a JPEG
    copy for the page. An attachment missing from the backup gets a label, as
    does one that can't be read or saved (counted in ``failed_files``), so one
    bad file never fails the export. No room to write stops it (save_files.py).
    """

    no_room = NO_ROOM

    def __init__(self, extractor: "MessageExtractor", backup):
        self._extractor = extractor
        self._backup = backup
        self._dir = ""
        self._rel = ""
        self._written: dict = {}
        self._problems: dict = {}
        # What this save made, to take back if it stops
        self._made: list = []
        self._made_dir = False
        self.files_written = 0
        self.files_missing = 0
        self.files_failed = 0

    def begin(self, html_path: str, unfinished: str = "") -> None:
        """Use the folder beside ``html_path``; ``unfinished`` is PdfFolder's. Called before any render()."""
        base = os.path.splitext(os.path.basename(html_path))[0]
        self._rel = f"{base}{ATTACHMENTS_SUFFIX}"
        self._dir = os.path.join(os.path.dirname(html_path), self._rel + unfinished)

    @staticmethod
    def _file_name(att: dict) -> str:
        """``<attachment id>-<name it was sent with>``, safe on every system.

        attachment_id is sms.db's ROWID, unique within the backup, so two
        files sent with the same name (IMG_0001.HEIC) never collide.
        """
        name = att.get("transfer_name") or os.path.basename(att.get("filename") or "") or "attachment"
        # Nothing invisible: a direction mark makes "Invoice<RLO>fdp.exe" read as "Invoiceexe.pdf"
        name = _visible(name)
        name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", name.replace("\\", "/").rsplit("/", 1)[-1])
        name = name.strip(" .") or "attachment"
        stem, ext = os.path.splitext(name)
        # At most 80 characters and, for file systems that count bytes (255 on Linux), 180 bytes,
        # never cutting a character in half
        stem = stem[:80].encode("utf-8")[:180].decode("utf-8", "ignore").rstrip(" .") or "attachment"
        ext = (ext or _HtmlAttachmentWriter._ext(att))[:16].encode("utf-8")[:32].decode("utf-8", "ignore")
        name = stem + ext
        att_id = att.get("attachment_id")
        prefix = str(att_id) if isinstance(att_id, int) else f"x{uuid.uuid4().hex[:12]}"
        return f"{prefix}-{name}"

    @staticmethod
    def _ext(att: dict) -> str:
        for name in (att.get("filename"), att.get("transfer_name")):
            ext = os.path.splitext(name or "")[1].lower()
            if ext:
                return ext
        return ""

    def _href(self, name: str) -> str:
        return MessageExtractor._html_escape(quote(f"{self._rel}/{name}"))

    def outcome(self) -> dict:
        """What the save's result says about its files: couldn't be copied, and not in the backup."""
        return {"failed_files": self.files_failed, "missing_files": self.files_missing}

    def take_back(self) -> None:
        """Remove what this save made, and nothing that was there before it."""
        for path in self._made:
            remove(path)
        if self._made_dir:
            try:
                os.rmdir(self._dir)
            except OSError:
                pass  # something else is in it, or the drive is gone

    def _put(self, src: str, name: str, when: Optional[str] = None) -> None:
        """Copy ``src`` into the folder as ``name``. FileNotSaved is that file's problem, an OSError the save's."""
        dest = os.path.join(self._dir, name)
        there = os.path.lexists(dest)
        if there:
            try:
                # The same conversation saved again into the same folder.
                if os.path.isfile(dest) and os.path.getsize(dest) == os.path.getsize(src):
                    return
            except OSError as e:
                raise FileNotSaved(CANT_READ) from e
        # Made once: if it's gone since (its drive unplugged, the save given up on), what was in it is too
        if not self._made_dir and not os.path.isdir(self._dir):
            os.mkdir(self._dir)
            self._made_dir = True
        copy_whole(src, dest)
        _set_file_date(dest, when)
        if not there:
            self._made.append(dest)

    def _failed(self, key, error: FileNotSaved, counts: bool = True) -> None:
        self._problems[key] = error.problem
        if counts:
            self.files_failed += 1
        log_failure(f"file {key} {error.problem}", error)

    def _copy(self, att: dict, when: Optional[str] = None) -> Optional[str]:
        """Copy the attachment into the folder once; its file name, or None."""
        att_id = att.get("attachment_id")
        if isinstance(att_id, int) and att_id in self._written:
            return self._written[att_id]
        name = None
        try:
            src = self._extractor._file_to_save(self._backup, att.get("filename") or "",
                                                att.get("available") is True)
            if src:
                file_name = self._file_name(att)
                self._put(src, file_name, when=when)
                name = file_name
                self.files_written += 1
            else:
                self.files_missing += 1
        except FileNotSaved as e:
            self._failed(_att_key(att), e)
        if isinstance(att_id, int):
            self._written[att_id] = name
        return name

    def _preview(self, att: dict, name: str, when: Optional[str] = None) -> Optional[str]:
        """The JPEG copy of a saved photo browsers can't show; its file name, or None."""
        preview = os.path.splitext(name)[0] + ".jpg"
        path = os.path.join(self._dir, preview)
        if os.path.isfile(path):
            return preview
        key = ("preview", _att_key(att))
        if key in self._problems:
            return None
        try:
            if not _save_as_jpeg(os.path.join(self._dir, name), path, HTML_PREVIEW_MAX_PX):
                return None
        except FileNotSaved as e:
            self._failed(key, e)
            return None
        _set_file_date(path, when)
        self._made.append(path)
        return preview

    def _preview_note(self, att: dict) -> str:
        """What the page says under a photo whose JPEG copy couldn't be saved."""
        problem = self._problems.get(("preview", _att_key(att)))
        if not problem:
            return ""
        return f'<div class="attachment-label">{MessageExtractor._html_escape(f"Preview {problem}")}</div>'

    def render(self, att: dict, when: Optional[str] = None) -> str:
        """Return the HTML for one attachment inside a message bubble."""
        name = self._copy(att, when=when)
        if name is None:
            return _PrintAttachmentWriter._label(att, missing=True, problem=self._problems.get(_att_key(att)))

        href = self._href(name)
        title = MessageExtractor._html_escape(_visible(att.get("transfer_name") or "") or name)
        mime = (att.get("mime_type") or "").lower()
        ext = self._ext(att)

        if _PrintAttachmentWriter._is_image(att):
            if ext in _BROWSER_IMAGE_EXTENSIONS:
                return f'<a href="{href}"><img src="{href}" alt="{title}" loading="lazy"></a>'
            preview = self._preview(att, name, when=when)
            if preview:
                src = self._href(preview)
                return f'<a href="{src}"><img src="{src}" alt="{title}" loading="lazy"></a>'
            return _PrintAttachmentWriter._label(att, href=href) + self._preview_note(att)

        if mime.startswith("video/") or ext in _VIDEO_EXTENSIONS:
            # #t=0.001 makes Safari show the first frame instead of a black box.
            return (f'<video controls preload="metadata" src="{href}#t=0.001" title="{title}"></video>'
                    f'<div class="attachment-link"><a href="{href}">{title}</a></div>')

        if mime.startswith("audio/") and ext in _BROWSER_AUDIO_EXTENSIONS:
            return (f'<audio controls preload="none" src="{href}" title="{title}"></audio>'
                    f'<div class="attachment-link"><a href="{href}">{title}</a></div>')

        return _PrintAttachmentWriter._label(att, href=href)
