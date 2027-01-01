#!/usr/bin/env python3
"""
OpenExtract Python Sidecar
JSON-RPC server communicating over stdin/stdout with the Electron main process.
"""

import collections
import contextlib
import os
import queue
import sqlite3
import sys
import json
import time
import tempfile
import threading

# ── UTF-8 on the pipes ────────────────────────────────────────────────────────
# Electron writes and reads UTF-8.  On Windows, Python opens a pipe with the
# ANSI code page (cp1252) unless PYTHONUTF8 or PYTHONIOENCODING is set, and the
# PyInstaller-built engine can't count on those, so non-ASCII text in a request
# (a backup under C:\Users\José, a conversation named with an emoji) arrived
# garbled.  Set the encoding here, before anything is read or written.  A byte
# that isn't UTF-8 becomes U+FFFD rather than ending the engine.  (Tests that
# import this module may have swapped the streams for ones without reconfigure.)
for _stream, _errors in ((sys.stdin, "replace"), (sys.stdout, "strict"), (sys.stderr, "backslashreplace")):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors=_errors)

# ── Stdout guard ──────────────────────────────────────────────────────────────
# JSON-RPC uses stdout as its transport channel.  Any non-JSON text printed to
# stdout by third-party libraries (e.g. "WARN: decrypted N bytes…" from
# iphone_backup_decrypt) corrupts the protocol and causes Electron to fail to
# parse responses.  Fix: save the real stdout, then replace sys.stdout with
# stderr so that all incidental library output is harmlessly redirected.  The
# four places in this file that legitimately emit JSON-RPC write directly to
# _rpc_out instead of relying on print().
_rpc_out = sys.stdout
sys.stdout = sys.stderr


_LOG_PATH = os.environ.get('OPENEXTRACT_LOG_PATH') or os.path.join(tempfile.gettempdir(), 'python_log.txt')

# Least time between two open.progress notifications (see _open_progress).
_OPEN_PROGRESS_SECONDS = 1.0


# Calls the app makes every second while a screen is open: a log line each would bury the rest.
_ASKED_EVERY_SECOND = {"backup.connected_devices"}

# For a call whose error has no words of its own, as asyncio's CancelledError.
_NO_WORDS = "OpenExtract couldn't finish that. Please try again."
# For a damaged database, whose errors are SQLite's own.
_DAMAGED = "This part of the backup could not be read. The backup may be incomplete or damaged."


def _tlog(msg: str) -> None:
    """Append a timestamped line to the log file."""
    try:
        with open(_LOG_PATH, "a", encoding="utf-8") as f:
            f.write(f"[TIMING {time.strftime('%H:%M:%S')}] {msg}\n")
    except Exception:
        pass


def _log_rpc_error(method, message: str) -> None:
    """Note a failed call in the log as "[RPC ERROR] ...", the entries feedback reports include."""
    try:
        with open(_LOG_PATH, "a", encoding="utf-8") as f:
            f.write(f"[RPC ERROR] {method}: {message}\n")
    except Exception:
        pass
    print(f"[RPC ERROR] {method}: {message}", file=sys.stderr, flush=True)


# ── Sending a result ──────────────────────────────────────────────────────────
# A result that json can't write used to end the engine: json.dumps raised outside
# handle_request's try, so the process exited and took every call waiting
# behind it along (in-app reports OE-26 to OE-28: an iOS 6 backup's photos
# came back with their UUIDs as raw bytes). Now raw bytes go as text, and a
# result that still can't be written becomes an error naming the method.

def _bytes_as_text(raw: bytes) -> str:
    """Raw bytes for JSON: the text they hold when they are UTF-8 text, else hex."""
    try:
        text = raw.decode("utf-8").rstrip("\x00")
    except UnicodeDecodeError:
        return raw.hex()
    if any(ch < " " and ch not in "\t\n\r" for ch in text):
        return raw.hex()  # binary that happens to be valid UTF-8
    return text


def _without_bytes(value, path: str, found: dict):
    """``value`` with every bytes object in it turned into text.

    Counts each place one was found in ``found``, by a path like
    ``result.photos[].uuid`` (list positions left out, so a list is one place).
    """
    if isinstance(value, (bytes, bytearray, memoryview)):
        found[path] = found.get(path, 0) + 1
        return _bytes_as_text(bytes(value))
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            if isinstance(key, (bytes, bytearray, memoryview)):
                key = _bytes_as_text(bytes(key))
            out[key] = _without_bytes(item, f"{path}.{key}" if path else str(key), found)
        return out
    if isinstance(value, (list, tuple)):
        return [_without_bytes(item, f"{path}[]", found) for item in value]
    return value


def encode_response(response: dict, method=None) -> str:
    """One JSON-RPC response as a line of JSON. Never raises.

    A result holding raw bytes is sent with them as text, and the log says
    where they were so the reader that returned them can be fixed. A result
    that still can't be written (an object json doesn't know) is replaced by
    a JSON-RPC error that names the method, and the engine carries on.
    """
    try:
        return json.dumps(response)
    except (TypeError, ValueError, RecursionError):
        pass
    found: dict = {}
    try:
        return_line = json.dumps(_without_bytes(response, "", found))
        failure = None
    except Exception as e:  # noqa: BLE001  anything at all: the engine must answer
        return_line, failure = None, e
    if found:
        places = ", ".join(p + (f" ({n} values)" if n > 1 else "") for p, n in found.items())
        _log_rpc_error(method, f"sent raw bytes as text at {places}")
    if failure is None:
        return return_line
    _log_rpc_error(method, f"couldn't send the result: {type(failure).__name__}: {failure}")
    error = {
        "code": -32603,
        "message": f"OpenExtract couldn't send the result of {method}: {type(failure).__name__}: {failure}",
    }
    try:
        return json.dumps({"id": response.get("id"), "error": error})
    except (TypeError, ValueError):
        return json.dumps({"id": None, "error": error})

from backup import BackupManager  # noqa: E402
from backup_days import backup_days  # noqa: E402
from app_copies import remove_stale_temp_dirs  # noqa: E402
from ios_backup_core.db import is_io_error  # noqa: E402
try:
    from ios_backup_core.backup import TEMP_DIR_PREFIX as _DECRYPTED_COPIES_PREFIX  # noqa: E402
except ImportError:  # an ios-backup-core from before it put the process id in the name
    _DECRYPTED_COPIES_PREFIX = "iosbackup_"
from messages import MessageExtractor, PdfFolder  # noqa: E402
from contacts import ContactResolver  # noqa: E402
from photos import PhotoExtractor  # noqa: E402
from voicemail import VoicemailExtractor  # noqa: E402
from calls import CallExtractor  # noqa: E402
from notes import NoteExtractor  # noqa: E402
from browser_history import BrowserHistoryExtractor  # noqa: E402
from whatsapp import WhatsAppExtractor  # noqa: E402
from podcasts import PodcastExtractor  # noqa: E402
from files_app import FilesExtractor  # noqa: E402
from voice_memos import VoiceMemoExtractor  # noqa: E402
from calendar_events import CalendarExtractor  # noqa: E402
from message_recovery import MessageRecoveryExtractor  # noqa: E402
from device_backup import DeviceBackupManager  # noqa: E402
from stats import StatsComputer  # noqa: E402
from year_counts import YearCounter  # noqa: E402
from bundle import BundleExporter  # noqa: E402
from everything_plan import EverythingPlan  # noqa: E402
from export_progress import ChatSaveProgress, between_steps  # noqa: E402
from person_export import PersonExporter  # noqa: E402
from chat_media import ChatMedia  # noqa: E402
from save_files import SaveStopped, make_folder, new_page, out_of_space, write_error  # noqa: E402
from stuck_stack import StackOnTimeout  # noqa: E402
import backup_files  # noqa: E402
import missing_data  # noqa: E402
import older_backups  # noqa: E402
import trash_backup  # noqa: E402
import build_info  # noqa: E402


def is_save(method: str) -> bool:
    """Whether a method writes into a folder or file the person chose: every one of these stops on
    a full drive in plain words (save_files.py; python/tests/test_saves_on_a_full_drive.py)."""
    return method.startswith(("export_", "save_", "write_"))


