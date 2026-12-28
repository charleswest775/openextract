"""Engines, generated backups and small checks for test_rpc_contract.py.

Everything here drives the real engine (python/main.py, or the binary named by
``$OPENEXTRACT_SIDECAR``) over JSON-RPC on stdin/stdout, through the corpus
tests' ``SidecarClient``, the way Electron's main process does.

Backups come from ios-backup-core's ``backupgen`` (corpus/synthetic.py): Maren
(every data type filled), Einstein (Messages and Contacts only) and, for
message recovery, a copy of Einstein's backup with a few messages moved to
"Recently Deleted" or orphaned, which backupgen can't write. For WhatsApp,
which backupgen doesn't write either, a copy of Einstein's backup with
WhatsApp added and an encrypted backup holding only WhatsApp
(whatsapp_backup.py). For Podcasts, likewise: a copy of Einstein's backup
with an Apple Podcasts library added, and an encrypted backup holding only
that library (podcasts_backup.py). Voice Memos and Calendar the same way
(voice_memos_backup.py, calendar_backup.py): their test libraries hold the
edge cases (titles stored as BLOBs, a recording kept in iCloud only, every
kind of event date) that Maren's generated ones don't.
"""

from __future__ import annotations

import base64
import contextlib
import csv
import hashlib
import importlib.util
import inspect
import os
import plistlib
import shutil
import sqlite3
import sys
import time
import urllib.error
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import cached_property
from pathlib import Path
from typing import Any, Callable, Optional

import pytest

HERE = Path(__file__).resolve().parent
PYTHON_DIR = HERE.parent
REPO_ROOT = PYTHON_DIR.parent
for _path in (REPO_ROOT, HERE / "corpus", PYTHON_DIR):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from corpus.synthetic import (  # noqa: E402
    CacheError,
    SyntheticItem,
    backupgen_root,
    ensure_generated,
    load_synthetic,
    mark_used,
    persona_available,
)
from sidecar_client import ProtocolError, SidecarClient, SidecarError  # noqa: E402
import whatsapp_backup  # noqa: E402
import podcasts_backup  # noqa: E402
import voice_memos_backup  # noqa: E402
import calendar_backup  # noqa: E402
import files_backup  # noqa: E402

MAREN = "syn-maren-ios26-plain"
MAREN_ENCRYPTED = "syn-maren-ios26-encrypted"
EINSTEIN = "syn-einstein-ios26-plain"
EINSTEIN_ENCRYPTED = "syn-einstein-ios17-encrypted"
# The test persona's few placeholder photos carry a People album (people and faces), which maren's don't.
TESTPERSONA = "syn-testpersona-ios26-plain"
TESTPERSONA_ENCRYPTED = "syn-testpersona-ios17-encrypted"  # iOS 17: the faces table's other column names

# Set by CI: a backup that can't be generated fails the run instead of skipping it.
REQUIRE_ENV = "OPENEXTRACT_REQUIRE_GENERATED"

# Seconds one call may take before the engine counts as hung. Generous on
# purpose: this is a hang detector, not a speed check (see PERF_BUDGETS).
CALL_TIMEOUT = 120.0

JPEG_MAGIC = b"\xff\xd8\xff"
PDF_MAGIC = b"%PDF-"
AMR_MAGIC = b"#!AMR"
M4A_MAGIC = b"ftyp"  # bytes 4 to 8 of an .m4a (or .qta) file

# The prefixes the Back up my iPhone screen turns into a setup step
# (SETUP_PREFIX in src/components/backup/BackupFlow.tsx).
DEVICE_SETUP_PREFIXES = ("TRUST_REQUIRED: ", "PASSCODE_REQUIRED: ", "DEVICE_SERVICE_REQUIRED: ", "DEVICE_DISCONNECTED: ")


# ── The engine's own dispatch table ──────────────────────────────────────────

def load_engine_module():
    """Import python/main.py under its own name, keeping this process's stdout.

    main.py points ``sys.stdout`` at stderr as soon as it is imported (its
    guard against libraries printing into the JSON-RPC channel), so put it
    back afterwards or pytest's own output would move to stderr.
    """
    name = "openextract_engine_main"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, PYTHON_DIR / "main.py")
    module = importlib.util.module_from_spec(spec)
    stdout = sys.stdout
    try:
        spec.loader.exec_module(module)
    finally:
        sys.stdout = stdout
    sys.modules[name] = module
    return module


def engine_methods() -> dict[str, Callable]:
    """``SidecarServer.methods``: every JSON-RPC method name and its handler."""
    return dict(load_engine_module().SidecarServer().methods)


def methods_needing_an_open_backup() -> list[str]:
    """Methods whose handler looks up an opened backup by udid."""
    return sorted(
        name for name, handler in engine_methods().items()
        if "get_open_backup(" in inspect.getsource(handler)
    )


# ── Generated backups ────────────────────────────────────────────────────────

def require_generated() -> bool:
    return os.environ.get(REQUIRE_ENV) == "1"


def skip_or_fail(reason: str) -> None:
    if require_generated():
        pytest.fail(f"{reason}\n({REQUIRE_ENV}=1 makes this a failure instead of a skip.)", pytrace=False)
    pytest.skip(reason)


@contextlib.contextmanager
def _exclusive(lock: Path, timeout: float = 1800.0):
    """Hold ``lock`` (a file created exclusively) so pytest-xdist workers don't generate one item at once."""
    lock.parent.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + timeout
    while True:
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            break
        except FileExistsError:
            try:
                if time.time() - lock.stat().st_mtime > timeout:  # left behind by a killed run
                    lock.unlink()
                    continue
            except FileNotFoundError:
                continue
            if time.monotonic() > deadline:
                raise TimeoutError(f"waited {timeout:.0f}s for {lock}") from None
            time.sleep(0.5)
    try:
        yield
    finally:
        os.close(fd)
        with contextlib.suppress(FileNotFoundError):
            lock.unlink()


_generated: dict[str, tuple[SyntheticItem, Path]] = {}
_generation_errors: dict[str, str] = {}


def _download_failed(e: Exception) -> bool:
    """True if generating failed on a download: backupgen's MediaError, or the network itself."""
    media = sys.modules.get("backupgen.media")  # imported with backupgen.generate; absent, backupgen never ran
    media_error = getattr(media, "MediaError", None)
    return ((isinstance(media_error, type) and isinstance(e, media_error))
            or isinstance(e, (urllib.error.URLError, ConnectionError)))


def generated_backup(key: str) -> tuple[SyntheticItem, Path]:
    """The item and its backup folder, generated into the corpus cache if needed; skips (or fails) if it can't be."""
    if key in _generated:
        mark_used(_generated[key][1].parent)  # still in use: other runs' pruning leaves it alone
        return _generated[key]
    if key in _generation_errors:
        skip_or_fail(_generation_errors[key])
    item = load_synthetic()[key]
    reason = None
    backup_dir = None
    if not persona_available(item.persona):
        root = backupgen_root()
        found = ("ios-backup-core's backupgen wasn't found" if root is None
                 else f"the ios-backup-core checkout at {root} has no '{item.persona}' persona")
        reason = (f"{key} can't be generated: {found}. Set OPENEXTRACT_IOS_BACKUP_CORE to an up-to-date "
                  "checkout of https://github.com/charleswest775/ios-backup-core")
    else:
        try:
            with _exclusive(item.item_dir().parent / f"{key}.lock"):
                backup_dir = ensure_generated(item)
        except CacheError:
            raise  # backupgen edited mid-run, a folder that can't be replaced: a skip would hide it
        except Exception as e:  # e.g. backupgen.media.MediaError
            reason = f"{key} couldn't be generated: {type(e).__name__}: {str(e).rstrip('.')}"
            if _download_failed(e):
                reason += (". Maren's photos are downloaded from Wikimedia Commons the first time (into "
                           "~/.cache/backupgen/media, or $BACKUPGEN_MEDIA_CACHE), so the first run needs a "
                           "network connection")
        else:
            if backup_dir is None:
                reason = f"{key} can't be generated: backupgen wrote no backup folder"
    if reason:
        _generation_errors[key] = reason
        skip_or_fail(reason)
    _generated[key] = item, backup_dir
    return item, backup_dir


# ── Engines ──────────────────────────────────────────────────────────────────

class Engine:
    """One engine process, started and spoken to the way Electron does it."""

    def __init__(self, name: str):
        self.name = name
        self.client = SidecarClient()
        self.broken = False
        started = time.perf_counter()
        try:
            self.client.start()
        except Exception:
            self.client.close()
            raise
        self.start_seconds = time.perf_counter() - started

    def call(self, method: str, params: Optional[dict] = None, timeout: float = CALL_TIMEOUT) -> Any:
        """The method's ``result``; raises SidecarError for a JSON-RPC error response."""
        try:
            return self.client.call(method, params or {}, timeout=timeout)
        except ProtocolError:
            # A stray or late line would confuse every later call: start a new engine next time.
            self.broken = True
            raise

    def error(self, method: str, params: Optional[dict] = None, timeout: float = CALL_TIMEOUT) -> SidecarError:
        """Call a method that must answer with a JSON-RPC error; check the error and that the engine survived."""
        try:
            result = self.call(method, params, timeout)
        except SidecarError as e:
            err = e
        else:
            pytest.fail(f"{method} should answer with a JSON-RPC error, but returned {str(result)[:300]}")
        assert isinstance(err.code, int), f"{method}: error code {err.code!r} isn't an integer"
        assert isinstance(err.message, str) and err.message.strip(), f"{method}: the error has no message"
        assert "Traceback (most recent call last)" not in err.message, f"{method}: a traceback leaked into the message"
        self.assert_alive()
        return err

    def send_raw(self, line: str, timeout: float = 60) -> Any:
        """Write one raw line (bypassing the client's id bookkeeping) and return the next message."""
        try:
            return self.client.send_raw(line, timeout=timeout)
        except ProtocolError:
            self.broken = True
            raise

    def assert_alive(self) -> None:
        assert self.call("ping", timeout=30).get("status") == "ok", f"{self.name}: the engine stopped answering ping"

    @property
    def protocol_errors(self) -> list[str]:
        return self.client.protocol_errors

    @property
    def notifications(self) -> list[dict]:
        return self.client.notifications

    def close(self) -> None:
        self.client.close()