# What a screen asks for, which the engine answers between two files of a save (_answer_meanwhile).
# They only read. Anything else waits for the save to end: another save, a backup of an iPhone, and
# opening a backup, as one of the same iPhone would close the one being saved from.
_FOR_SCREENS = ("list_", "get_", "search_", "count_", "check_")
_FOR_SCREENS_TOO = {"ping", "recover_messages", "plan_everything"}
# Not for anyone who's waiting: the app runs it by itself once a backup is open, and it takes minutes.
_NOT_FOR_SCREENS = {"check_backup_files"}
# A screen asks for one thing after another, each as soon as it has the one before
_NEXT_WITHIN_SECONDS = 0.03
# The most at one go, so that a save moves on however much is asked
_MEANWHILE_SECONDS = 1.0


def _is_for_a_screen(request) -> bool:
    method = request.get("method") if isinstance(request, dict) else None
    return isinstance(method, str) and method not in _NOT_FOR_SCREENS and (
        method in _FOR_SCREENS_TOO or method.startswith(_FOR_SCREENS))


class SidecarServer:
    def __init__(self):
        # Requests as they come in, which a thread of their own reads (run), those put off until a save is
        # over, and the time limit of the call being worked on
        self._requests: queue.SimpleQueue = queue.SimpleQueue()
        self._later: collections.deque = collections.deque()
        self._limit_ms = None
        self._answering_meanwhile = False
        # Where the engine is, in the log, when a call runs past the app's time limit (OE-354).
        self._stack_on_timeout = StackOnTimeout(_LOG_PATH)
        self.backup_manager = BackupManager()
        # The app stops an engine by killing it, so an engine never removes the folder
        # ios-backup-core decrypts an encrypted backup's files into ("iosbackup_<process
        # id>-…"): remove those of engines that have ended, which hold their decrypted
        # files, before they fill the temp folder (in-app report OE-270).
        remove_stale_temp_dirs(_DECRYPTED_COPIES_PREFIX)
        self.message_extractor = MessageExtractor()
        self.contact_resolver = ContactResolver()
        self.photo_extractor = PhotoExtractor()
        self.voicemail_extractor = VoicemailExtractor()
        self.call_extractor = CallExtractor()
        self.note_extractor = NoteExtractor()
        self.browser_history_extractor = BrowserHistoryExtractor()
        self.whatsapp_extractor = WhatsAppExtractor()
        self.podcast_extractor = PodcastExtractor()
        self.voice_memo_extractor = VoiceMemoExtractor()
        self.calendar_extractor = CalendarExtractor()
        self.files_extractor = FilesExtractor()
        self.message_recovery_extractor = MessageRecoveryExtractor()
        self.device_backup_manager = DeviceBackupManager()
        self.stats_computer = StatsComputer(
            self.photo_extractor, self.whatsapp_extractor, self.podcast_extractor,
            voice_memo_extractor=self.voice_memo_extractor, calendar_extractor=self.calendar_extractor,
            files_extractor=self.files_extractor, browser_history_extractor=self.browser_history_extractor,
        )
        self.year_counter = YearCounter(
            self.message_extractor, self.photo_extractor, self.call_extractor,
            self.note_extractor, self.browser_history_extractor, self.whatsapp_extractor,
        )
        self.bundle_exporter = BundleExporter(
            self.message_extractor, self.call_extractor, self.voicemail_extractor, self.photo_extractor,
        )
        self.person_exporter = PersonExporter(
            self.message_extractor, self.whatsapp_extractor, self.call_extractor, self.voicemail_extractor,
            self.note_extractor,
        )

        # A chat's files together (a chat's Media view), for Messages and WhatsApp
        self.chat_media = ChatMedia(self.message_extractor, self.whatsapp_extractor)

        # Method dispatch table
        self.methods = {
            "ping": self.ping,
            "list_backups": self.list_backups,
            "open_backup": self.open_backup,
            "validate_password": self.validate_password,
            "get_backup_size": self.get_backup_size,
            "check_backup_files": self.check_backup_files,
            "list_conversations": self.list_conversations,
            "get_messages": self.get_messages,
            "get_attachment": self.get_attachment,
            "get_message_offset": self.get_message_offset,
            "count_messages": self.count_messages,
            "search_messages": self.search_messages,
            "list_albums": self.list_albums,
            "list_photos": self.list_photos,
            "list_photo_people": self.list_photo_people,
            "get_face_thumbnail": self.get_face_thumbnail,
            "get_photo_thumbnail": self.get_photo_thumbnail,
            "get_photo": self.get_photo,
            "get_photo_path": self.get_photo_path,
            "get_photo_metadata": self.get_photo_metadata,
            "list_voicemails": self.list_voicemails,
            "get_voicemail_audio": self.get_voicemail_audio,
            "check_voicemail": self.check_voicemail,
            "check_missing": self.check_missing,
            "list_calls": self.list_calls,
            "list_contacts": self.list_contacts,
            "list_notes": self.list_notes,
            "export_conversation": self.export_conversation,
            "export_conversations": self.export_conversations,
            "export_photos": self.export_photos,
            "export_voicemails": self.export_voicemails,
            "export_calls": self.export_calls,
            "export_notes": self.export_notes,
            # Data bundle: a documented export any tool can read (docs/BUNDLE.md)
            "export_bundle": self.export_bundle,
            # Everything with one person (the People screen's Save)
            "export_person": self.export_person,
            # Browser history
            "list_browser_history": self.list_browser_history,
            "export_browser_history": self.export_browser_history,
            # WhatsApp: its own methods, because its ids overlap with Messages'
            "list_whatsapp_chats": self.list_whatsapp_chats,
            "get_whatsapp_messages": self.get_whatsapp_messages,
            "get_whatsapp_message_offset": self.get_whatsapp_message_offset,
            "count_whatsapp_messages": self.count_whatsapp_messages,
            "search_whatsapp_messages": self.search_whatsapp_messages,
            "get_whatsapp_attachment": self.get_whatsapp_attachment,
            "export_whatsapp_chat": self.export_whatsapp_chat,
            "export_whatsapp_chats": self.export_whatsapp_chats,
            # Every file in one chat, Messages or WhatsApp ("source"), and saving them
            "list_chat_media": self.list_chat_media,
            "save_chat_media": self.save_chat_media,
            # Only the photos and videos of several chats, or of one person, as files in one folder
            "count_chat_pictures": self.count_chat_pictures,
            "save_chat_pictures": self.save_chat_pictures,
            # How a PDF save of conversations or WhatsApp chats splits by year (pdf_parts.py)
            "plan_pdf_parts": self.plan_pdf_parts,
            # What Save everything would write, and the room it needs (everything_plan.py)
            "plan_everything": self.plan_everything,
            # Podcasts
            "list_podcasts": self.list_podcasts,
            "list_podcast_episodes": self.list_podcast_episodes,
            "export_podcasts": self.export_podcasts,
            # Voice Memos
            "list_voice_memos": self.list_voice_memos,
            "get_voice_memo_audio": self.get_voice_memo_audio,
            "get_voice_memo_transcript": self.get_voice_memo_transcript,
            "export_voice_memos": self.export_voice_memos,
            # Calendar
            "list_calendars": self.list_calendars,
            "list_calendar_events": self.list_calendar_events,
            "export_calendar": self.export_calendar,
            # Files: the Files app's own files (On My iPhone)
            "list_files": self.list_files,
            "get_file": self.get_file,
            "export_files": self.export_files,
            # Record recovery
            "recover_messages": self.recover_messages,
            "export_recovered_messages": self.export_recovered_messages,
            # Utility
            "write_file": self.write_file,
            # Aggregate stats
            "get_aggregate_stats": self.get_aggregate_stats,
            "get_backup_stats": self.get_backup_stats,
            # Year view
            "get_year_counts": self.get_year_counts,
            "get_backup_days": self.get_backup_days,
            "get_messages_on_day": self.get_messages_on_day,
            # Live device backup
            "backup.list_devices": self.backup_list_devices,
            "backup.connected_devices": self.backup_connected_devices,
            "backup.install_device_support": self.backup_install_device_support,
            "backup.pair_device": self.backup_pair_device,
            "backup.start": self.backup_start,
            # Older backups beside the open one: these only look (older_backups.py)
            "backup.list_older": self.backup_list_older,
            "backup.check_older": self.backup_check_older,
            # Any backup on the app's list to the Trash: these only look, or let go (trash_backup.py)
            "backup.check_trash": self.backup_check_trash,
            "backup.release_folder": self.backup_release_folder,
        }

    # ── Notification helpers ──────────────────────────────────────────────────

    def send_notification(self, method: str, params: dict) -> None:
        """
        Write a JSON-RPC *notification* (no id field) directly to stdout.

        Notifications are one-way messages pushed from the sidecar to Electron
        *during* a long-running request.  Unlike responses they carry no id and
        are never matched against a pending request — Electron's sidecar.ts
        routes them to a separate notificationHandler callback instead.

        This is used by backup.start to stream real-time progress events while
        the backup RPC call is still in progress, by saves (export.progress), and
        while a video is copied out of the backup to open it (open.progress).
        """
        notification = {"jsonrpc": "2.0", "method": method, "params": params}
        _rpc_out.write(json.dumps(notification) + "\n")
        _rpc_out.flush()
        # The app starts the call's time limit over (electron/sidecar.ts), so the stack waits as long again.
        self._stack_on_timeout.progress()

    def _export_progress(self, kind: str):
        """
        A progress callback for a save that streams it to Electron:
            { "jsonrpc":"2.0", "method":"export.progress",
              "params": { "kind": "photos", "done": int, "total": int, "failed": int } }

        kind says which save it is, for the app's progress card (src/lib/saving.ts).
        """
        def notify(done: int, total: int, failed: int) -> None:
            self.send_notification("export.progress", {
                "kind": kind, "done": done, "total": total, "failed": failed,
            })
        return notify

    def _chat_progress(self, kind: str, chats: int = 1, read_first: bool = False) -> ChatSaveProgress:
        """
        Progress for saving chats (kind "messages" or "whatsapp"), or planning their PDF. It goes out as
            { "jsonrpc":"2.0", "method":"export.progress",
              "params": { "kind": "whatsapp", "done": int, "total": int, "failed": 0,
                          "phase": "reading" | "saving", "chat": int, "chats": int, "percent": int } }

        Each one starts the app's time limit for the call over (electron/sidecar.ts).
        """
        def notify(update: dict) -> None:
            self.send_notification("export.progress", {"kind": kind, "failed": 0, **update})
        return ChatSaveProgress(notify, chats, read_first)

    def _open_progress(self, kind: str):
        """
        A progress callback for copying a file out of the backup so another app can open it:
            { "jsonrpc":"2.0", "method":"open.progress",
              "params": { "kind": "photos", "done": bytes, "total": bytes } }

        At most one every _OPEN_PROGRESS_SECONDS, and none for a copy quicker
        than that. A long video from a slow drive can take longer to copy than
        the app waits for an answer; each of these starts that wait over
        (electron/sidecar.ts), as export.progress does for a save.
        """
        last = [time.monotonic()]

        def notify(done: int, total: int) -> None:
            now = time.monotonic()
            if now - last[0] < _OPEN_PROGRESS_SECONDS:
                return
            last[0] = now
            self.send_notification("open.progress", {"kind": kind, "done": done, "total": total})
        return notify

    # ── RPC method handlers ───────────────────────────────────────────────────

    def ping(self, params):
        """The engine is up. ``version`` is the app's (build_info.py); "unknown" if it can't be told."""
        return {"status": "ok", "version": build_info.app_version() or "unknown"}

    def write_file(self, params):
        """Write text content to a file path (replacing a file there). Used by timeline export.

        The file gets its name once it's whole; no room raises SaveStopped (save_files.py).
        """
        file_path = params["path"]
        content = params["content"]
        make_folder(os.path.dirname(file_path))
        with new_page(file_path) as f:
            f.write(content)
        return {"status": "ok", "path": file_path}

    def list_backups(self, params):
        custom_path = params.get("path")
        return self.backup_manager.list_backups(custom_path=custom_path)

    def open_backup(self, params):
        udid = params["udid"]
        password = params.get("password")
        backup_dir = params.get("backup_dir")
        # Clear cached contacts so they are reloaded from the (re)opened backup, and thumbnails:
        # another backup of the same iPhone can have other people and other photos under the
        # same ids (OE-404)
        self.contact_resolver.clear_cache()
        self.photo_extractor.clear_thumbnails()
        # WhatsApp's names and file list too (a reopened backup is a new
        # accessor anyway; this keeps a backup made again in place honest)
        self.whatsapp_extractor.clear_cache()
        # An older backup that was looked at first mustn't stay open: it may be moved to the
        # Trash from inside this one (older_backups.py).
        self.message_extractor.close_databases()
        return self.backup_manager.open_backup(udid, password=password, backup_dir=backup_dir)

    def validate_password(self, params):
        udid = params["udid"]
        password = params["password"]
        backup_dir = params.get("backup_dir")
        return self.backup_manager.validate_password(udid, password, backup_dir=backup_dir)

    def get_backup_size(self, params):
        backup_dir = params["backup_dir"]
        return self.backup_manager.get_backup_size(backup_dir)

    def check_backup_files(self, params):
        """How many of the files the open backup lists aren't in its folder (OE-102).

        A separate call from open_backup, so opening doesn't wait for it: it reads the
        whole folder once (backup_files.py), and the app asks after the backup is open.
        """
        backup = self.backup_manager.get_open_backup(params["udid"])
        return backup_files.missing_files(backup)

    def list_conversations(self, params):
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.message_extractor.list_conversations(backup, contacts)

    def get_messages(self, params):
        udid = params["udid"]
        chat_id = params["chat_id"]
        offset = params.get("offset", 0)
        limit = params.get("limit", 50)
        date_from = params.get("date_from")
        date_to = params.get("date_to")
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.message_extractor.get_messages(
            backup, chat_id, contacts, offset, limit, date_from, date_to
        )

    def get_attachment(self, params):
        """A Messages attachment as base64; a picture's thumbnail (thumbnail); or a copy on disk to open or play (as_file).

        A long video copied out of the backup reports open.progress as it goes,
        so the app keeps waiting (messages.py: get_attachment).
        """
        udid = params["udid"]
        attachment_id = params["attachment_id"]
        thumbnail = bool(params.get("thumbnail", False))
        as_file = bool(params.get("as_file", False))
        backup = self.backup_manager.get_open_backup(udid)
        return self.message_extractor.get_attachment(
            backup, attachment_id, thumbnail=thumbnail, as_file=as_file,
            on_progress=self._open_progress("messages") if as_file else None,
        )

    def get_message_offset(self, params):
        """Where one message sits in its conversation, for opening the conversation at it."""
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.message_extractor.get_message_offset(backup, params["chat_id"], params["message_id"])

    def count_messages(self, params):
        """How many messages each of ``chat_ids`` has from date_from to date_to (see _count_in_dates)."""
        return self._count_in_dates(self.message_extractor, params)

    def _count_in_dates(self, extractor, params):
        """``{"counts": {chat_id: messages}}`` for the dates the screen shows.

        A chat list knows a chat's last date and its whole count, which don't say whether it
        has anything between two dates (OE-403). Each count is what a page of that chat gives
        for the same dates, so the list, the open chat and a save of it agree: Messages'
        without the reactions (message_counts.py). A chat that couldn't be counted is left out.
        """
        backup = self.backup_manager.get_open_backup(params["udid"])
        counts = {}
        for chat_id in params["chat_ids"]:
            page = extractor.get_messages(backup, chat_id, {}, 0, 0, params.get("date_from"), params.get("date_to"))
            if not page.get("error") and page.get("total") is not None:
                counts[chat_id] = page.get("message_total", page["total"])
        return {"counts": counts}

    def search_messages(self, params):
        udid = params["udid"]
        query = params["query"]
        chat_id = params.get("chat_id")
        date_from = params.get("date_from")
        date_to = params.get("date_to")
        limit = params.get("limit", 5000)
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.message_extractor.search_messages(
            backup, query, contacts, chat_id, date_from=date_from, date_to=date_to, limit=limit
        )

    def list_albums(self, params):
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.photo_extractor.list_albums(backup)

    def list_photos(self, params):
        """A page of the photos in album_id (All Photos when it's left out). date_from and
        date_to (Unix seconds, date_to left out) keep the ones taken in that time, and
        person_ids (with person_match "any" or "all") the ones with those people on, and
        favorites the favorites."""
        udid = params["udid"]
        offset = params.get("offset", 0)
        limit = params.get("limit", 100)
        album_id = params.get("album_id")
        backup = self.backup_manager.get_open_backup(udid)
        return self.photo_extractor.list_photos(backup, offset, limit, album_id,
                                                date_from=params.get("date_from"),
                                                date_to=params.get("date_to"),
                                                person_ids=params.get("person_ids"),
                                                person_match=params.get("person_match") or "any",
                                                favorites=bool(params.get("favorites")))

    def list_photo_people(self, params):
        """The People album: the groups the iPhone's Photos app made of the faces it found (photos.py)."""
        backup = self.backup_manager.get_open_backup(params["udid"])
        return self.photo_extractor.list_photo_people(backup)

    def get_face_thumbnail(self, params):
        """Someone from list_photo_people's ``face``, as a square JPEG: ``{data, mime_type}`` or ``{error}``.

        Takes the face as given: ``file_hash`` and Photos' face box (``center_x``, ``center_y``,
        ``size``), or its ``body`` box when it has no face box.
        """
        backup = self.backup_manager.get_open_backup(params["udid"])

        def number(name):
            value = params.get(name)
            return float(value) if value is not None else None

        body = params.get("body")
        return self.photo_extractor.get_face_thumbnail(
            backup, params["file_hash"], number("center_x"), number("center_y"), number("size"),
            int(params.get("px", 96)), body=body if isinstance(body, dict) else None)

    def get_photo_metadata(self, params):
        udid = params["udid"]
        asset_uuid = params["asset_uuid"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.photo_extractor.get_photo_metadata(backup, asset_uuid)

    def get_photo_thumbnail(self, params):
        udid = params["udid"]
        file_hash = params["file_hash"]
        size = params.get("size", 200)
        backup = self.backup_manager.get_open_backup(udid)
        return self.photo_extractor.get_thumbnail(backup, file_hash, size)

    def get_photo(self, params):
        udid = params["udid"]
        file_hash = params["file_hash"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.photo_extractor.get_photo(backup, file_hash)

    def get_photo_path(self, params):
        """A photo or video as a file another app can open: ``{path, filename, openable}``, or ``{error}``.

        Never a path inside an unencrypted backup's folder, where the file has
        no extension: it is copied out under its own name first
        (photos.py: get_file_for_app). The app opens it only if ``openable``.
        """
        udid = params["udid"]
        file_hash = params["file_hash"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.photo_extractor.get_file_for_app(backup, file_hash, self._open_progress("photos"))

    def list_voicemails(self, params):
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.voicemail_extractor.list_voicemails(
            backup, contacts, include_deleted=bool(params.get("include_deleted")),
        )

    def check_voicemail(self, params):
        """How the open backup keeps voicemail, as counts only (voicemail.py check_voicemail).

        The Voicemail screen asks after its list loads; the counts go into the activity
        log and into a problem report about Voicemail, never anything else.
        """
        backup = self.backup_manager.get_open_backup(params["udid"])
        return self.voicemail_extractor.check_voicemail(backup, leftovers=True)

    def check_missing(self, params):
        """What the open backup knows of but doesn't have: voicemails, files sent in chats, and
        photos only in iCloud (missing_data.py). Asked once the backup is open, so opening
        doesn't wait for it.
        """
        backup = self.backup_manager.get_open_backup(params["udid"])
        contacts = self.contact_resolver.load_contacts(backup)
        return missing_data.check_missing(
            backup, contacts, voicemail=self.voicemail_extractor, messages=self.message_extractor,
            whatsapp=self.whatsapp_extractor, photos=self.photo_extractor)

    def get_voicemail_audio(self, params):
        udid = params["udid"]
        voicemail_id = params["voicemail_id"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.voicemail_extractor.get_audio(backup, voicemail_id)

    def list_calls(self, params):
        udid = params["udid"]
        offset = params.get("offset", 0)
        limit = params.get("limit", 100)
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.call_extractor.list_calls(backup, contacts, offset, limit)

    def list_contacts(self, params):
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.contact_resolver.list_contacts(backup)

    def list_notes(self, params):
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.note_extractor.list_notes(backup)

    @staticmethod
    def _beside_pdf(params):
        """For a PDF: ``media_dir``, the folder it goes in, which also gets the files it can't show, and
        ``media_unfinished``, what their folder's name ends in until the PDF is there (messages.PdfFolder)."""
        folder = params.get("media_dir")
        return PdfFolder(folder, params.get("media_unfinished") or "") if folder else None

    def export_conversation(self, params):
        udid = params["udid"]
        chat_id = params["chat_id"]
        fmt = params.get("format", "txt")
        output_dir = params.get("output_dir", ".")
        date_from = params.get("date_from")
        date_to = params.get("date_to")
        query = params.get("query")
        display_name = params.get("display_name")
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.message_extractor.export_conversation(
            backup, chat_id, contacts, fmt, output_dir,
            date_from=date_from, date_to=date_to, query=query,
            display_name=display_name, part=params.get("part"),
            progress=self._chat_progress("messages"), message_ids=params.get("message_ids"),
            beside=self._beside_pdf(params),
        )

    def export_conversations(self, params):
        udid = params["udid"]
        chat_ids = params["chat_ids"]
        conversation_names = params.get("conversation_names", {})
        fmt = params.get("format", "txt")
        output_dir = params.get("output_dir", ".")
        mode = params.get("mode", "separate")
        date_from = params.get("date_from")
        date_to = params.get("date_to")
        query = params.get("query")
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        # conversation_names comes as JSON object with string keys; convert to int keys
        conv_names = {int(k): v for k, v in conversation_names.items()}
        return self.message_extractor.export_conversations(
            backup, chat_ids, conv_names, contacts, fmt, output_dir,
            mode=mode, date_from=date_from, date_to=date_to, query=query, part=params.get("part"),
            progress=self._chat_progress("messages", len(chat_ids), mode == "merged"),
            message_ids=params.get("message_ids"), beside=self._beside_pdf(params),
        )

    def export_photos(self, params):
        udid = params["udid"]
        output_dir = params["output_dir"]
        options = params.get("options", {})
        # Backwards-compat: honour flat include_videos param if no options dict
        if not options and "include_videos" in params:
            options = {"include_videos": params["include_videos"]}
        backup = self.backup_manager.get_open_backup(udid)
        return self.photo_extractor.export_photos(
            backup, output_dir, options, on_progress=self._export_progress("photos")
        )

    def export_voicemails(self, params):
        udid = params["udid"]
        output_dir = params["output_dir"]
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        # voicemail_ids: what the screen shows (one list, a search); without, every voicemail
        return self.voicemail_extractor.export_voicemails(backup, contacts, output_dir,
                                                          voicemail_ids=params.get("voicemail_ids"),
                                                          folder_name=params.get("folder_name"),
                                                          on_progress=self._export_progress("voicemail"))

    def export_calls(self, params):
        """Every call, as format 'csv' (default), 'html', 'txt' or 'pdf_source'
        (Electron prints that to a PDF). Returns {success, path, file, count}."""
        udid = params["udid"]
        output_dir = params["output_dir"]
        fmt = params.get("format", "csv")
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        # call_ids: what the screen shows (a search); without, every call
        return self.call_extractor.export_calls(backup, contacts, output_dir, fmt, call_ids=params.get("call_ids"))

    def export_notes(self, params):
        """The notes in note_ids (every note when it's left out), one file each
        (mode 'separate', the default) or all in one (mode 'merged'), as format
        'pdf_source' (Electron prints it), 'html', 'txt' or 'pdf' (reportlab).
        Returns {status, exported, files, count} and, merged, file."""
        udid = params["udid"]
        note_ids = params.get("note_ids")
        fmt = params.get("format", "pdf")
        mode = params.get("mode", "separate")
        output_dir = params["output_dir"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.note_extractor.export_notes(backup, note_ids, fmt, output_dir, mode,
                                                on_progress=self._export_progress("notes"))

    def export_bundle(self, params):
        """Save an OpenExtract Bundle (docs/BUNDLE.md) into a new folder in output_dir.

        params: output_dir; types (list, default all of bundle.TYPES); files
        ({"attachments", "voicemail_audio", "photos"}: which files to copy in);
        time_zone (the computer's IANA zone, recorded in manifest.json).
        Progress goes out as export.progress with kind "bundle". Returns
        { path, schema_version, files, counts, errors, failed_files }.
        """
        udid = params["udid"]
        output_dir = params["output_dir"]
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.bundle_exporter.export(
            backup, contacts, lambda: self.contact_resolver.list_contacts(backup), output_dir,
            types=params.get("types"), files=params.get("files"), time_zone=params.get("time_zone"),
            on_progress=self._export_progress("bundle"),
        )

    def export_person(self, params):
        """Save everything with one person: whole Messages and WhatsApp chats, calls, voicemails and
        shared notes, merged by date, with every original file copied beside the save
        (python/person_export.py).

        params: output_dir; format ("html", "pdf_source", "csv" or "txt"); display_name;
        chat_ids (sms.db chats) with conversation_names; whatsapp_chat_ids (ChatStorage chats,
        never mixed with sms.db's: the ids overlap) with whatsapp_names; call_ids (as list_calls
        gives them: 12, "ft_3", "vm_74"); voicemail_ids; note_ids (shared notes); message_ids and
        whatsapp_message_ids (when given, only those messages of the chats; absent, whole chats);
        media_dir (pdf_source: the folder the PDF goes in, which also gets the originals) and
        media_unfinished (what their folder's name ends in until the PDF is there).
        Progress goes out as export.progress with kind "person". Returns { file, message_count, counts, media, errors, media_folder? }.
        """
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.person_exporter.export(
            backup, contacts, params.get("output_dir"), params.get("format"),
            display_name=params.get("display_name"),
            chat_ids=params.get("chat_ids") or [],
            conversation_names=params.get("conversation_names") or {},
            whatsapp_chat_ids=params.get("whatsapp_chat_ids") or [],
            whatsapp_names=params.get("whatsapp_names") or {},
            call_ids=params.get("call_ids") or [],
            voicemail_ids=params.get("voicemail_ids") or [],
            note_ids=params.get("note_ids") or [],
            # Only some of the chats' messages, when the screen picked them out; absent, whole chats
            message_ids=params.get("message_ids"),
            whatsapp_message_ids=params.get("whatsapp_message_ids"),
            beside=self._beside_pdf(params),
            on_progress=self._export_progress("person"),
        )

    # ── Browser history ──────────────────────────────────────────────────────

    def list_browser_history(self, params):
        udid = params["udid"]
        browser = params.get("browser", "all")
        offset = params.get("offset", 0)
        limit = params.get("limit", 0)
        backup = self.backup_manager.get_open_backup(udid)
        return self.browser_history_extractor.list_browser_history(
            backup, browser, offset, limit
        )

    def export_browser_history(self, params):
        """Every visit (browser 'all', 'safari' or 'firefox'), as format 'csv'
        (default), 'html', 'txt' or 'pdf_source'. Returns {success, path, file, count}."""
        udid = params["udid"]
        output_dir = params["output_dir"]
        browser = params.get("browser", "all")
        fmt = params.get("format", "csv")
        backup = self.backup_manager.get_open_backup(udid)
        # visit_ids: what the screen shows (a browser, a day, a site, a search); without, every visit
        return self.browser_history_extractor.export_browser_history(
            backup, output_dir, browser, fmt, visit_ids=params.get("visit_ids")
        )

    # ── WhatsApp ─────────────────────────────────────────────────────────────
    # ChatStorage.sqlite's ids overlap with sms.db's, so none of these may be
    # handed a Messages id, and no Messages method a WhatsApp one.

    def list_whatsapp_chats(self, params):
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.whatsapp_extractor.list_conversations(backup, contacts)

    def get_whatsapp_messages(self, params):
        """One page of a chat, in arrival order (each message's ``sort``), newest page first."""
        udid = params["udid"]
        chat_id = params["chat_id"]
        offset = params.get("offset", 0)
        limit = params.get("limit", 50)
        date_from = params.get("date_from")
        date_to = params.get("date_to")
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.whatsapp_extractor.get_messages(
            backup, chat_id, contacts, offset, limit, date_from, date_to
        )

    def get_whatsapp_message_offset(self, params):
        """Where one message sits in its chat, for opening the chat at it."""
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.whatsapp_extractor.get_message_offset(backup, params["chat_id"], params["message_id"])

    def count_whatsapp_messages(self, params):
        """How many messages each of ``chat_ids`` has from date_from to date_to (see _count_in_dates)."""
        return self._count_in_dates(self.whatsapp_extractor, params)

    def search_whatsapp_messages(self, params):
        udid = params["udid"]
        query = params["query"]
        chat_id = params.get("chat_id")
        date_from = params.get("date_from")
        date_to = params.get("date_to")
        limit = params.get("limit", 5000)
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.whatsapp_extractor.search_messages(
            backup, query, contacts, chat_id, date_from=date_from, date_to=date_to, limit=limit
        )

    def get_whatsapp_attachment(self, params):
        """A media file as base64, or (as_file) a copy on disk to open in another app.

        thumbnail: WhatsApp's stored thumbnail; with from_photo, for a photo, a sharp
        one made from the photo itself (whatsapp.py, get_attachment).
        """
        udid = params["udid"]
        attachment_id = params["attachment_id"]
        thumbnail = bool(params.get("thumbnail", False))
        as_file = bool(params.get("as_file", False))
        from_photo = bool(params.get("from_photo", False))
        backup = self.backup_manager.get_open_backup(udid)
        return self.whatsapp_extractor.get_attachment(backup, attachment_id, thumbnail=thumbnail, as_file=as_file,
                                                      from_photo=from_photo)

    # ── A chat's files (Messages or WhatsApp) ────────────────────────────────

    def list_chat_media(self, params):
        """Every file sent in one chat, newest first (chat_media.py).

        params: udid, source ("messages" or "whatsapp": the ids overlap), chat_id,
        date_from/date_to (ISO, optional). Returns {items, total}, each item the
        message's id, date and sender with its attachment as a page of messages has it.
        """
        backup = self.backup_manager.get_open_backup(params["udid"])
        contacts = self.contact_resolver.load_contacts(backup)
        return self.chat_media.list_media(
            backup, contacts, params["source"], params["chat_id"],
            date_from=params.get("date_from"), date_to=params.get("date_to"),
        )

    def save_chat_media(self, params):
        """Copy the chat's files the screen shows (attachment_ids; all of them when left out)
        into "<chat_name> media" in output_dir. Progress goes out as export.progress
        with kind "chat_media". Returns {exported, already_there, not_in_backup, errors, folder}."""
        backup = self.backup_manager.get_open_backup(params["udid"])
        contacts = self.contact_resolver.load_contacts(backup)
        return self.chat_media.save_media(
            backup, contacts, params["source"], params["chat_id"], params["output_dir"],
            chat_name=params.get("chat_name"), attachment_ids=params.get("attachment_ids"),
            date_from=params.get("date_from"), date_to=params.get("date_to"),
            on_progress=self._export_progress("chat_media"),
        )

    def count_chat_pictures(self, params):
        """How many photos and videos save_chat_pictures would save from the same chats (chat_ids and
        whatsapp_chat_ids), dates and messages (message_ids and whatsapp_message_ids), said while
        they're being picked: ``{pictures, not_in_backup, videos, chats}``."""
        backup = self.backup_manager.get_open_backup(params["udid"])
        chats = {source: dict.fromkeys(params.get(ids) or [])
                 for source, ids in (("messages", "chat_ids"), ("whatsapp", "whatsapp_chat_ids"))}
        keep = {source: set(params[ids]) for source, ids in
                (("messages", "message_ids"), ("whatsapp", "whatsapp_message_ids")) if params.get(ids) is not None}
        return self.chat_media.count_pictures(
            backup, self.contact_resolver.load_contacts(backup), chats, message_ids=keep,
            date_from=params.get("date_from"), date_to=params.get("date_to"),
        )

    def save_chat_pictures(self, params):
        """Copy every photo and video sent in some chats into one folder in output_dir, without the
        messages (chat_media.py). With date_from/date_to, those sent between them.

        The chats are named as export_person's: chat_ids and whatsapp_chat_ids (the ids overlap),
        with conversation_names and whatsapp_names, {chat_id: what its files are named by}. When
        given, message_ids and whatsapp_message_ids keep only those messages' files.
        display_name: whose they are, for the folder's name (one person's); left out, the app's.
        Progress goes out as export.progress, with kind "chat_lookup" while the chats are looked
        through and then "chat_pictures". Returns {exported, already_there, not_in_backup,
        errors, videos, chats, folder}.
        """
        backup = self.backup_manager.get_open_backup(params["udid"])
        contacts = self.contact_resolver.load_contacts(backup)
        chats, keep = {}, {}
        for source, ids, names, messages in (
            ("messages", "chat_ids", "conversation_names", "message_ids"),
            ("whatsapp", "whatsapp_chat_ids", "whatsapp_names", "whatsapp_message_ids"),
        ):
            named = {int(k): v for k, v in (params.get(names) or {}).items()}  # a JSON object has string keys
            chats[source] = {chat_id: named.get(chat_id) for chat_id in params.get(ids) or []}
            if params.get(messages) is not None:
                keep[source] = set(params[messages])
        return self.chat_media.save_pictures(
            backup, contacts, chats, params["output_dir"], whose=params.get("display_name"), message_ids=keep,
            date_from=params.get("date_from"), date_to=params.get("date_to"),
            on_looking=self._export_progress("chat_lookup"), on_progress=self._export_progress("chat_pictures"),
        )

    def export_whatsapp_chat(self, params):
        udid = params["udid"]
        chat_id = params["chat_id"]
        fmt = params.get("format", "txt")
        output_dir = params.get("output_dir", ".")
        date_from = params.get("date_from")
        date_to = params.get("date_to")
        query = params.get("query")
        display_name = params.get("display_name")
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.whatsapp_extractor.export_conversation(
            backup, chat_id, contacts, fmt, output_dir,
            date_from=date_from, date_to=date_to, query=query, display_name=display_name,
            part=params.get("part"), progress=self._chat_progress("whatsapp"),
            message_ids=params.get("message_ids"), beside=self._beside_pdf(params),
        )

    def export_whatsapp_chats(self, params):
        udid = params["udid"]
        chat_ids = params["chat_ids"]
        conversation_names = params.get("conversation_names", {})
        fmt = params.get("format", "txt")
        output_dir = params.get("output_dir", ".")
        mode = params.get("mode", "separate")
        date_from = params.get("date_from")
        date_to = params.get("date_to")
        query = params.get("query")
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        # conversation_names comes as a JSON object with string keys
        names = {int(k): v for k, v in conversation_names.items()}
        return self.whatsapp_extractor.export_conversations(
            backup, chat_ids, names, contacts, fmt, output_dir,
            mode=mode, date_from=date_from, date_to=date_to, query=query, part=params.get("part"),
            progress=self._chat_progress("whatsapp", len(chat_ids), mode == "merged"),
            message_ids=params.get("message_ids"), beside=self._beside_pdf(params),
        )

    def plan_pdf_parts(self, params):
        """Before a PDF save: how many files it should be, split by year when one
        would be too big (pdf_parts.py). ``source`` is "messages" or "whatsapp";
        ``mode`` "merged" plans one file of every chat, anything else one per chat."""
        udid = params["udid"]
        source = params.get("source", "messages")
        if source not in ("messages", "whatsapp"):
            return {"error": f"Unknown source: {source}"}
        chat_ids = [int(c) for c in params.get("chat_ids") or []]
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        extractor = self.whatsapp_extractor if source == "whatsapp" else self.message_extractor
        return extractor.plan_pdf_parts(
            backup, chat_ids, contacts, merged=params.get("mode") == "merged",
            date_from=params.get("date_from"), date_to=params.get("date_to"), query=params.get("query"),
            progress=self._chat_progress(source, len(chat_ids), read_first=True),
            message_ids=params.get("message_ids"),
        )

    def plan_everything(self, params):
        """Before Save everything (src/lib/saveEverything.ts): how many of each kind of data its saves
        will write, about how many bytes, and what they'll have to leave out. Reads only. With ``kind``,
        of that kind alone."""
        backup = self.backup_manager.get_open_backup(params["udid"])
        return EverythingPlan(self).plan(backup, self.contact_resolver.load_contacts(backup), params.get("kind"))

    # ── Podcasts ─────────────────────────────────────────────────────────────
    # The Apple Podcasts library (MTLibrary.sqlite). Episode audio is never in
    # a backup, so nothing here reads any: only shows, listening history and
    # the feed addresses.

    def list_podcasts(self, params):
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.podcast_extractor.list_podcasts(backup)

    def list_podcast_episodes(self, params):
        """Episodes, newest published first: one show's (podcast_id), or every
        show's; only those listened to with listened_only."""
        udid = params["udid"]
        podcast_id = params.get("podcast_id")
        if podcast_id is not None:
            podcast_id = int(podcast_id)
        listened_only = bool(params.get("listened_only", False))
        backup = self.backup_manager.get_open_backup(udid)
        return self.podcast_extractor.list_episodes(backup, podcast_id=podcast_id, listened_only=listened_only)

    def export_podcasts(self, params):
        """Save as OPML (the followed shows, for another podcast app) or CSV (every show and episode)."""
        udid = params["udid"]
        output_dir = params["output_dir"]
        fmt = params.get("format", "opml")
        backup = self.backup_manager.get_open_backup(udid)
        # podcast_ids / episode_ids: what the screen shows; without, every show and episode
        return self.podcast_extractor.export_podcasts(backup, output_dir, fmt, podcast_ids=params.get("podcast_ids"),
                                                      episode_ids=params.get("episode_ids"))

    # ── Voice Memos ──────────────────────────────────────────────────────────
    # The Voice Memos app's recordings (CloudRecordings.db, or the older
    # Recordings.db) and their audio files beside it. A recording kept in
    # iCloud only has no audio in the backup: said calmly, never a failure.

    def list_voice_memos(self, params):
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.voice_memo_extractor.list_voice_memos(backup)

    def get_voice_memo_audio(self, params):
        """One recording's audio as base64, or (as_file) a copy on disk under its own name to open in another app."""
        udid = params["udid"]
        memo_id = params["memo_id"]
        as_file = bool(params.get("as_file", False))
        backup = self.backup_manager.get_open_backup(udid)
        return self.voice_memo_extractor.get_audio(
            backup, memo_id, as_file=as_file, on_progress=self._open_progress("voice_memos") if as_file else None,
        )

    def get_voice_memo_transcript(self, params):
        """The transcript iOS 18+ keeps inside a recording's audio file; text is null when there is none."""
        udid = params["udid"]
        memo_id = params["memo_id"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.voice_memo_extractor.get_transcript(backup, memo_id)

    def export_voice_memos(self, params):
        """Save as audio files (a "Voice Memos" folder; with memo_ids, just those recordings, in that
        folder with in_folder: what the screen shows) or a CSV."""
        udid = params["udid"]
        output_dir = params["output_dir"]
        fmt = params.get("format", "recordings")
        memo_ids = params.get("memo_ids")
        backup = self.backup_manager.get_open_backup(udid)
        return self.voice_memo_extractor.export_voice_memos(
            backup, output_dir, fmt, memo_ids=memo_ids, on_progress=self._export_progress("voice_memos"),
            in_folder=bool(params.get("in_folder")),
        )

    # ── Calendar ─────────────────────────────────────────────────────────────
    # Calendar.sqlitedb: calendars, and their events with a repeating event as
    # one series. All-day and floating dates are days and wall-clock times,
    # never moved to another zone.

    def list_calendars(self, params):
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        return self.calendar_extractor.list_calendars(backup)

    def list_calendar_events(self, params):
        """Events by start, one calendar's with calendar_id; each with ``repeats``, its rule in words."""
        udid = params["udid"]
        calendar_id = params.get("calendar_id")
        include_hidden = bool(params.get("include_hidden", False))
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.calendar_extractor.list_events(
            backup, calendar_id=calendar_id, include_hidden=include_hidden, contacts=contacts,
        )

    def export_calendar(self, params):
        """Save as calendar files (.ics, one per calendar in a folder; one file with calendar_id) or a CSV."""
        udid = params["udid"]
        output_dir = params["output_dir"]
        fmt = params.get("format", "ics")
        calendar_id = params.get("calendar_id")
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        # event_ids: what the screen shows (the person's own, a search); without, every event
        return self.calendar_extractor.export_calendar(backup, output_dir, fmt, calendar_id=calendar_id,
                                                       contacts=contacts, event_ids=params.get("event_ids"),
                                                       folder_name=params.get("folder_name"))

    # ── Files ────────────────────────────────────────────────────────────────
    # What's kept in the Files app under On My iPhone, listed from the backup's
    # manifest. iCloud Drive's files are never in a backup.

    def list_files(self, params):
        return self.files_extractor.list_files(self.backup_manager.get_open_backup(params["udid"]))

    def get_file(self, params):
        """A copy of one file under its own name, to open in another app."""
        backup = self.backup_manager.get_open_backup(params["udid"])
        return self.files_extractor.get_file(backup, params["file_id"], on_progress=self._open_progress("files"))

    def export_files(self, params):
        """Save into a "Files" folder with the iPhone's folders; with file_ids, just those (in that folder
        with in_folder: what the screen shows)."""
        backup = self.backup_manager.get_open_backup(params["udid"])
        return self.files_extractor.export_files(
            backup, params["output_dir"], file_ids=params.get("file_ids"), in_folder=bool(params.get("in_folder")),
            on_progress=self._export_progress("files"),
        )

    # ── Record recovery ──────────────────────────────────────────────────────

    def recover_messages(self, params):
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.message_recovery_extractor.recover_messages(backup, contacts)

    def export_recovered_messages(self, params):
        udid = params["udid"]
        fmt = params.get("format", "html")
        output_dir = params["output_dir"]
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        # recovery_ids: the conversations the screen shows (a search); without, every one
        return self.message_recovery_extractor.export_recovered_messages(
            backup, contacts, fmt, output_dir, recovery_ids=params.get("recovery_ids")
        )

    # ── Backup stats dashboard ─────────────────────────────────────────────

    def get_backup_stats(self, params):
        """Return comprehensive statistics for a single backup."""
        udid = params["udid"]
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        stats = self.stats_computer.compute(backup, contacts)
        for error in stats["errors"]:
            # What's damaged and how, for a report: the screens say it in words for people.
            # (SQLite quotes a text it can't decode: that one stays out of the log.)
            if " with text " not in error:
                _log_rpc_error("get_backup_stats", error)
        return stats

    # ── Year view ────────────────────────────────────────────────────────────

    def get_year_counts(self, params):
        """Return counts per day per type for one year, plus the years the backup holds."""
        udid = params["udid"]
        year = int(params["year"])
        types = params.get("types")
        identifiers = params.get("identifiers")
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.year_counter.year_counts(backup, contacts, year, types, identifiers)

    def get_backup_days(self, params):
        """Return the years the backup has anything from, for the calendar dates are picked in."""
        backup = self.backup_manager.get_open_backup(params["udid"])
        contacts = self.contact_resolver.load_contacts(backup)
        return backup_days(backup, contacts, self.year_counter, self.photo_extractor)

    def get_messages_on_day(self, params):
        """Return every message on one local day (YYYY-MM-DD), by conversation."""
        udid = params["udid"]
        day = params["day"]
        backup = self.backup_manager.get_open_backup(udid)
        contacts = self.contact_resolver.load_contacts(backup)
        return self.year_counter.messages_on_day(backup, contacts, day)

    # ── Aggregate stats ──────────────────────────────────────────────────────

    def get_aggregate_stats(self, params):
        """Return aggregate statistics across all opened backups."""
        from ios_backup_core.db import connect_readonly, get_database
        stats = {
            "total_devices": 0,
            "total_size_gb": 0.0,
            "total_messages": 0,
        }
        for udid, backup in self.backup_manager._open_backups.items():
            stats["total_devices"] += 1
            stats["total_size_gb"] += getattr(backup, "size_gb", 0) or 0
            try:
                sms_path = get_database(backup, "Library/SMS/sms.db", "HomeDomain")
                if sms_path:
                    conn = connect_readonly(sms_path, backup)
                    count = conn.execute("SELECT COUNT(*) FROM message").fetchone()[0]
                    stats["total_messages"] += count
                    conn.close()
            except Exception:
                pass
        return stats

    # ── Live-device backup ────────────────────────────────────────────────────

    def backup_list_devices(self, params):
        """
        Return the iPhones and iPads plugged in with a cable (backups don't go over Wi-Fi).
        Each entry: { udid, name, ios_version, connection_type: "usb", trusted, ... }.
        """
        return self.device_backup_manager.list_devices()

    def backup_connected_devices(self, params):
        """
        What's on the cable now, without asking the iPhones anything: { service, connected }.
        Quick: the app asks every second while Back up my iPhone is open, and searches when it
        changes (device_backup.py: connected_devices).
        """
        return self.device_backup_manager.connected_devices()

    def backup_install_device_support(self, params):
        """
        Windows: install and start Apple Devices, which Windows needs to talk to an
        iPhone. Returns { installed: true }; takes a minute or more.
        """
        return self.device_backup_manager.install_device_support()

    def backup_pair_device(self, params):
        """
        Ask the iPhone with params["udid"] to trust this computer, without waiting.
        Returns { state: "trusted" | "waiting" | "locked" | "denied" | "not_answering" },
        with a `message` for "not_answering"; the app calls it again every couple of
        seconds until "trusted", "denied" or "not_answering".
        """
        return self.device_backup_manager.pair_device(params["udid"])

    def backup_list_older(self, params):
        """
        Older backups of the same iPhone beside the open backup, which may go to the Trash.
        Returns { backups: [{ backup_dir, last_backup, encrypted }] }.
        """
        kept = self.backup_manager.get_open_backup(params["udid"])
        return older_backups.list_older(kept, self.backup_manager.read_info)

    def backup_check_older(self, params):
        """
        Whether params["backup_dir"], one of backup.list_older's, may go to the Trash now.
        Only looks: the app's main process does the moving, after asking
        (electron/olderBackups.ts). Returns what older_backups.check says.
        """
        kept = self.backup_manager.get_open_backup(params["udid"])
        return older_backups.check(kept, params["backup_dir"], self.backup_manager.read_info)

    def backup_check_trash(self, params):
        """
        Whether params["backup_dir"], a backup on the app's list, may go to the Trash now, and
        what the question has to say. Only looks: the app's main process does the asking and
        the moving (electron/olderBackups.ts). Returns what trash_backup.check says.
        """
        return trash_backup.check(params.get("backup_dir"), self.backup_manager.read_info,
                                  self.backup_manager.list_backups)

    def backup_release_folder(self, params):
        """
        Let go of every file in params["backup_dir"] before it's moved to the Trash: close the
        backup if it's open, and the databases read from it. Windows won't move a folder with a
        file open in it. Returns { closed: <how many open backups were closed> }.
        """
        target = params.get("backup_dir")
        closed = 0
        if isinstance(target, str) and target:
            for udid, backup in list(self.backup_manager._open_backups.items()):
                try:
                    same = os.path.samefile(backup.backup_dir, target)
                except OSError:
                    same = os.path.realpath(backup.backup_dir) == os.path.realpath(target)
                if same:
                    self.backup_manager.close_backup(udid)
                    self.contact_resolver.clear_cache(udid)
                    closed += 1
        self.message_extractor.close_databases()
        self.whatsapp_extractor.clear_cache()
        # An unclosed sqlite3 connection waits for the garbage collector (backup.py OpenBackup.close).
        import gc
        gc.collect()
        return {"closed": closed}

    def backup_start(self, params):
        """
        Back up the device identified by params["udid"]: only what changed, when the folder holds
        its last backup (backup_incremental.py), else a full backup.

        Progress is streamed to Electron as JSON-RPC notifications:
            { "jsonrpc":"2.0", "method":"backup.progress",
              "params": { "phase": str, "percent": int,
                          "files_done": int, "files_total": int,
                          "bytes_done": int (received from the iPhone so far,
                                             also sent once a second while it grows),
                          "steps": [str] (before files copy: the setup steps the iPhone has
                                      asked for so far, "last_backup", "free_space", "folder";
                                      left out when there are none) } }

        Phases: "negotiating" → "waiting" (for the iPhone; still 0%) → "reusing" (starting from
        the last backup in the folder; files_done / files_total count its files) → "passcode"
        (if it asks for its passcode to allow the backup) → "preparing" (the prompt closed; the
        iPhone gets ready, often 10 to 30 seconds) → "backing_up" → "finalizing"

        Returns on completion: { "success": true, "backup_path": "...",
                                 "earlier_backup": "..." (if the folder already held one; it's kept),
                                 "incremental_from": "..." (the backup it started from, if any),
                                 "shares_files": bool (with incremental_from: the two share the
                                                       files that didn't change, as hard links) }
        """
        udid = params["udid"]
        output_dir = params["output_dir"]
        encrypted = params.get("encrypted", False)
        password = params.get("password")

        def _notify(phase: str, percent: int, files_done: int, files_total: int, bytes_done: int = 0,
                    steps: "list[str] | None" = None) -> None:
            params = {
                "phase": phase,
                "percent": percent,
                "files_done": files_done,
                "files_total": files_total,
                "bytes_done": bytes_done,
            }
            if steps:
                params["steps"] = steps
            self.send_notification("backup.progress", params)

        return self.device_backup_manager.start_backup(
            udid=udid,
            output_dir=output_dir,
            encrypted=encrypted,
            password=password,
            notify=_notify,
        )

    def _saving(self, method, params):
        """Around a save (export_…) from an open backup: its decrypted copies can go once each is written.

        ios-backup-core then keeps a save to about one file's room in the temp
        folder past its budget, not every file it saves (in-app report OE-270).
        """
        if not method.startswith("export_") or not isinstance(params, dict):
            return contextlib.nullcontext()
        backup = self.backup_manager.open_backup_if_any(params.get("udid"))
        transient = getattr(backup, "transient_copies", None)
        return transient() if callable(transient) else contextlib.nullcontext()

    def handle_request(self, request):
        if not isinstance(request, dict):
            # A batch array, a string, a number or null: answer instead of crashing on .get().
            return {
                "id": None,
                "error": {"code": -32600, "message": "Invalid Request: expected a JSON object"},
            }
        req_id = request.get("id")
        method = request.get("method")
        params = request.get("params", {})

        if not isinstance(method, str) or method not in self.methods:
            return {
                "id": req_id,
                "error": {"code": -32601, "message": f"Unknown method: {method}"},
            }

        try:
            t0 = time.perf_counter()
            with self._saving(method, params):
                result = self.methods[method](params)
            took = time.perf_counter() - t0
            if method not in _ASKED_EVERY_SECOND or took > 1:
                _tlog(f"{method} total={took:.3f}s")
            return {"id": req_id, "result": result}
        except SaveStopped as e:
            # A save that stopped (no room, the folder gone or not allowed), already in words for people
            _log_rpc_error(method, str(e))
            return {"id": req_id, "error": {"code": -32000, "message": str(e)}}
        except OSError as e:
            if not is_save(method) or not out_of_space(e):
                return self._failed(req_id, method, params, e)
            # Every save stops on a full drive in plain words (save_files.py); this is in case one didn't
            _log_rpc_error(method, f"{type(e).__name__}: {e.strerror or e}")
            return {"id": req_id, "error": {"code": -32000, "message": write_error(e)}}
        except (KeyboardInterrupt, SystemExit, GeneratorExit):
            raise
        except BaseException as e:
            # Not only Exception: one call must never end the engine, and everything open in the app
            # with it. asyncio's CancelledError, from a broken connection to an iPhone, isn't one.
            return self._failed(req_id, method, params, e)

    def _failed(self, req_id, method, params, e: BaseException) -> dict:
        """The error response for a call that failed, its traceback in the log."""
        import traceback
        err_str = traceback.format_exc()
        try:
            with open(_LOG_PATH, "a", encoding="utf-8") as f:
                f.write(f"[RPC ERROR] {method}: {err_str}\n")
        except Exception:
            pass
        traceback.print_exc(file=sys.stderr)
        return {
            "id": req_id,
            "error": {"code": -32000, "message": self._error_message(params, e)},
        }

    def _error_message(self, params, error: BaseException) -> str:
        """What the app shows for a request that failed: the error's own words, except SQLite's.

        "disk I/O error" means the drive the backup is on failed a read, and says
        nothing anyone could act on (in-app report OE-337). The sms.db
        connections are let go of too: they may have lost their files, and the
        next try opens them again. "database disk image is malformed" and the
        like mean a damaged database.
        """
        if not is_io_error(error):
            if type(error) is sqlite3.DatabaseError or (isinstance(error, sqlite3.OperationalError) and "unable to open" in str(error)):
                return _DAMAGED
            return str(error) or _NO_WORDS
        self.message_extractor.close_databases()
        return self.backup_manager.read_error(params.get("udid") if isinstance(params, dict) else None)

    def run(self):
        """Main loop: read JSON-RPC requests from stdin, write responses to stdout."""
        _rpc_out.write('{"status":"ready"}\n')  # Signal to Electron that we're alive
        _rpc_out.flush()

        threading.Thread(target=self._read_requests, name="requests", daemon=True).start()
        between_steps(self._answer_meanwhile)
        try:
            while True:
                line = self._later.popleft() if self._later else self._requests.get()
                if line is None:
                    return
                self._answer(line)
        finally:
            between_steps()

    def _read_requests(self) -> None:
        for line in sys.stdin:
            if line.strip():
                self._requests.put(line.strip())
        self._requests.put(None)  # the app closed its end

    def _answer(self, line: str) -> None:
        """Work on one request and write its response."""
        try:
            request = json.loads(line)
        except json.JSONDecodeError as e:
            self._respond({"id": None, "error": {"code": -32700, "message": f"Parse error: {e}"}})
            return
        # The app's time limit for this call, sent beside its params: if the engine is
        # still on it then, its stack goes into the log (stuck_stack.py).
        self._limit_ms = request.get("time_limit_ms") if isinstance(request, dict) else None
        self._stack_on_timeout.start(self._limit_ms)
        try:
            self._respond(self.handle_request(request), request.get("method") if isinstance(request, dict) else None)
        finally:
            self._stack_on_timeout.stop()

    @staticmethod
    def _respond(response: dict, method=None) -> None:
        _rpc_out.write(encode_response(response, method) + "\n")
        _rpc_out.flush()

    def _answer_meanwhile(self) -> None:
        """Between two files or messages of a save: answer what the screens have asked for since.

        On the same thread as the save, which waits, so nothing is read twice at once. Opening
        someone's photos while all photos were being saved showed nothing until that was done.
        """
        if self._answering_meanwhile or self._requests.empty():
            return
        self._answering_meanwhile = True
        save_limit, until = self._limit_ms, time.monotonic() + _MEANWHILE_SECONDS
        try:
            while time.monotonic() < until:
                try:
                    line = self._requests.get(timeout=_NEXT_WITHIN_SECONDS)
                except queue.Empty:
                    return
                try:
                    request = json.loads(line) if line is not None else None
                except json.JSONDecodeError:
                    request = None
                if not _is_for_a_screen(request):
                    self._later.append(line)
                    if line is None:
                        return
                    continue
                # The app times this call from now, not the save (electron/sidecar.ts)
                self.send_notification("engine.on", {"id": request.get("id")})
                with contextlib.ExitStack() as screens:
                    for backup in self.backup_manager.open_backups():
                        screens.enter_context(backup.for_a_screen())
                    self._answer(line)
        finally:
            self._answering_meanwhile = False
            self._limit_ms = save_limit
            self._stack_on_timeout.start(save_limit)


if __name__ == "__main__":
    import sys
    if "--self-check" in sys.argv:
        # scripts/bundle-engine.mjs, after PyInstaller: run every import in the engine's
        # source files (in the folder given, or the current one) in this built engine, then exit.
        import self_check
        _args = sys.argv[sys.argv.index("--self-check") + 1:]
        sys.exit(self_check.run(_args[0] if _args else "."))
    if "--debug" in sys.argv:
        try:
            import debugpy
            # Loopback only: debugpy is unauthenticated and allows arbitrary code execution.
            debugpy.listen(("127.0.0.1", 5678))
            print('{"status":"info", "message":"debugpy listening on port 5678. Debugger can attach at any time!"}', file=sys.stderr)
        except Exception as e:
            print(f'{{"status":"error", "message":"Failed to start debugger: {e}"}}', file=sys.stderr)

    server = SidecarServer()
    server.run()