class BackupEngine(Engine):
    """An engine with one backup opened, plus the reads several tests share."""

    def __init__(self, name: str, backup_dir: Path, udid: str, password: Optional[str] = None,
                 expected: Optional[dict] = None):
        super().__init__(name)
        self.backup_dir = Path(backup_dir)
        self.udid = udid
        self.password = password
        self.expected = expected or {}
        self.encrypted = password is not None
        self._message_pages: dict[int, list[dict]] = {}
        # Kept apart from _message_pages: WhatsApp chat ids overlap with sms.db's.
        self._whatsapp_pages: dict[int, list[dict]] = {}
        try:
            self.open_result = self.open()
        except Exception:
            self.close()
            raise
        assert self.open_result.get("status") == "open", f"{name}: open_backup returned {self.open_result}"

    def open(self, **overrides) -> dict:
        params = {"udid": self.udid, "password": self.password, "backup_dir": str(self.backup_dir), **overrides}
        return self.call("open_backup", params)

    def rpc(self, method: str, timeout: float = CALL_TIMEOUT, **params) -> Any:
        """Call a method on this engine's backup (adds ``udid``)."""
        return self.call(method, {"udid": self.udid, **params}, timeout)

    # Shared reads. Nothing in the tests changes the backup, so they're cached.

    @cached_property
    def conversations(self) -> list[dict]:
        return self.rpc("list_conversations")["conversations"]

    @cached_property
    def biggest_conversation(self) -> dict:
        return max(self.conversations, key=lambda c: c["message_count"])

    def messages_of(self, chat_id: int) -> list[dict]:
        """Every message in a conversation, oldest first, read page by page as the app does."""
        if chat_id not in self._message_pages:
            pages, offset = [], 0
            while True:
                page = self.rpc("get_messages", chat_id=chat_id, offset=offset, limit=200)
                pages.append(page["messages"])
                if not page["messages"] or page["next_offset"] >= page["total"]:
                    break
                offset = page["next_offset"]
            # Each page is the next-older batch, oldest first within itself.
            self._message_pages[chat_id] = [m for page in reversed(pages) for m in page]
        return self._message_pages[chat_id]

    @cached_property
    def whatsapp_chats(self) -> list[dict]:
        return self.rpc("list_whatsapp_chats")["conversations"]

    def whatsapp_messages_of(self, chat_id: int) -> list[dict]:
        """Every message in a WhatsApp chat, in arrival order, read page by page as the app does."""
        if chat_id not in self._whatsapp_pages:
            pages, offset = [], 0
            while True:
                page = self.rpc("get_whatsapp_messages", chat_id=chat_id, offset=offset, limit=5)
                assert "error" not in page, page
                pages.append(page["messages"])
                if not page["messages"] or page["next_offset"] >= page["total"]:
                    break
                offset = page["next_offset"]
            self._whatsapp_pages[chat_id] = [m for page in reversed(pages) for m in page]
        return self._whatsapp_pages[chat_id]

    @cached_property
    def attachments(self) -> list[tuple[int, dict, dict]]:
        """(chat_id, message, attachment) for every attachment in every conversation."""
        return [
            (c["chat_id"], m, a)
            for c in self.conversations
            for m in self.messages_of(c["chat_id"])
            for a in m.get("attachments") or []
        ]

    @cached_property
    def photos(self) -> list[dict]:
        out, offset = [], 0
        while True:
            page = self.rpc("list_photos", offset=offset, limit=200)
            out.extend(page["photos"])
            offset += 200
            if offset >= page["total"]:
                return out

    @cached_property
    def voicemails(self) -> list[dict]:
        return self.rpc("list_voicemails")["voicemails"]

    @cached_property
    def notes(self) -> list[dict]:
        return self.rpc("list_notes")["notes"]

    @cached_property
    def podcasts(self) -> list[dict]:
        return self.rpc("list_podcasts")["podcasts"]

    @cached_property
    def podcast_episodes(self) -> list[dict]:
        return self.rpc("list_podcast_episodes")["episodes"]

    @cached_property
    def voice_memos(self) -> list[dict]:
        return self.rpc("list_voice_memos")["voice_memos"]

    @cached_property
    def calendars(self) -> list[dict]:
        return self.rpc("list_calendars")["calendars"]

    @cached_property
    def calendar_events(self) -> list[dict]:
        return self.rpc("list_calendar_events")["events"]


class ContractRuntime:
    """The session's engines: one per backup, started on first use and shared by every test."""

    def __init__(self, tmp_factory):
        self._tmp_factory = tmp_factory
        self._engines: dict[str, Engine] = {}
        self._failures: dict[str, str] = {}
        self._recovery_plan: Optional[RecoveryPlan] = None
        self._whatsapp_plans: dict[str, WhatsAppPlan] = {}
        self._podcast_plans: dict[str, PodcastPlan] = {}
        self._person_plan: Optional[PersonPlan] = None
        self._library_plans: dict[str, LibraryPlan] = {}

    def _get(self, name: str, start: Callable[[], Engine]) -> Engine:
        if name in self._failures:  # don't wait for a hung engine again in every test
            pytest.fail(f"{name}: the engine couldn't start or open its backup earlier in this run: "
                        f"{self._failures[name]}", pytrace=False)
        engine = self._engines.get(name)
        if engine is not None and engine.broken:
            engine.close()
            engine = None
        if engine is None:
            try:
                engine = self._engines[name] = start()
            except Exception as e:
                self._failures[name] = f"{type(e).__name__}: {e}"
                raise
        return engine

    def engine(self, name: str) -> Engine:
        """A shared engine with no backup open (or only what its tests open)."""
        return self._get(name, lambda: Engine(name))

    def fresh(self, name: str) -> Engine:
        """A new engine of its own, for a test that needs a clean state. Closed with the others."""
        key = f"{name}#{len(self._engines)}"
        return self._get(key, lambda: Engine(key))

    def backup(self, key: str) -> BackupEngine:
        """The shared engine with synthetic item ``key`` open (skips or fails if it can't be generated)."""
        item, backup_dir = generated_backup(key)
        return self._get(key, lambda: BackupEngine(key, backup_dir, item.udid, item.password, item.expected()))

    def recovery_plan(self) -> "RecoveryPlan":
        if self._recovery_plan is None:
            _, source = generated_backup(EINSTEIN)
            folder = self._tmp_factory.mktemp("recovery") / RECOVERY_UDID
            self._recovery_plan = make_recovery_copy(source, folder)
        return self._recovery_plan

    def recovery(self) -> BackupEngine:
        """An engine with the doctored Einstein copy open (see make_recovery_copy)."""
        plan = self.recovery_plan()
        engine = self._get("recovery", lambda: BackupEngine("recovery", plan.backup_dir, plan.udid))
        engine.plan = plan
        return engine

    def whatsapp_plan(self, encrypted: bool = False) -> "WhatsAppPlan":
        """The WhatsApp backup (a copy of Einstein's, or an encrypted one), built on first use."""
        key = "encrypted" if encrypted else "plain"
        if key not in self._whatsapp_plans:
            problem = whatsapp_backup.backupgen_problem()
            if problem:
                skip_or_fail(f"no WhatsApp test backup: {problem}")
            folder = self._tmp_factory.mktemp(f"whatsapp-{key}")
            scenario = whatsapp_backup.build_files(folder / "parts")
            if encrypted:
                backup_dir = whatsapp_backup.make_encrypted(folder, scenario, whatsapp_backup.PASSWORD)
                plan = WhatsAppPlan(backup_dir, whatsapp_backup.ENCRYPTED_UDID, whatsapp_backup.PASSWORD, scenario)
            else:
                _, source = generated_backup(EINSTEIN)
                backup_dir = whatsapp_backup.make_plain_copy(source, folder / whatsapp_backup.PLAIN_UDID, scenario)
                plan = WhatsAppPlan(backup_dir, whatsapp_backup.PLAIN_UDID, None, scenario)
            self._whatsapp_plans[key] = plan
        return self._whatsapp_plans[key]

    def whatsapp(self, encrypted: bool = False) -> BackupEngine:
        """An engine with a WhatsApp backup open (see whatsapp_backup.py); ``.plan`` says what's in it."""
        plan = self.whatsapp_plan(encrypted)
        name = "whatsapp-encrypted" if encrypted else "whatsapp"
        engine = self._get(name, lambda: BackupEngine(name, plan.backup_dir, plan.udid, plan.password))
        engine.plan = plan
        return engine

    def person_plan(self) -> "PersonPlan":
        """Einstein's backup with WhatsApp, calls, voicemail and Messages attachments (see make_person_copy)."""
        if self._person_plan is None:
            problem = whatsapp_backup.backupgen_problem()
            if problem:
                skip_or_fail(f"no person test backup: {problem}")
            folder = self._tmp_factory.mktemp("person")
            scenario = whatsapp_backup.build_files(folder / "parts")
            _, source = generated_backup(EINSTEIN)
            self._person_plan = make_person_copy(source, folder / PERSON_UDID, scenario)
        return self._person_plan

    def person(self) -> BackupEngine:
        """An engine with the person backup open; ``.plan`` says what's in it."""
        plan = self.person_plan()
        engine = self._get("person", lambda: BackupEngine("person", plan.backup_dir, plan.udid))
        engine.plan = plan
        return engine

    def podcast_plan(self, encrypted: bool = False) -> "PodcastPlan":
        """The Podcasts backup (a copy of Einstein's, or an encrypted one), built on first use."""
        key = "encrypted" if encrypted else "plain"
        if key not in self._podcast_plans:
            problem = podcasts_backup.library_problem()
            if problem:
                skip_or_fail(f"no Podcasts test backup: {problem}")
            folder = self._tmp_factory.mktemp(f"podcasts-{key}")
            scenario = podcasts_backup.build(folder / "parts")
            if encrypted:
                if backupgen_root() is None:
                    skip_or_fail("no encrypted Podcasts test backup: ios-backup-core's backupgen wasn't found; "
                                 "set OPENEXTRACT_IOS_BACKUP_CORE")
                backup_dir = podcasts_backup.make_encrypted(folder, scenario)
                plan = PodcastPlan(backup_dir, podcasts_backup.ENCRYPTED_UDID, podcasts_backup.PASSWORD, scenario)
            else:
                _, source = generated_backup(EINSTEIN)
                backup_dir = podcasts_backup.make_einstein_copy(source, folder / podcasts_backup.PLAIN_UDID, scenario)
                plan = PodcastPlan(backup_dir, podcasts_backup.PLAIN_UDID, None, scenario)
            self._podcast_plans[key] = plan
        return self._podcast_plans[key]

    def podcasts(self, encrypted: bool = False) -> BackupEngine:
        """An engine with a Podcasts backup open (see podcasts_backup.py); ``.plan`` says what's in it."""
        plan = self.podcast_plan(encrypted)
        name = "podcasts-encrypted" if encrypted else "podcasts"
        engine = self._get(name, lambda: BackupEngine(name, plan.backup_dir, plan.udid, plan.password))
        engine.plan = plan
        return engine

    def _library_plan(self, name: str, module, encrypted: bool) -> "LibraryPlan":
        """A backup holding one of the test libraries (``module``: voice_memos_backup or calendar_backup):
        a copy of Einstein's, or an encrypted one holding only that library. Built on first use."""
        key = f"{name}-{'encrypted' if encrypted else 'plain'}"
        if key not in self._library_plans:
            problem = module.library_problem()
            if problem:
                skip_or_fail(f"no {name} test backup: {problem}")
            folder = self._tmp_factory.mktemp(key)
            scenario = module.build(folder / "parts")
            if encrypted:
                backup_dir = module.make_encrypted(folder, scenario)
                plan = LibraryPlan(backup_dir, module.ENCRYPTED_UDID, module.PASSWORD, scenario)
            else:
                _, source = generated_backup(EINSTEIN)
                backup_dir = module.make_einstein_copy(source, folder / module.PLAIN_UDID, scenario)
                plan = LibraryPlan(backup_dir, module.PLAIN_UDID, None, scenario)
            self._library_plans[key] = plan
        return self._library_plans[key]

    def _library(self, name: str, module, encrypted: bool) -> BackupEngine:
        plan = self._library_plan(name, module, encrypted)
        engine_name = f"{name}-encrypted" if encrypted else name
        engine = self._get(engine_name, lambda: BackupEngine(engine_name, plan.backup_dir, plan.udid, plan.password))
        engine.plan = plan
        return engine

    def voice_memos(self, encrypted: bool = False) -> BackupEngine:
        """An engine with a Voice Memos backup open (see voice_memos_backup.py); ``.plan`` says what's in it."""
        return self._library("voice-memos", voice_memos_backup, encrypted)

    def calendar(self, encrypted: bool = False) -> BackupEngine:
        """An engine with a Calendar backup open (see calendar_backup.py); ``.plan`` says what's in it."""
        return self._library("calendar", calendar_backup, encrypted)

    def files(self, encrypted: bool = False) -> BackupEngine:
        """An engine with files in the Files app (see files_backup.py)."""
        return self._library("files", files_backup, encrypted)

    def live_engines(self) -> list[Engine]:
        return [e for e in self._engines.values() if not e.broken]

    def close(self) -> None:
        for engine in self._engines.values():
            with contextlib.suppress(Exception):
                engine.close()
        self._engines.clear()


# ── A backup with messages to recover ────────────────────────────────────────

RECOVERY_UDID = "00008120-0000000000C0FFEE"
SMS_DB_ID = hashlib.sha1(b"HomeDomain-Library/SMS/sms.db").hexdigest()
_APPLE_EPOCH = datetime(2001, 1, 1, tzinfo=timezone.utc)
DELETED_AT = datetime(2026, 6, 10, 12, 0, tzinfo=timezone.utc)


@dataclass
class RecoveryPlan:
    backup_dir: Path
    udid: str
    deleted_chat_id: int                      # its last 3 text messages are in Recently Deleted
    deleted: list[tuple[int, str]]            # (message_id, text), oldest first
    orphan_chat_id: int                       # its chat_message_join rows for 2 messages are gone
    orphan_handle: str
    orphaned: list[tuple[int, str]]
    message_rows: int                         # rows in the message table (all still there)
    original_counts: dict[int, int]           # chat_id -> visible messages before the change


def make_recovery_copy(source: Path, dest: Path) -> RecoveryPlan:
    """Copy Einstein's (unencrypted) backup and hide a few messages the way iOS does.

    The 3 newest text messages of the busiest conversation move from
    chat_message_join to chat_recoverable_message_join ("Recently Deleted",
    iOS 16+), and 2 text messages of the next 1:1 conversation lose their
    chat_message_join rows (orphaned). The copy gets its own UDID so it can be
    open beside the original.
    """
    shutil.copytree(source, dest)
    info_path = dest / "Info.plist"
    info = plistlib.loads(info_path.read_bytes())
    info["Unique Identifier"] = RECOVERY_UDID
    info["Device Name"] = "Recovery test copy"
    info_path.write_bytes(plistlib.dumps(info))

    db_path = dest / SMS_DB_ID[:2] / SMS_DB_ID
    conn = sqlite3.connect(str(db_path))
    try:
        # iOS's triggers call functions only Messages defines; a test copy doesn't need them.
        for (trigger,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'trigger'").fetchall():
            conn.execute(f'DROP TRIGGER "{trigger}"')
        original_counts = dict(conn.execute("SELECT chat_id, COUNT(*) FROM chat_message_join GROUP BY chat_id"))
        one_to_one = [
            chat_id for (chat_id,) in conn.execute(
                """SELECT j.chat_id FROM chat_message_join j
                   WHERE (SELECT COUNT(*) FROM chat_handle_join h WHERE h.chat_id = j.chat_id) = 1
                   GROUP BY j.chat_id ORDER BY COUNT(*) DESC, j.chat_id"""
            )
        ]
        deleted_chat, orphan_chat = one_to_one[0], one_to_one[1]

        def newest_texts(chat_id: int, n: int) -> list[tuple[int, str, str]]:
            rows = conn.execute(
                """SELECT m.ROWID, m.text, h.id FROM message m
                   JOIN chat_message_join j ON j.message_id = m.ROWID
                   JOIN handle h ON h.ROWID = m.handle_id
                   WHERE j.chat_id = ? AND TRIM(COALESCE(m.text, '')) != ''
                     AND COALESCE(m.associated_message_type, 0) = 0
                     AND (SELECT COUNT(*) FROM chat_message_join k WHERE k.message_id = m.ROWID) = 1
                   ORDER BY m.ROWID DESC LIMIT ?""",
                (chat_id, n),
            ).fetchall()
            assert len(rows) == n, f"chat {chat_id} has too few text messages for the recovery copy"
            return sorted(rows)

        deleted = newest_texts(deleted_chat, 3)
        orphaned = newest_texts(orphan_chat, 2)
        delete_date = int((DELETED_AT - _APPLE_EPOCH).total_seconds()) * 1_000_000_000
        for message_id, _, _ in deleted:
            conn.execute("DELETE FROM chat_message_join WHERE message_id = ?", (message_id,))
            conn.execute(
                "INSERT INTO chat_recoverable_message_join (chat_id, message_id, delete_date) VALUES (?, ?, ?)",
                (deleted_chat, message_id, delete_date),
            )
        for message_id, _, _ in orphaned:
            conn.execute("DELETE FROM chat_message_join WHERE message_id = ?", (message_id,))
        message_rows = conn.execute("SELECT COUNT(*) FROM message").fetchone()[0]
        conn.commit()
        # The engine opens backup files "immutable", so nothing may stay in a -wal file.
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    finally:
        conn.close()
    for suffix in ("-wal", "-shm"):
        with contextlib.suppress(FileNotFoundError):
            os.remove(f"{db_path}{suffix}")

    return RecoveryPlan(
        backup_dir=dest,
        udid=RECOVERY_UDID,
        deleted_chat_id=deleted_chat,
        deleted=[(m, t) for m, t, _ in deleted],
        orphan_chat_id=orphan_chat,
        orphan_handle=orphaned[0][2],
        orphaned=[(m, t) for m, t, _ in orphaned],
        message_rows=message_rows,
        original_counts=original_counts,
    )


# ── A backup with WhatsApp ───────────────────────────────────────────────────

@dataclass
class WhatsAppPlan:
    backup_dir: Path
    udid: str
    password: Optional[str]
    scenario: "whatsapp_backup.Scenario"


# ── A backup with everything one person can have ─────────────────────────────

PERSON_UDID = "00008120-0000000000BEEF02"
PERSON_NUMBER = "+12025550101"  # WhatsApp's Riley Sample, who also calls and leaves voicemail
AMR_BYTES = AMR_MAGIC + b"\n" + (b"\x3c" + bytes(31)) * 5  # a tenth of a second of silence
VOICEMAIL_TRANSCRIPT = 'Call me back <b>soon</b> & bring "snacks"'
_APPLE_EPOCH_UNIX = 978307200


def _iso_seconds(iso: str) -> int:
    return int(datetime.fromisoformat(iso).replace(tzinfo=timezone.utc).timestamp())


def _sqlite_bytes(build: Callable[[sqlite3.Connection], None]) -> bytes:
    """The bytes of a new SQLite file that ``build`` fills (rollback journal, so nothing is left in a -wal)."""
    import tempfile
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "db.sqlite"
        conn = sqlite3.connect(str(path))
        try:
            build(conn)
            conn.commit()
        finally:
            conn.close()
        return path.read_bytes()


def _call_history(calls: list[tuple]) -> bytes:
    """CallHistory.storedata with ``calls``: (Z_PK, address, iso date, seconds, outgoing, answered, provider, type)."""
    def build(conn):
        conn.execute("CREATE TABLE ZCALLRECORD (Z_PK INTEGER PRIMARY KEY, ZADDRESS TEXT, ZNAME TEXT, ZDATE REAL, "
                     "ZDURATION REAL, ZCALLTYPE INTEGER, ZORIGINATED INTEGER, ZANSWERED INTEGER, "
                     "ZSERVICE_PROVIDER TEXT, ZIS_VIDEO INTEGER)")
        for pk, address, iso, seconds, outgoing, answered, provider, call_type in calls:
            conn.execute("INSERT INTO ZCALLRECORD VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 0)",
                         (pk, address, _iso_seconds(iso) - _APPLE_EPOCH_UNIX, seconds, call_type,
                          int(outgoing), int(answered), provider))
    return _sqlite_bytes(build)


def _voicemail_db(rows: list[tuple]) -> bytes:
    """voicemail.db with ``rows``: (ROWID, iso date, sender, seconds); all in the Voicemail list."""
    def build(conn):
        conn.execute("CREATE TABLE voicemail (ROWID INTEGER PRIMARY KEY, remote_uid INTEGER, date INTEGER, "
                     "token TEXT, sender TEXT, callback_num TEXT, duration INTEGER, expiration INTEGER, "
                     "trashed_date INTEGER, flags INTEGER, receiver TEXT, label TEXT)")
        for rowid, iso, sender, seconds in rows:
            conn.execute("INSERT INTO voicemail (ROWID, date, sender, duration, flags, trashed_date) "
                         "VALUES (?, ?, ?, ?, ?, 0)", (rowid, _iso_seconds(iso), sender, seconds, 0x200001))
    return _sqlite_bytes(build)


@dataclass
class PersonPlan:
    backup_dir: Path
    udid: str
    scenario: "whatsapp_backup.Scenario"   # WhatsApp's part
    sms_chat_id: int                       # a Messages conversation with the id of WhatsApp's Riley chat
    sms_message_id: int                    # the message in it that has the attachments below
    sms_attachments: dict                  # Messages attachment id -> (name, bytes, or None when not in the backup)
    call_ids: list                         # CallHistory.storedata's Z_PKs
    voicemail_audio: dict                  # voicemail ROWID -> AMR bytes, None when the audio isn't in the backup


def make_person_copy(source: Path, dest: Path, scenario) -> PersonPlan:
    """Einstein's backup with WhatsApp, call history, voicemail and Messages attachments added.

    Everything one person in People can have, in one backup, with the ids
    colliding the way they do on real phones: the Messages conversation the
    attachments are in has the id of WhatsApp's Riley chat, and the Messages
    attachments have the ids of WhatsApp's photo, missing photo and document,
    so a save that mixed the two sources up would show it.
    """
    wb = whatsapp_backup
    sms_attachments = {
        wb.ATT_IMAGE: ("IMG_0002.jpg", wb.jpeg((50, 40), (200, 30, 30)), "image/jpeg"),
        wb.ATT_DOCUMENT: ("clip.mov", b"\x00\x00\x00\x14ftypqt  " + b"fictional movie" * 4, "video/quicktime"),
        wb.ATT_MISSING_IMAGE: ("IMG_0009.heic", None, "image/heic"),
    }
    folder = "Library/SMS/Attachments/7f/07"
    files = dict(scenario.files)
    for att_id, (name, data, _) in sms_attachments.items():
        if data is not None:
            files[("MediaDomain", f"{folder}/{att_id}/{name}")] = data
    call_ids = [1, 2]
    files[("HomeDomain", "Library/CallHistoryDB/CallHistory.storedata")] = _call_history([
        (1, PERSON_NUMBER, "2024-03-02T09:00:00", 125, True, False, "com.apple.Telephony", 1),
        (2, PERSON_NUMBER, "2024-03-03T18:30:00", 0, False, False, "com.apple.FaceTime", 16),
    ])
    voicemail_audio = {1: AMR_BYTES, 2: None}
    files[("HomeDomain", "Library/Voicemail/voicemail.db")] = _voicemail_db([
        (1, "2024-03-04T10:00:00", PERSON_NUMBER, 23),
        (2, "2024-03-05T10:00:00", PERSON_NUMBER, 61),
    ])
    files[("HomeDomain", "Library/Voicemail/1.amr")] = voicemail_audio[1]
    files[("HomeDomain", "Library/Voicemail/1.transcript")] = plistlib.dumps(
        {"transcriptionString": VOICEMAIL_TRANSCRIPT})

    from types import SimpleNamespace
    whatsapp_backup.make_plain_copy(source, dest, SimpleNamespace(files=files), udid=PERSON_UDID,
                                    device_name="Person test copy")

    db_path = dest / SMS_DB_ID[:2] / SMS_DB_ID
    conn = sqlite3.connect(str(db_path))
    try:
        # iOS's triggers call functions only Messages defines; a test copy doesn't need them.
        for (trigger,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'trigger'").fetchall():
            conn.execute(f'DROP TRIGGER "{trigger}"')
        chat_id = wb.CHAT_RILEY
        row = conn.execute(
            """SELECT m.ROWID FROM message m JOIN chat_message_join j ON j.message_id = m.ROWID
               WHERE j.chat_id = ? AND COALESCE(m.associated_message_type, 0) = 0
                 AND TRIM(COALESCE(m.text, '')) != ''
                 AND (SELECT COUNT(*) FROM chat_message_join k WHERE k.message_id = m.ROWID) = 1
               ORDER BY m.ROWID DESC LIMIT 1""", (chat_id,)).fetchone()
        assert row, f"Einstein's backup has no text message in conversation {chat_id} for the person copy"
        message_id = row[0]
        for att_id, (name, data, mime) in sms_attachments.items():
            conn.execute(
                "INSERT INTO attachment (ROWID, guid, original_guid, filename, mime_type, transfer_name, total_bytes) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (att_id, f"person-att-{att_id}", f"person-att-{att_id}", f"~/{folder}/{att_id}/{name}", mime, name,
                 len(data or b"")))
            conn.execute("INSERT INTO message_attachment_join (message_id, attachment_id) VALUES (?, ?)",
                         (message_id, att_id))
        conn.execute("UPDATE message SET cache_has_attachments = 1 WHERE ROWID = ?", (message_id,))
        conn.commit()
        # The engine opens backup files "immutable", so nothing may stay in a -wal file.
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    finally:
        conn.close()
    for suffix in ("-wal", "-shm"):
        with contextlib.suppress(FileNotFoundError):
            os.remove(f"{db_path}{suffix}")

    return PersonPlan(
        backup_dir=dest, udid=PERSON_UDID, scenario=scenario, sms_chat_id=chat_id, sms_message_id=message_id,
        sms_attachments={att_id: (name, data) for att_id, (name, data, _) in sms_attachments.items()},
        call_ids=call_ids, voicemail_audio=voicemail_audio,
    )


# ── A backup with Podcasts ───────────────────────────────────────────────────

@dataclass
class PodcastPlan:
    backup_dir: Path
    udid: str
    password: Optional[str]
    scenario: "podcasts_backup.Scenario"


# ── A backup with Voice Memos or Calendar ────────────────────────────────────

@dataclass
class LibraryPlan:
    backup_dir: Path
    udid: str
    password: Optional[str]
    scenario: Any  # voice_memos_backup.Scenario or calendar_backup.Scenario


# ── Small checks ─────────────────────────────────────────────────────────────

def decoded(result: dict, what: str = "data") -> bytes:
    """The base64 ``data`` of a result, decoded strictly."""
    assert "error" not in result, f"{what}: {result.get('error')}"
    data = result.get("data")
    assert isinstance(data, str) and data, f"{what}: no base64 data in {sorted(result)}"
    return base64.b64decode(data, validate=True)


def read_csv(path: Path) -> list[list[str]]:
    with open(path, newline="", encoding="utf-8-sig") as f:
        return list(csv.reader(f))


def files_under(folder: Path) -> list[Path]:
    return sorted(p for p in Path(folder).rglob("*") if p.is_file()) if Path(folder).exists() else []


def same_path(a, b) -> bool:
    return os.path.normcase(os.path.realpath(str(a))) == os.path.normcase(os.path.realpath(str(b)))


def local_day(iso: str) -> str:
    """The local YYYY-MM-DD of an ISO 8601 time; the engine is this process's child, so same time zone."""
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone().date().isoformat()


def assert_error_dict(result: Any, contains: str = "") -> None:
    """A result-level error ({"error": "..."}), the shape the UI shows instead of crashing."""
    assert isinstance(result, dict) and isinstance(result.get("error"), str) and result["error"], result
    assert contains.lower() in result["error"].lower(), result
