"""Contract tests for the engine's JSON-RPC interface: every method, through the real process.

Each method in ``SidecarServer.methods`` (python/main.py) has a case in CONTRACT
below. The cases start the real engine (python/main.py, or the binary named by
``$OPENEXTRACT_SIDECAR``), open a generated backup and call the method over
stdin/stdout the way the app does, then check what comes back: its shape, the
files it writes, and the values the backup's answer key gives.
test_every_engine_method_has_a_contract_case fails when the engine serves a
method with no case here, and says what to add.

Backups: Maren (every data type filled; encrypted copy, password "test") and
Einstein (Messages and Contacts only, so every other method must come back
cleanly empty), written by ios-backup-core's backupgen (corpus/synthetic.py)
into the corpus cache. WhatsApp, which backupgen doesn't write, comes from
whatsapp_backup.py: a copy of Einstein's backup with WhatsApp added (so
sms.db's ids and WhatsApp's collide) and an encrypted backup holding only
WhatsApp. Podcasts, likewise, come from podcasts_backup.py: a copy of
Einstein's backup with an Apple Podcasts library added, and an encrypted
backup holding only that library; Voice Memos and Calendar the same way, from
voice_memos_backup.py and calendar_backup.py. Without backupgen, or without network the first time
Maren's photos are needed, these tests skip, unless OPENEXTRACT_REQUIRE_GENERATED=1
(set in CI) makes that a failure.

The corpus tests (python/tests/corpus, run with -m corpus) compare every record
with the answer keys. This file checks the interface: every method answers with
the right shape or a clean error, the engine survives bad input, stdout carries
nothing but JSON-RPC, and the common calls stay fast (PERF_BUDGETS).

    pytest python/tests/test_rpc_contract.py -v
"""

from __future__ import annotations

import hashlib
import html
import io
import json
import os
import plistlib
import re
import shutil
import sys
import time
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import datetime
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Callable

import pytest
from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent))
from rpc_contract_support import (  # noqa: E402
    AMR_MAGIC,
    M4A_MAGIC,
    DELETED_AT,
    DEVICE_SETUP_PREFIXES,
    EINSTEIN,
    EINSTEIN_ENCRYPTED,
    JPEG_MAGIC,
    MAREN,
    MAREN_ENCRYPTED,
    PDF_MAGIC,
    TESTPERSONA,
    TESTPERSONA_ENCRYPTED,
    VOICEMAIL_TRANSCRIPT,
    BackupEngine,
    ContractRuntime,
    Engine,
    ProtocolError,
    SidecarError,
    assert_error_dict,
    decoded,
    engine_methods,
    files_under,
    generated_backup,
    local_day,
    methods_needing_an_open_backup,
    read_csv,
    same_path,
)
from bundle_schema import check_bundle, read_lines  # noqa: E402
import whatsapp_backup as wb  # noqa: E402
import podcasts_backup as pb  # noqa: E402
import voice_memos_backup as vb  # noqa: E402
import calendar_backup as cb  # noqa: E402
import files_backup as fb  # noqa: E402
import everything_plan  # noqa: E402

# ── Performance budgets ──────────────────────────────────────────────────────
# Seconds of wall-clock time for one cold call on a freshly started engine with
# Maren's backup (1,410 messages, 170 photos), timed from this process, so they
# include the JSON-RPC round trip. Measured on an M-series Mac (2026-11, worst
# of 3 runs): engine start 0.24 s; open_backup 0.002; list_conversations 0.005;
# get_messages 0.004; list_photos 0.012; get_photo_thumbnail 0.056;
# search_messages 0.014; get_backup_stats 0.013; get_year_counts 0.013;
# get_attachment's thumbnail 0.011. On a Windows 11 PC: start 0.27 s, every
# call 0.025 s or less.
# A budget is 4x that, rounded up, but never under 1 s for a call (10 s to
# start): hosted CI runners are several times slower and Windows ones add
# Defender scans and slow first file opens, and a flaky budget is worse than
# none. So these catch a call becoming 100x slower (a scan per row, a re-read
# per page), not a 2x drift. test_performance_budgets prints the measured
# times, so the CI log shows the trend.
PERF_BUDGETS = {
    "engine_start": 10.0,        # process start to the {"status":"ready"} line (imports)
    "open_backup": 1.0,
    "list_conversations": 1.0,
    "get_messages": 1.0,         # first page (50) of the biggest conversation
    "get_attachment_thumb": 1.0,  # a message photo's first thumbnail: decode a 1600 px JPEG, scale, re-encode
    "list_photos": 1.0,          # first page (100)
    "get_photo_thumbnail": 1.0,  # first thumbnail: decode a 1600 px JPEG, scale, re-encode
    "search_messages": 1.0,      # a common word across every conversation
    "get_backup_stats": 1.0,     # reads every database in the backup
    "get_year_counts": 1.0,      # first call: counts every data type for the whole backup
}

SEARCH_WORD = "bread"  # in Maren's busiest conversation more than once
FAKE_UDID = "00000000-0000000000000000"  # no iPhone has it; no CI runner has an iPhone at all
TIMELINE_TYPES = {"message", "whatsapp", "call", "photo", "voicemail", "note", "browser"}
PERSON_TYPES = {"message", "whatsapp", "call", "voicemail"}
BACKUP_PHASES = {"negotiating", "waiting", "passcode", "backing_up", "finalizing"}


# ── Fixtures ─────────────────────────────────────────────────────────────────

@pytest.fixture(scope="session")
def runtime(tmp_path_factory):
    rt = ContractRuntime(tmp_path_factory)
    yield rt
    rt.close()


class Ctx:
    """What a contract case can use: the shared engines (started on first use) and a temp folder."""

    def __init__(self, runtime: ContractRuntime, tmp_path: Path):
        self.runtime = runtime
        self.tmp = tmp_path

    @property
    def maren(self) -> BackupEngine:
        return self.runtime.backup(MAREN)

    @property
    def maren_enc(self) -> BackupEngine:
        return self.runtime.backup(MAREN_ENCRYPTED)

    @property
    def einstein(self) -> BackupEngine:
        return self.runtime.backup(EINSTEIN)

    @property
    def testpersona(self) -> BackupEngine:
        return self.runtime.backup(TESTPERSONA)

    @property
    def testpersona_enc(self) -> BackupEngine:
        return self.runtime.backup(TESTPERSONA_ENCRYPTED)

    @property
    def whatsapp(self) -> BackupEngine:
        """Einstein's backup with WhatsApp added; ``.plan.scenario`` says what's in it."""
        return self.runtime.whatsapp()

    @property
    def whatsapp_enc(self) -> BackupEngine:
        """An encrypted backup holding only WhatsApp (password "test")."""
        return self.runtime.whatsapp(encrypted=True)

    @property
    def person(self) -> BackupEngine:
        """Einstein's backup with WhatsApp, call history, voicemail and Messages attachments added, the
        ids colliding across Messages and WhatsApp; ``.plan`` says what's in it (make_person_copy)."""
        return self.runtime.person()

    @property
    def podcasts(self) -> BackupEngine:
        """Einstein's backup with an Apple Podcasts library added; ``.plan.scenario`` says what's in it."""
        return self.runtime.podcasts()

    @property
    def podcasts_enc(self) -> BackupEngine:
        """An encrypted backup holding only the Podcasts library (password "test")."""
        return self.runtime.podcasts(encrypted=True)

    @property
    def voice_memos(self) -> BackupEngine:
        """Einstein's backup with the Voice Memos test library added; ``.plan.scenario`` says what's in it."""
        return self.runtime.voice_memos()

    @property
    def voice_memos_enc(self) -> BackupEngine:
        """An encrypted backup holding only the Voice Memos test library (password "test")."""
        return self.runtime.voice_memos(encrypted=True)

    @property
    def calendar(self) -> BackupEngine:
        """Einstein's backup with the Calendar test database added; ``.plan.scenario`` says what's in it."""
        return self.runtime.calendar()

    @property
    def calendar_enc(self) -> BackupEngine:
        """An encrypted backup holding only the Calendar test database (password "test")."""
        return self.runtime.calendar(encrypted=True)

    @property
    def plain(self) -> Engine:
        """An engine with no backup open."""
        return self.runtime.engine("plain")

    @property
    def device(self) -> Engine:
        """The engine for the live-iPhone methods, kept apart from the backup engines."""
        return self.runtime.engine("device")

    def out(self, name: str) -> Path:
        """A path in the test's temp folder that doesn't exist yet."""
        return self.tmp / name

    def folder(self, name: str) -> Path:
        """A new, empty folder (the app's folder picker always hands over an existing one)."""
        path = self.tmp / name
        path.mkdir(parents=True)
        return path


@pytest.fixture
def ctx(runtime, tmp_path) -> Ctx:
    return Ctx(runtime, tmp_path)


# ── One case per engine method ───────────────────────────────────────────────

CONTRACT: dict[str, Callable[[Ctx], None]] = {}


def contract(method: str):
    def register(case):
        assert method not in CONTRACT, f"two contract cases for {method}"
        CONTRACT[method] = case
        return case
    return register


@contract("ping")
def case_ping(ctx):
    result = ctx.plain.call("ping")
    assert result["status"] == "ok"
    assert isinstance(result["version"], str) and result["version"]


@contract("list_backups")
def case_list_backups(ctx):
    m = ctx.maren
    # A backup folder itself: that backup and nothing else (#81)
    result = m.call("list_backups", {"path": str(m.backup_dir)})
    assert len(result["backups"]) == 1, result
    found = result["backups"][0]
    assert found["udid"] == m.udid
    assert same_path(found["backup_dir"], m.backup_dir)
    assert found["encrypted"] is False
    assert found["product_version"] == m.expected["ios"]
    assert found["product_type"] == m.expected["product_type"]
    assert found["device_name"]
    assert found["size_bytes"] is None  # get_backup_size works it out later
    # A folder holding backups: each one in it
    result = m.call("list_backups", {"path": str(m.backup_dir.parent)})
    assert [b["udid"] for b in result["backups"]] == [m.udid]
    assert same_path(result["search_dirs"][0], m.backup_dir.parent)
    enc = ctx.maren_enc
    assert [b["encrypted"] for b in enc.call("list_backups", {"path": str(enc.backup_dir)})["backups"]] == [True]
    # No path: the OS's usual folders. What's in them depends on the machine, so the shape only.
    result = ctx.plain.call("list_backups", {})
    assert isinstance(result["backups"], list) and isinstance(result["search_dirs"], list)
    assert isinstance(result.get("permission_denied", []), list)
    for backup in result["backups"]:
        assert {"udid", "backup_dir", "encrypted", "device_name"} <= set(backup), backup


@contract("open_backup")
def case_open_backup(ctx):
    m = ctx.maren
    result = m.open()  # opening again replaces the open backup
    assert result["status"] == "open"
    info = result["info"]
    assert info["udid"] == m.udid and info["encrypted"] is False
    assert info["product_version"] == m.expected["ios"]
    assert same_path(info["backup_dir"], m.backup_dir)
    assert len(m.rpc("list_conversations")["conversations"]) == len(m.expected["conversations"])

    enc = ctx.maren_enc
    result = enc.open(password=None)
    assert result["status"] == "password_required" and result["info"]["encrypted"] is True
    err = enc.error("open_backup", {"udid": enc.udid, "password": "not-the-password", "backup_dir": str(enc.backup_dir)})
    assert re.search(r"decrypt|password|passphrase", err.message, re.I), err.message
    # Neither attempt closed the backup that was already open
    assert len(enc.rpc("list_conversations")["conversations"]) == len(enc.expected["conversations"])
    result = enc.open()
    assert result["status"] == "open" and result["info"]["encrypted"] is True

    # An empty folder and a UDID no backup has: an error the UI can show
    err = ctx.plain.error("open_backup", {"udid": FAKE_UDID, "backup_dir": str(ctx.folder("not-a-backup"))})
    assert err.message.startswith(("BACKUP_MISSING:", "FULL_DISK_ACCESS_REQUIRED:")), err.message


@contract("validate_password")
def case_validate_password(ctx):
    enc = ctx.maren_enc
    params = {"udid": enc.udid, "backup_dir": str(enc.backup_dir)}
    assert enc.call("validate_password", {**params, "password": enc.password}) == {"valid": True}
    result = enc.call("validate_password", {**params, "password": "not-the-password"})
    assert result["valid"] is False and result["error"], result
    m = ctx.maren  # not encrypted: any password will do
    assert m.call("validate_password", {"udid": m.udid, "password": "x", "backup_dir": str(m.backup_dir)}) == {"valid": True}
    result = ctx.plain.call("validate_password", {"udid": FAKE_UDID, "password": "x", "backup_dir": str(ctx.folder("empty"))})
    assert result == {"valid": False, "error": "Backup not found"}


@contract("get_backup_size")
def case_get_backup_size(ctx):
    m = ctx.maren
    # The engine's definition: the files in the backup's two-character folders
    on_disk = sum(
        f.stat().st_size
        for d in m.backup_dir.iterdir() if d.is_dir() and len(d.name) == 2
        for f in d.iterdir() if f.is_file()
    )
    for _ in range(2):  # the second answer comes from ~/.openextract/size_cache.json
        result = m.call("get_backup_size", {"backup_dir": str(m.backup_dir)})
        assert result["size_bytes"] == on_disk > 0
        assert result["size_gb"] == round(on_disk / 1024 ** 3, 2)


@contract("check_backup_files")
def case_check_backup_files(ctx):
    # A backup that finished has every file it lists in its folder (OE-102 was one that didn't).
    for engine in (ctx.maren, ctx.maren_enc):
        result = engine.rpc("check_backup_files")
        assert result["listed"] > 0, result
        assert result["missing"] == 0, result
        assert result["missing_by_area"] == {"photos": 0, "messages": 0, "other": 0}


def messages_and_rows(expected) -> tuple[int, int]:
    """How many messages an answer key has, and how many rows with the reactions to them (message_counts.py)."""
    return sum(not msg["is_reaction"] for msg in expected["messages"]), len(expected["messages"])


@contract("list_conversations")
def case_list_conversations(ctx):
    m = ctx.maren
    result = m.rpc("list_conversations")
    assert "error" not in result and "empty_reason" not in result, result
    conversations = result["conversations"]
    expected = {c["chat_identifier"]: c for c in m.expected["conversations"]}
    assert sorted(c["chat_identifier"] for c in conversations) == sorted(expected)
    # Its messages, and every row it pages through, reactions too
    messages, rows = messages_and_rows(m.expected)
    assert messages < rows and sum(c["message_count"] for c in conversations) == messages
    assert sum(c["row_count"] for c in conversations) == rows
    for c in conversations:
        assert isinstance(c["chat_id"], int) and isinstance(c["message_count"], int)
        assert isinstance(c["display_name"], str) and c["display_name"]
        assert c["is_group"] is expected[c["chat_identifier"]]["is_group"]
        local_day(c["last_message_date"])  # a real ISO 8601 time


@contract("get_messages")
def case_get_messages(ctx):
    m = ctx.maren
    conv = m.biggest_conversation
    chat_id, total = conv["chat_id"], conv["row_count"]
    page = m.rpc("get_messages", chat_id=chat_id, offset=0, limit=50)
    # Offsets and total go by every row; what the screen says there are is the messages alone
    assert page["message_total"] == conv["message_count"] < total
    assert (page["total"], page["offset"], page["limit"], page["next_offset"]) == (total, 0, 50, 50)
    assert len(page["messages"]) == 50
    ids = [msg["message_id"] for msg in page["messages"]]
    assert ids == sorted(ids) and len(set(ids)) == 50  # oldest first within the page
    for msg in page["messages"]:
        assert {"message_id", "text", "date", "is_from_me", "sender", "attachments", "is_reaction"} <= set(msg)
        assert isinstance(msg["is_from_me"], bool) and isinstance(msg["attachments"], list)
        local_day(msg["date"])
    # The next page holds the 50 before those
    older = m.rpc("get_messages", chat_id=chat_id, offset=50, limit=50)["messages"]
    assert len(older) == 50 and max(msg["message_id"] for msg in older) < min(ids)
    # The last page is short and ends the conversation
    last = m.rpc("get_messages", chat_id=chat_id, offset=total - 7, limit=50)
    assert len(last["messages"]) == 7 and last["next_offset"] == total
    # A date range with nothing in it
    empty = m.rpc("get_messages", chat_id=chat_id, offset=0, limit=50,
                  date_from="1990-01-01T00:00:00Z", date_to="1990-12-31T23:59:59Z")
    assert empty["messages"] == [] and empty["total"] == empty["message_total"] == 0
    # A date range from one message to another: the messages in it, without the reactions
    messages = m.messages_of(chat_id)
    first, last = messages[total // 4]["date"], messages[total // 2]["date"]
    within = [msg for msg in messages if first <= msg["date"] <= last]
    some = m.rpc("get_messages", chat_id=chat_id, offset=0, limit=1, date_from=first, date_to=last)
    assert (some["total"], some["message_total"]) == (len(within), sum(not msg["is_reaction"] for msg in within))
    assert 0 < some["message_total"] < some["total"]


@contract("get_attachment")
def case_get_attachment(ctx):
    for engine in (ctx.maren, ctx.maren_enc):
        with_attachment = [msg for msg in engine.expected["messages"] if msg["attachment"]]
        assert len(engine.attachments) == len(with_attachment) > 0
        # get_messages says what each one is and that its file is in the backup
        for _, _, att in engine.attachments:
            assert att["available"] is True and att["is_sticker"] is False, att
            assert att["uti"] == "public.jpeg", att
        for _, _, att in engine.attachments[:6]:
            what = f"attachment {att['attachment_id']}"
            result = engine.rpc("get_attachment", attachment_id=att["attachment_id"])
            data = decoded(result, what)
            assert result["filename"] == att["transfer_name"]
            assert result["mime_type"] == att["mime_type"] == "image/jpeg"
            assert data.startswith(JPEG_MAGIC) and len(data) == att["total_bytes"] == result["size"]
            # A thumbnail: a small JPEG, with the whole photo's size as it is shown
            thumb = engine.rpc("get_attachment", attachment_id=att["attachment_id"], thumbnail=True)
            small = decoded(thumb, f"{what} thumbnail")
            assert thumb["mime_type"] == "image/jpeg" and small.startswith(JPEG_MAGIC) and len(small) < len(data)
            assert (thumb["filename"], thumb["size"]) == (att["transfer_name"], att["total_bytes"])
            with Image.open(io.BytesIO(small)) as img, Image.open(io.BytesIO(data)) as photo:
                assert max(img.size) <= 400, img.size
                assert (thumb["width"], thumb["height"]) == ImageOps.exif_transpose(photo).size
            assert engine.rpc("get_attachment", attachment_id=att["attachment_id"], thumbnail=True) == thumb  # kept
            # A copy under its own name, outside the backup, in the engine's folder of copies
            copy = engine.rpc("get_attachment", attachment_id=att["attachment_id"], as_file=True)
            path = Path(copy["path"])
            assert path.name == att["transfer_name"] and path.read_bytes() == data
            assert (copy["mime_type"], copy["filename"], copy["size"], copy["openable"]) == \
                ("image/jpeg", att["transfer_name"], att["total_bytes"], True)
            assert engine.backup_dir.resolve() not in path.resolve().parents
            assert path.parent.parent.parent.name.startswith("openextract-messages-"), path
        for flags in ({}, {"thumbnail": True}, {"as_file": True}):
            assert engine.rpc("get_attachment", attachment_id=10 ** 9, **flags) == {"error": "Attachment not found"}

    # A backup copied only partway (OE-102): one photo's file isn't in its folder
    m = ctx.maren
    _, _, gone = m.attachments[0]
    partial = ctx.tmp / "partial" / m.udid
    shutil.copytree(m.backup_dir, partial, copy_function=_link_or_copy)
    file_id = hashlib.sha1(f"MediaDomain-{gone['filename'].removeprefix('~/')}".encode()).hexdigest()
    (partial / file_id[:2] / file_id).unlink()
    engine = ctx.runtime.fresh("partial")
    assert engine.call("open_backup", {"udid": m.udid, "backup_dir": str(partial)})["status"] == "open"
    page = engine.call("get_messages", {"udid": m.udid, "chat_id": next(c for c, msg, a in m.attachments if a is gone),
                                        "offset": 0, "limit": 10_000})
    found = {a["attachment_id"]: a["available"] for msg in page["messages"] for a in msg["attachments"]}
    assert found[gone["attachment_id"]] is False and sum(found.values()) == len(found) - 1, found
    for flags in ({}, {"thumbnail": True}, {"as_file": True}):
        result = engine.call("get_attachment", {"udid": m.udid, "attachment_id": gone["attachment_id"], **flags})
        assert result == {"error": "This file isn't in the backup", "empty_reason": "not_in_backup"}, (flags, result)


def _link_or_copy(src, dest):
    """Copy a backup's file for a test that changes the copy: a hard link where the disk allows one (quick)."""
    try:
        os.link(src, dest)
    except OSError:
        shutil.copy2(src, dest)
    return dest


@contract("get_message_offset")
def case_get_message_offset(ctx):
    m = ctx.maren
    conv = m.biggest_conversation
    messages = m.messages_of(conv["chat_id"])
    assert len(messages) == conv["row_count"]
    for target in (messages[-1], messages[len(messages) // 2], messages[3], messages[0]):
        result = m.rpc("get_message_offset", chat_id=conv["chat_id"], message_id=target["message_id"])
        # get_messages' order: newest first by date, then message id
        key = (target["date"], target["message_id"])
        newer = sum(1 for msg in messages if (msg["date"], msg["message_id"]) > key)
        assert result == {"offset": newer, "found": True}
        # That offset opens the conversation at the message
        page = m.rpc("get_messages", chat_id=conv["chat_id"], offset=result["offset"], limit=1)
        assert page["messages"][0]["message_id"] == target["message_id"]
    other = next(c for c in m.conversations if c["chat_id"] != conv["chat_id"])
    result = m.rpc("get_message_offset", chat_id=other["chat_id"], message_id=messages[0]["message_id"])
    assert result["found"] is False


@contract("count_messages")
def case_count_messages(ctx):
    m = ctx.maren
    ids = [c["chat_id"] for c in m.conversations]
    # With no dates: every message, as the list has it
    assert m.rpc("count_messages", chat_ids=ids)["counts"] == {str(c["chat_id"]): c["message_count"] for c in m.conversations}
    # From one message's date to another's, both included: what a page for those dates holds
    messages = sorted(m.messages_of(m.biggest_conversation["chat_id"]), key=lambda msg: (msg["date"], msg["message_id"]))
    first, last = messages[len(messages) // 4]["date"], messages[len(messages) // 2]["date"]
    counts = m.rpc("count_messages", chat_ids=ids, date_from=first, date_to=last)["counts"]
    for chat_id in ids:
        within = [msg for msg in m.messages_of(chat_id) if first <= msg["date"] <= last]
        page = m.rpc("get_messages", chat_id=chat_id, offset=0, limit=10_000, date_from=first, date_to=last)
        assert page["total"] == len(within)
        assert counts[str(chat_id)] == page["message_total"] == sum(not msg["is_reaction"] for msg in within)
        assert {msg["message_id"] for msg in page["messages"]} == {msg["message_id"] for msg in within}
    assert 0 < counts[str(m.biggest_conversation["chat_id"])] < len(messages)
    assert set(m.rpc("count_messages", chat_ids=ids, date_to="2000-01-01T00:00:00Z")["counts"].values()) == {0}
    assert m.rpc("count_messages", chat_ids=[]) == {"counts": {}}


@contract("search_messages")
def case_search_messages(ctx):
    m = ctx.maren
    conv = m.biggest_conversation
    messages = [msg for msg in m.messages_of(conv["chat_id"])
                if not msg["is_reaction"] and len(msg["text"] or "") >= 20]
    target = messages[len(messages) // 3]
    query = target["text"][3:18]
    result = m.rpc("search_messages", query=query)
    assert result["query"] == query
    assert target["message_id"] in {r["message_id"] for r in result["results"]}
    for r in result["results"]:
        assert query.lower() in r["text"].lower()
        assert {"message_id", "text", "date", "is_from_me", "sender", "chat_id"} <= set(r)
    # Only in one conversation
    in_chat = m.rpc("search_messages", query=query, chat_id=conv["chat_id"])["results"]
    assert target["message_id"] in {r["message_id"] for r in in_chat}
    assert {r["chat_id"] for r in in_chat} == {conv["chat_id"]}
    # Text beyond ASCII (UTF-8 both ways)
    fancy = next(msg for msg in messages if any(ord(ch) > 127 for ch in msg["text"]))
    query = fancy["text"][-12:]
    assert fancy["message_id"] in {r["message_id"] for r in m.rpc("search_messages", query=query)["results"]}
    # A date range that leaves the message out
    before = m.rpc("search_messages", query=target["text"], date_to="2000-01-01T00:00:00Z")["results"]
    assert target["message_id"] not in {r["message_id"] for r in before}
    # By the app's rules (search_text.py): words in any order, without their accents or hyphens
    first, last = target["text"].split()[0], target["text"].split()[-1]
    swapped = f"{last[:1]}-{last[1:]} {first}" if last[:2].isalpha() else f"{last} {first}"
    assert target["message_id"] in {r["message_id"] for r in m.rpc("search_messages", query=swapped)["results"]}, swapped
    # The limit, and nothing found
    assert len(m.rpc("search_messages", query="the", limit=3)["results"]) == 3
    assert m.rpc("search_messages", query="zq-no-message-says-this-7f3a")["results"] == []


@contract("list_albums")
def case_list_albums(ctx):
    m = ctx.maren
    albums = m.rpc("list_albums")["albums"]
    everything = next(a for a in albums if a["id"] == "__all__")
    assert everything["asset_count"] == everything["in_backup"] == len(m.expected["photos"])
    expected = Counter(name for photo in m.expected["photos"] for name in photo["albums"])
    assert {a["title"]: a["asset_count"] for a in albums if not a["id"].startswith("__")} == dict(expected)
    for album in albums:
        assert album["in_backup"] == album["asset_count"]  # every photo's original is in this backup
    # Favorites and Hidden follow All Photos when the engine has them (nothing in maren is hidden).
    smart = {a["id"]: a["asset_count"] for a in albums if a["id"] in ("__favorites__", "__hidden__")}
    if smart:
        favorites = sum(1 for p in m.expected["photos"] if p["favorite"] and not p["trashed"])
        assert [a["id"] for a in albums[:3]] == ["__all__", "__favorites__", "__hidden__"]
        assert smart == {"__favorites__": favorites, "__hidden__": 0}
        assert all(a["parent_id"] is None for a in albums)  # maren's albums aren't in folders


@contract("list_photos")
def case_list_photos(ctx):
    m = ctx.maren
    expected = sorted(p["filename"] for p in m.expected["photos"])
    page = m.rpc("list_photos", offset=0, limit=100)
    assert len(page["photos"]) == 100
    assert (page["total"], page["in_backup"], page["not_in_backup"]) == (len(expected), len(expected), 0)
    assert page["source"] == "photos_sqlite"
    assert page["kinds"] == dict(Counter(p["kind"] for p in m.photos))
    for photo in page["photos"]:
        assert {"uuid", "filename", "file_hash", "kind", "date_created", "width", "height", "album_ids"} <= set(photo)
        assert photo["file_hash"] and photo["kind"] in ("photo", "video", "live_photo")
    rest = m.rpc("list_photos", offset=100, limit=100)["photos"]
    assert sorted(p["filename"] for p in page["photos"] + rest) == expected
    album = next(a for a in m.rpc("list_albums")["albums"] if not a["id"].startswith("__"))
    in_album = m.rpc("list_photos", offset=0, limit=500, album_id=album["id"])
    assert in_album["total"] == len(in_album["photos"]) == album["asset_count"]
    assert all(album["id"] in p["album_ids"] for p in in_album["photos"])
    favorites = m.rpc("list_photos", offset=0, limit=500, album_id="__favorites__")
    if favorites.get("source") == "photos_sqlite":  # an engine without Favorites can't filter by it
        assert all(p["favorite"] for p in favorites["photos"])
        assert favorites["total"] == sum(1 for p in m.expected["photos"] if p["favorite"] and not p["trashed"])

    # Dates (OE-193): the photos taken from date_from up to date_to, paged and counted on their own.
    def taken(p):
        return datetime.fromisoformat(p["date_created"]).timestamp()

    stamps = sorted({taken(p) for p in m.photos if p["date_created"]})
    low, high = stamps[len(stamps) // 4] - 0.5, stamps[len(stamps) // 2] - 0.5
    want = sorted(p["uuid"] for p in m.photos if p["date_created"] and low <= taken(p) < high)
    got, offset = [], 0
    while True:
        dated = m.rpc("list_photos", offset=offset, limit=7, date_from=low, date_to=high)
        got += dated["photos"]
        offset += 7
        if offset >= dated["total"]:
            break
    assert want and sorted(p["uuid"] for p in got) == want
    assert (dated["total"], dated["in_backup"], dated["not_in_backup"]) == (len(want), len(want), 0)
    assert m.rpc("list_photos", offset=0, limit=100, date_from=stamps[-1] + 1)["total"] == 0


def _photo_people_expected(engine: BackupEngine) -> list[dict]:
    """The answer key's People album as list_photo_people lists it: people (not pets), not merged away, with photos."""
    return [p for p in engine.expected.get("photo_people") or []
            if not p["pet"] and not p["merged_into"] and p["photos"]]


@contract("list_photo_people")
def case_list_photo_people(ctx):
    for engine in (ctx.testpersona, ctx.testpersona_enc):  # iOS 26 and iOS 17, plain and encrypted
        result = engine.rpc("list_photo_people")
        expected = _photo_people_expected(engine)
        if not expected:
            pytest.skip("the generated test persona has no People album: ios-backup-core is older than #39")
        assert result["source"] == "photos_sqlite"
        uuids = {p["id"]: p["uuid"] for p in engine.expected["photos"]}
        assert sorted((p["name"] or "", p["photo_count"]) for p in result["people"]) == sorted(
            (p["name"] or "", len(p["photos"])) for p in expected)
        for person in result["people"]:
            assert {"id", "name", "contact_uri", "photo_count", "in_backup", "not_in_backup",
                    "missing_from_folder", "face"} <= set(person)
            assert person["in_backup"] == person["photo_count"] and person["not_in_backup"] == 0
            face = person["face"]
            assert face["file_hash"] and 0 <= face["center_x"] <= 1 and 0 <= face["center_y"] <= 1 and face["size"] > 0
            page = engine.rpc("list_photos", offset=0, limit=100, person_ids=[person["id"]])
            key = next(p for p in expected if (p["name"] or "") == (person["name"] or ""))
            assert sorted(p["uuid"] for p in page["photos"]) == sorted(uuids[i] for i in key["photos"])
            assert (page["total"], page["in_backup"], page["not_in_backup"]) == (len(key["photos"]),) * 2 + (0,)
        assert result["people"] == sorted(result["people"], key=lambda p: -p["in_backup"])
        assert any(p["name"] is None for p in result["people"])  # most groups are never named
        ids = [p["id"] for p in result["people"]]
        together = engine.rpc("list_photos", offset=0, limit=100, person_ids=ids, person_match="all")
        anyone = engine.rpc("list_photos", offset=0, limit=100, person_ids=ids)
        assert together["in_backup"] == len(together["photos"]) < anyone["in_backup"] == len(anyone["photos"])
        assert engine.rpc("list_photos", offset=0, limit=100, person_ids=["999999"])["total"] == 0
        # An album, its favorites and someone stay on together
        def listed(**which):
            page = engine.rpc("list_photos", offset=0, limit=100, **which)
            assert (page["total"], page["in_backup"], sum(page["kinds"].values())) == (len(page["photos"]),) * 3
            return {p["uuid"] for p in page["photos"]}

        favorites = listed(favorites=True)
        assert favorites == {p["uuid"] for p in engine.expected["photos"] if p["favorite"] and not p["trashed"]}
        for album in (a["id"] for a in engine.rpc("list_albums")["albums"] if a["kind"] == "user"):
            there = listed(album_id=album)
            for who in ids:
                theirs = listed(person_ids=[who])
                assert listed(album_id=album, person_ids=[who]) == there & theirs
                assert listed(album_id=album, person_ids=[who], favorites=True) == there & theirs & favorites
        # Dates and people together (OE-193): the people's photos taken in that time, paged and counted.
        for match, listing in (("any", anyone), ("all", together)):
            def taken(p):
                return datetime.fromisoformat(p["date_created"]).timestamp()

            stamps = sorted({taken(p) for p in listing["photos"] if p["date_created"]})
            low, high = stamps[len(stamps) // 3] - 0.5, stamps[2 * len(stamps) // 3] + 0.5
            want = sorted(p["uuid"] for p in listing["photos"] if p["date_created"] and low <= taken(p) < high)
            got, offset = [], 0
            while True:
                page = engine.rpc("list_photos", offset=offset, limit=3, person_ids=ids, person_match=match,
                                  date_from=low, date_to=high)
                got += page["photos"]
                offset += 3
                if offset >= page["total"]:
                    break
            assert want and sorted(p["uuid"] for p in got) == want
            assert (page["total"], page["in_backup"], page["not_in_backup"]) == (len(want), len(want), 0)
    assert ctx.maren.rpc("list_photo_people")["people"] == []  # maren's library has no faces


@contract("get_face_thumbnail")
def case_get_face_thumbnail(ctx):
    for engine in (ctx.testpersona, ctx.testpersona_enc):  # the encrypted one hands out "dcim:" keys
        people = engine.rpc("list_photo_people")["people"]
        if not people:
            pytest.skip("the generated test persona has no People album: ios-backup-core is older than #39")
        face = people[0]["face"]
        result = engine.rpc("get_face_thumbnail", **face, px=80)
        image = Image.open(io.BytesIO(decoded(result, "face")))
        assert result["mime_type"] == "image/jpeg" and image.format == "JPEG" and image.size == (80, 80)
        assert result["cached"] is False
        again = engine.rpc("get_face_thumbnail", **face, px=80)
        assert again["cached"] is True and again["data"] == result["data"]
        assert "error" in engine.rpc("get_face_thumbnail", file_hash="no-such-file", center_x=0.5, center_y=0.5, size=0.1)


@contract("get_photo_thumbnail")
def case_get_photo_thumbnail(ctx):
    for engine in (ctx.maren, ctx.maren_enc):  # the encrypted one hands out "dcim:" keys
        photo = engine.photos[0]
        result = engine.rpc("get_photo_thumbnail", file_hash=photo["file_hash"], size=200)
        image = Image.open(io.BytesIO(decoded(result, "thumbnail")))
        assert result["mime_type"] == "image/jpeg" and image.format == "JPEG"
        assert max(image.size) == 200 and (result["width"], result["height"]) == image.size
        assert result["cached"] is False
        again = engine.rpc("get_photo_thumbnail", file_hash=photo["file_hash"], size=200)
        assert again["cached"] is True and again["data"] == result["data"]
        small = Image.open(io.BytesIO(decoded(engine.rpc("get_photo_thumbnail", file_hash=photo["file_hash"], size=64))))
        assert max(small.size) == 64
    assert_error_dict(ctx.maren.rpc("get_photo_thumbnail", file_hash="0" * 40), "not found")


@contract("get_photo")
def case_get_photo(ctx):
    for engine in (ctx.maren, ctx.maren_enc):
        for photo in engine.photos[:3]:
            result = engine.rpc("get_photo", file_hash=photo["file_hash"])
            data = decoded(result, "photo")
            assert result["mime_type"] == "image/jpeg" and data.startswith(JPEG_MAGIC)
            assert Image.open(io.BytesIO(data)).size == (photo["width"], photo["height"])
    assert_error_dict(ctx.maren.rpc("get_photo", file_hash="0" * 40), "not found")


@contract("get_photo_path")
def case_get_photo_path(ctx):
    for engine in (ctx.maren, ctx.maren_enc):
        photo = engine.photos[0]
        result = engine.rpc("get_photo_path", file_hash=photo["file_hash"])
        assert set(result) == {"path", "filename", "openable"}
        path = Path(result["path"])
        assert path.is_file() and path.stat().st_size > 0
        assert path.read_bytes()[:3] == JPEG_MAGIC
        # A file another app can open, so never the backup's own: there it is named by its
        # hash, with no extension, and macOS can run it instead of opening it (#297). An
        # unencrypted backup's is a copy under the iPhone's name; an encrypted one's is the
        # temp file it was decrypted to, which keeps the extension.
        assert result["openable"] is True and result["filename"] == photo["filename"]
        assert path.suffix == Path(photo["filename"]).suffix
        assert not path.resolve().is_relative_to(engine.backup_dir.resolve())
        if not engine.encrypted:
            assert path.name == photo["filename"]
    assert_error_dict(ctx.maren.rpc("get_photo_path", file_hash="0" * 40), "not found")


@contract("get_photo_metadata")
def case_get_photo_metadata(ctx):
    m = ctx.maren
    expected = {p["filename"]: p for p in m.expected["photos"]}
    titles = {a["id"]: a["title"] for a in m.rpc("list_albums")["albums"]}
    for photo in m.photos[:5]:
        meta = m.rpc("get_photo_metadata", asset_uuid=photo["uuid"])
        assert meta["uuid"] == photo["uuid"] and meta["filename"] == photo["filename"]
        want = expected[photo["filename"]]
        assert sorted(meta["album_names"]) == sorted(want["albums"]) == sorted(titles[i] for i in meta["album_ids"])
        assert abs(meta["latitude"] - want["lat"]) < 1e-5 and abs(meta["longitude"] - want["lon"]) < 1e-5
        assert (meta["width"], meta["height"]) == (want["width"], want["height"])
    assert_error_dict(m.rpc("get_photo_metadata", asset_uuid="00000000-0000-0000-0000-000000000000"), "not found")


@contract("list_voicemails")
def case_list_voicemails(ctx):
    m = ctx.maren
    voicemails = m.rpc("list_voicemails")["voicemails"]
    assert sorted((v["id"], v["duration"]) for v in voicemails) == \
        sorted((v["rowid"], v["duration"]) for v in m.expected["voicemails"])
    for v in voicemails:
        assert {"phone_number", "contact_name", "date_received", "is_read", "transcript", "folder"} <= set(v)
        assert v["folder"] == "voicemail"
        local_day(v["date_received"])
    everything = m.rpc("list_voicemails", include_deleted=True)
    assert everything["voicemails"] == voicemails
    assert everything["counts"] == {"voicemail": len(voicemails), "spam": 0, "deleted": 0}


@contract("check_voicemail")
def case_check_voicemail(ctx):
    # Counts only (OE-342/343): Maren's voicemails are all in Voicemail, each with its recording,
    # for the plain and the encrypted backup alike.
    for engine in (ctx.maren, ctx.maren_enc):
        result = engine.rpc("check_voicemail")
        listed = len(engine.rpc("list_voicemails", include_deleted=True)["voicemails"])
        assert result["lists"] == {"voicemail": listed, "spam": 0, "deleted": 0}, result
        assert result["no_recording"] == {"voicemail": 0, "spam": 0, "deleted": 0}, result
        assert result["recordings"] == listed and result["stores"] >= 1 and result["unlisted_stores"] == 0, result
        assert isinstance(result["deleted_table"], int) and isinstance(result["other_files"], dict), result
        assert "error" not in result and "empty_reason" not in result


@contract("check_missing")
def case_check_missing(ctx):
    # Maren's backup has every recording, photo and file it knows of.
    for engine in (ctx.maren, ctx.maren_enc):
        result = engine.rpc("check_missing")
        assert result["voicemail"] == {"no_recording": 0, "calls": []}, result
        assert result["messages"]["missing"] == 0 and result["messages"]["total"] > 0, result
        assert result["photos"] == {"missing": engine.rpc("list_photos", limit=1)["not_in_backup"]}, result
    # Riley's chat: a photo, a document, a voice message, and a photo the backup hasn't got.
    for engine in (ctx.whatsapp, ctx.whatsapp_enc):
        assert engine.rpc("check_missing")["whatsapp"] == {"missing": 1, "total": 4}
        # A save says the same number after it as the app does before
        saved = engine.rpc("export_whatsapp_chats", chat_ids=[c["chat_id"] for c in engine.rpc("list_whatsapp_chats")["conversations"]],
                           conversation_names={}, format="html", mode="separate", output_dir=str(ctx.folder(f"missing-{engine is ctx.whatsapp}")))
        assert saved["missing_files"] == 1, saved


@contract("get_voicemail_audio")
def case_get_voicemail_audio(ctx):
    for engine in (ctx.maren, ctx.maren_enc):
        for v in engine.voicemails:
            result = engine.rpc("get_voicemail_audio", voicemail_id=v["id"])
            assert decoded(result, f"voicemail {v['id']}").startswith(AMR_MAGIC)
            assert result["mime_type"] == "audio/amr" and result["voicemail_id"] == v["id"]
    assert_error_dict(ctx.maren.rpc("get_voicemail_audio", voicemail_id=10 ** 6), "isn't in the backup")
    assert_error_dict(ctx.maren.rpc("get_voicemail_audio", voicemail_id="../../Manifest"), "isn't in the backup")


@contract("list_calls")
def case_list_calls(ctx):
    enc = ctx.maren_enc  # iOS backs call history up only when the backup is encrypted
    expected = len(enc.expected["calls"])
    page = enc.rpc("list_calls", offset=0, limit=100)
    assert page["total"] == expected and len(page["calls"]) == min(100, expected)
    rest = enc.rpc("list_calls", offset=100, limit=100)["calls"]
    ids = [c["call_id"] for c in page["calls"] + rest]
    assert len(ids) == len(set(ids)) == expected
    for call in page["calls"]:
        assert {"address", "contact_name", "date", "duration", "direction", "status", "app"} <= set(call)
        assert call["direction"] in ("incoming", "outgoing")
        local_day(call["date"])
    # Unencrypted: no call history, but each voicemail shows as a missed call
    plain = ctx.maren.rpc("list_calls", offset=0, limit=100)
    assert plain["total"] == len(plain["calls"]) == len(ctx.maren.expected["voicemails"])
    assert {c["status"] for c in plain["calls"]} == {"missed"}


@contract("list_contacts")
def case_list_contacts(ctx):
    m = ctx.maren
    contacts = m.rpc("list_contacts")["contacts"]
    assert len(contacts) == len(m.expected["contacts"])
    owner = next(c for c in m.expected["contacts"] if c.get("is_owner"))
    assert f"{owner['first']} {owner['last']}" in {c["display_name"] for c in contacts}
    for c in contacts:
        assert isinstance(c["phones"], list) and isinstance(c["emails"], list) and c["display_name"]
        # A Save writes them as BDAY and ADR (OE-348): "YYYY-MM-DD", "--MM-DD" or None, and a list
        assert c["birthday"] is None or re.fullmatch(r"(\d{4}|-)-\d\d-\d\d", c["birthday"])
        assert isinstance(c["addresses"], list)


@contract("list_notes")
def case_list_notes(ctx):
    m = ctx.maren
    notes = m.rpc("list_notes")["notes"]
    assert sorted(n["title"] for n in notes) == sorted(n["title"] for n in m.expected["notes"])
    assert len({n["note_id"] for n in notes}) == len(notes)
    # Notes in Recently Deleted are listed too, and say so
    deleted = sorted(n["title"] for n in m.expected["notes"] if n.get("deleted"))
    assert deleted and sorted(n["title"] for n in notes if n["is_deleted"]) == deleted
    # The iPhone's folder by name, but not the standard one's or Recently Deleted's
    folders = {n["title"]: None if n["folder"] in ("Notes", "Recently Deleted") else n["folder"] for n in m.expected["notes"]}
    assert any(folders.values()) and {n["title"]: n["folder"] for n in notes} == folders
    for n in notes:
        assert n["body"] and local_day(n["created"]) and local_day(n["modified"])


@contract("export_conversation")
def case_export_conversation(ctx):
    m = ctx.maren
    conv = m.biggest_conversation
    messages = m.messages_of(conv["chat_id"])
    sample = next(msg for msg in messages if msg["text"] and "\n" not in msg["text"] and not msg["attachments"])
    first_word = re.match(r"\w+", conv["display_name"]).group(0)
    for fmt, suffix in (("txt", ".txt"), ("csv", ".csv"), ("html", ".html"), ("pdf_source", ".html")):
        out = ctx.folder(f"conversation-{fmt}")
        result = m.rpc("export_conversation", chat_id=conv["chat_id"], format=fmt, output_dir=str(out),
                       display_name=conv["display_name"])
        path = Path(result["file"])
        assert same_path(path.parent, out) and path.suffix == suffix and first_word in path.name
        # Everything is written, reactions too, and the result tells them apart
        reactions = conv["row_count"] - conv["message_count"]
        assert (result["message_count"], result["reaction_count"]) == (conv["message_count"], reactions) and reactions
        if fmt == "html":
            assert result["failed_files"] == 0
        assert path.stat().st_size > 0
        if fmt == "txt":
            assert sample["text"] in path.read_text(encoding="utf-8-sig")
        elif fmt == "csv":
            rows = read_csv(path)
            assert rows[0] == ["Date", "Sender", "Sender Phone/Email", "Text", "Is From Me", "Has Attachments"]
            assert len(rows) - 1 == conv["row_count"]
            assert sample["text"] in {row[3] for row in rows[1:]}
            # Each message's number or email beside its sender (OE-305); a ' keeps a +number text
            assert any(msg["sender_handle"] for msg in messages if not msg["is_from_me"])
            assert Counter(row[2].removeprefix("'") for row in rows[1:]) == \
                Counter(msg["sender_handle"] for msg in messages)
        else:
            page = path.read_text(encoding="utf-8")
            assert page.startswith("<!DOCTYPE html>") and html.escape(sample["text"]) in page
        if fmt == "pdf_source":  # images drawn inline, from an attachments/ folder beside the page
            images = set(re.findall(r'<img src="(attachments/[^"]+)"', page))
            expected = {a["attachment_id"] for msg in messages for a in msg["attachments"]
                        if (a["mime_type"] or "").startswith("image/")}
            assert len(images) == len(expected) > 0
            for rel in images:
                assert (out / rel).read_bytes()[:3] == JPEG_MAGIC
    # Only the messages a search matches (CSV: see test_search_results_export_as_csv)
    matches = m.rpc("search_messages", query=SEARCH_WORD, chat_id=conv["chat_id"])["results"]
    for fmt in ("txt", "html"):
        result = m.rpc("export_conversation", chat_id=conv["chat_id"], format=fmt,
                       output_dir=str(ctx.folder(f"conversation-query-{fmt}")), query=SEARCH_WORD)
        assert result["message_count"] + result["reaction_count"] == len(matches) > 0
    # Only the messages the app's own search found, which are asked for by their ids
    for fmt in ("txt", "csv", "html", "pdf_source"):
        found = [msg["message_id"] for msg in messages if "the" in (msg["text"] or "").split() and not msg["is_reaction"]]
        result = m.rpc("export_conversation", chat_id=conv["chat_id"], format=fmt, query="the", message_ids=found,
                       output_dir=str(ctx.folder(f"conversation-found-{fmt}")), display_name=conv["display_name"])
        assert (result["message_count"], result["reaction_count"]) == (len(found), 0) and found
        assert f"{conv['display_name']}, messages matching the, " in Path(result["file"]).name
    assert_error_dict(m.rpc("export_conversation", chat_id=conv["chat_id"], format="docx",
                            output_dir=str(ctx.folder("conversation-docx"))), "Unsupported format")


# search_messages results have no has_attachments; the CSV export reads it.
# The app finds the matches itself and passes message_ids too, but the RPC takes a query alone.
@pytest.mark.parametrize("method", ["export_conversation", "export_conversations"])
def test_search_results_export_as_csv(ctx, method):
    m = ctx.maren
    conv = m.biggest_conversation
    matches = m.rpc("search_messages", query=SEARCH_WORD, chat_id=conv["chat_id"])["results"]
    out = ctx.folder("query-csv")
    if method == "export_conversation":
        params = {"chat_id": conv["chat_id"]}
    else:
        params = {"chat_ids": [conv["chat_id"]], "mode": "merged",
                  "conversation_names": {str(conv["chat_id"]): conv["display_name"]}}
    try:
        result = m.rpc(method, format="csv", output_dir=str(out), query=SEARCH_WORD, **params)
    except SidecarError as e:
        pytest.fail(f"{method} (csv, with a query) failed: {e.message}")
    assert result["message_count"] + result["reaction_count"] == len(matches) > 0
    path = Path(result.get("file") or result["files"][0])
    assert len(read_csv(path)) - 1 == len(matches)


@contract("export_conversations")
def case_export_conversations(ctx):
    m = ctx.maren
    two = sorted(m.conversations, key=lambda c: c["message_count"])[:2]
    names = {str(c["chat_id"]): c["display_name"] for c in two}
    total = sum(c["message_count"] for c in two)
    out = ctx.folder("separate")
    result = m.rpc("export_conversations", chat_ids=[c["chat_id"] for c in two], conversation_names=names,
                   format="csv", output_dir=str(out), mode="separate")
    reactions = sum(c["row_count"] for c in two) - total
    assert (result["message_count"], result["reaction_count"]) == (total, reactions) and len(result["files"]) == 2
    assert sorted(len(read_csv(Path(f))) - 1 for f in result["files"]) == sorted(c["row_count"] for c in two)
    assert len(files_under(out)) == 2
    out = ctx.folder("merged")
    result = m.rpc("export_conversations", chat_ids=[c["chat_id"] for c in two], conversation_names=names,
                   format="txt", output_dir=str(out), mode="merged")
    assert (result["message_count"], result["reaction_count"]) == (total, reactions) and len(result["files"]) == 1
    text = Path(result["files"][0]).read_text(encoding="utf-8-sig")
    assert all(name in text for name in names.values())
    # Only the messages a search found, over all of them
    found = [msg["message_id"] for c in two for msg in m.messages_of(c["chat_id"]) if not msg["is_reaction"]][::3]
    result = m.rpc("export_conversations", chat_ids=[c["chat_id"] for c in two], conversation_names=names,
                   format="csv", output_dir=str(ctx.folder("merged-found")), mode="merged", query="a b", message_ids=found)
    assert result["message_count"] == len(read_csv(Path(result["files"][0]))) - 1 == len(found)
    assert Path(result["files"][0]).name == "all_conversations, messages matching a b.csv"
    # One selection, then another, as one file into the same folder: both saves are kept
    for fmt in ("txt", "csv", "html"):
        out = ctx.folder(f"merged-twice-{fmt}")
        first, second = [m.rpc("export_conversations", chat_ids=[c["chat_id"]],
                               conversation_names={str(c["chat_id"]): c["display_name"]},
                               format=fmt, output_dir=str(out), mode="merged")["files"][0] for c in two]
        assert Path(first).name == f"all_conversations.{fmt}" and Path(second).name == f"all_conversations (2).{fmt}"
        assert two[0]["display_name"] in Path(first).read_text(encoding="utf-8-sig")


@contract("export_photos")
def case_export_photos(ctx):
    m = ctx.maren
    filenames = sorted(p["filename"] for p in m.expected["photos"])
    out = ctx.out("photos")  # missing: the engine makes it
    seen = len(m.notifications)
    result = m.rpc("export_photos", output_dir=str(out))
    assert (result["exported"], result["errors"], result["not_in_backup"]) == (len(filenames), 0, 0)
    # How far along it is, for "Saving 12 of 40 photos and videos…": ends at the total, never goes back.
    progress = [n["params"] for n in m.notifications[seen:]]
    assert progress and all(n["method"] == "export.progress" for n in m.notifications[seen:])
    assert {p["kind"] for p in progress} == {"photos"} and {p["total"] for p in progress} == {len(filenames)}
    assert [p["done"] for p in progress] == sorted(p["done"] for p in progress)
    assert (progress[0]["done"], progress[-1]["done"], progress[-1]["failed"]) == (0, len(filenames), 0)
    assert same_path(result["output_dir"], out)
    written = files_under(out)
    assert sorted(p.name for p in written) == filenames and all(p.parent == out for p in written)
    assert all(p.stat().st_size > 0 for p in written)
    assert all(p.read_bytes()[:3] == JPEG_MAGIC for p in written[::17])
    shutil.rmtree(out)  # 100 MB; don't leave it in pytest's temp folders

    out = ctx.out("photos-by-date")
    result = m.rpc("export_photos", output_dir=str(out),
                   options={"folder_structure": "by_date", "include_metadata_sidecar": True})
    assert result["exported"] == len(filenames) and result["errors"] == 0
    by_name = {p["filename"]: p for p in m.photos}
    images = [p for p in files_under(out) if p.suffix != ".json"]
    assert sorted(p.name for p in images) == filenames
    assert len([p for p in files_under(out) if p.suffix == ".json"]) == len(filenames)
    for image in images:
        photo = by_name[image.name]
        taken = datetime.fromisoformat(photo["date_created"])
        assert image.parent.relative_to(out).parts == (str(taken.year), f"{taken.month:02d}")
        meta = json.loads(Path(f"{image}.json").read_text(encoding="utf-8"))
        assert meta["uuid"] == photo["uuid"] and "file_hash" not in meta
    shutil.rmtree(out)

    # Only the photos picked on the Photos screen (OE-193, OE-195), from either kind of backup, in
    # one folder named for them; saving them again there finds that folder and copies nothing.
    for engine, name in ((m, "photos-picked"), (ctx.maren_enc, "photos-picked-encrypted")):
        picked = engine.photos[::25][:4]
        out = ctx.out(name)
        options = {"uuids": [p["uuid"] for p in picked], "folder_structure": "flat", "folder": "Selected photos, 2025"}
        result = engine.rpc("export_photos", output_dir=str(out), options=options)
        assert (result["exported"], result["errors"], result["already_there"]) == (len(picked), 0, 0)
        assert same_path(result["folder"], out / "Selected photos, 2025") and result["folder_is_new"] is True
        assert sorted(p.name for p in files_under(out)) == sorted(p["filename"] for p in picked)
        assert {p.parent for p in files_under(out)} == {out / "Selected photos, 2025"}
        again = engine.rpc("export_photos", output_dir=str(out), options=options)
        assert (again["exported"], again["errors"], again["already_there"]) == (len(picked), 0, len(picked))
        assert same_path(again["folder"], result["folder"]) and again["folder_is_new"] is False
        assert len(files_under(out)) == len(picked)
        shutil.rmtree(out)


@contract("export_voicemails")
def case_export_voicemails(ctx):
    m = ctx.maren
    out = ctx.out("voicemail")
    result = m.rpc("export_voicemails", output_dir=str(out))
    assert result["status"] == "success" and result["exported"] == len(m.voicemails) > 0
    out = out / "Voicemails"
    assert same_path(result["path"], out) and same_path(result["file"], out / "Voicemails.html")
    rows = read_csv(out / "Voicemails.csv")
    assert rows[0] == ["ID", "List", "Date", "Contact", "Phone Number", "Spam", "Duration", "Is Read", "Transcript",
                       "Audio File"]
    assert sorted(int(row[0]) for row in rows[1:]) == sorted(v["id"] for v in m.voicemails)
    assert {row[1] for row in rows[1:]} == {"Voicemail"}
    mp3s, originals = files_under(out / "MP3"), files_under(out / "Original AMR")
    assert len(mp3s) == len(originals) == len(m.voicemails) and len(files_under(out)) == 2 * len(mp3s) + 2
    assert (out / "Voicemails.html").read_text(encoding="utf-8").count("<audio ") == len(mp3s)
    assert result["not_converted"] == 0
    assert all(p.parent.name == "Original AMR" and p.read_bytes().startswith(AMR_MAGIC) for p in originals)
    assert {row[-1] for row in rows[1:]} == {p.relative_to(out).as_posix() for p in mp3s}
    # Save everything calls the folder something else; a name is never a path
    named = m.rpc("export_voicemails", output_dir=str(ctx.out("voicemail-named")), folder_name="../Voicemail")
    assert same_path(Path(named["path"]).parent, ctx.out("voicemail-named")) and Path(named["path"]).name == "Voicemail"


@contract("export_bundle")
def case_export_bundle(ctx):
    m = ctx.maren
    out = ctx.folder("bundle")
    result = m.rpc("export_bundle", output_dir=str(out), time_zone="America/Los_Angeles")
    path = Path(result["path"])
    assert same_path(path.parent, out) and path.name.startswith("OpenExtract Bundle - ")
    assert check_bundle(path) == []
    assert result["errors"] == {} and result["failed_files"] == 0 and result["schema_version"] == "0.1"
    assert {"manifest.json", "SHA256SUMS", "conversations.json", "messages.jsonl", "calls.jsonl", "voicemail.jsonl",
            "contacts.json", "photos.jsonl", "albums.json", "people.json"} <= set(result["files"])
    assert sorted(result["files"]) == sorted(p.relative_to(path).as_posix() for p in files_under(path))
    expected = m.expected
    assert result["counts"]["messages"] == len(expected["messages"])
    assert result["reactions"] == len(expected["messages"]) - messages_and_rows(expected)[0] > 0
    assert result["counts"]["voicemail"] == len(expected["voicemails"])
    assert result["counts"]["contacts"] == len(expected["contacts"])
    assert result["counts"]["photos"] == len(m.photos)
    manifest = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["backup"]["ios_version"] == expected["ios"]
    assert manifest["backup"]["product_type"] == expected["product_type"]
    assert manifest["backup"]["encrypted"] is False and manifest["computer_time_zone"] == "America/Los_Angeles"
    # Every message, each with the conversation it's in; attachments copied in and hashed
    messages = read_lines(path / "messages.jsonl")
    assert sorted(msg["id"] for msg in messages) == sorted(
        msg["message_id"] for c in m.conversations for msg in m.messages_of(c["chat_id"]))
    copied = [a for msg in messages for a in msg["attachments"] if a["path"]]
    assert len(copied) == len(m.attachments) > 0
    # Voicemail keeps every number, even a saved contact's
    voicemails = read_lines(path / "voicemail.jsonl")
    assert sorted(v["phone_number"] for v in voicemails) == sorted(v["sender"] for v in expected["voicemails"])
    assert all(v["audio_path"] and v["audio_sha256"] for v in voicemails)
    # Photo files only when asked for
    assert not (path / "photos").exists()


def _record_page(path: Path) -> str:
    """A saved record document (record_document.py): a whole page, nothing that
    runs or loads from elsewhere, the app's footer."""
    page = path.read_text(encoding="utf-8")
    assert page.startswith("<!DOCTYPE html>") and page.rstrip().endswith("</html>")
    assert not any(tag in page.lower() for tag in ("<script", "<img", "<link", " src="))
    assert "@media print" in page and "Made with OpenExtract" in page
    return page


@contract("export_calls")
def case_export_calls(ctx):
    enc = ctx.maren_enc
    calls = enc.expected["calls"]
    out = ctx.out("calls")
    result = enc.rpc("export_calls", output_dir=str(out))
    assert result["success"] is True and result["count"] == len(calls)
    path = Path(result["path"])
    assert same_path(path.parent, out) and path.name == "call_history.csv" and same_path(result["file"], path)
    assert path.read_bytes().startswith(b"\xef\xbb\xbf")  # Excel reads it as UTF-8
    rows = read_csv(path)
    assert rows[0] == ["Date", "Contact Name", "Phone/Email", "Direction", "Status", "Duration (s)", "App/Service"]
    assert len(rows) - 1 == result["count"]
    assert {row[3] for row in rows[1:]} <= {"Incoming", "Outgoing"}
    # Saving again keeps the first file
    again = enc.rpc("export_calls", output_dir=str(out), format="csv")
    assert Path(again["file"]).name == "call_history (2).csv" and path.exists()

    # A web page, the page Electron prints to a PDF, and plain text: a row or line per call
    for fmt, ext in (("html", ".html"), ("pdf_source", ".html"), ("txt", ".txt")):
        folder = ctx.folder(f"calls-{fmt}")
        result = enc.rpc("export_calls", output_dir=str(folder), format=fmt)
        path = Path(result["file"])
        assert result["success"] is True and result["count"] == len(calls), result
        assert same_path(path.parent, folder) and path.name == f"call_history{ext}" and files_under(folder) == [path]
        if ext == ".html":
            page = _record_page(path)
            assert page.count("<tr>") == len(calls) + 1  # the heading row, then one per call
            assert f"{len(calls):,} calls" in page and "<h1>Call history</h1>" in page
        else:
            lines = path.read_text(encoding="utf-8-sig").splitlines()
            assert lines[0] == "Call history" and sum(line.startswith("[") for line in lines) == len(calls)
    assert_error_dict(enc.rpc("export_calls", output_dir=str(ctx.folder("calls-docx")), format="docx"), "Unsupported format")


@contract("export_notes")
def case_export_notes(ctx):
    m = ctx.maren
    notes = m.notes
    out = ctx.out("notes-txt")
    result = m.rpc("export_notes", note_ids=[n["note_id"] for n in notes], format="txt", output_dir=str(out))
    assert result["status"] == "ok" and result["count"] == len(notes) and result["files"] == result["exported"]
    paths = [Path(p) for p in result["exported"]]
    assert len(paths) == len(notes) == len(set(paths)) == len(files_under(out))  # no two notes in one file
    titles = {n["title"] for n in notes}
    for path in paths:
        assert path.suffix == ".txt"
        assert path.read_text(encoding="utf-8").split("\n", 1)[0].removeprefix("Title: ") in titles
    out = ctx.out("notes-pdf")
    result = m.rpc("export_notes", note_ids=[n["note_id"] for n in notes[:3]], format="pdf", output_dir=str(out))
    assert result["status"] == "ok" and len(result["exported"]) == 3
    assert all(Path(p).suffix == ".pdf" and Path(p).read_bytes().startswith(PDF_MAGIC) for p in result["exported"])
    result = m.rpc("export_notes", note_ids=[10 ** 6], format="txt", output_dir=str(ctx.out("notes-none")))
    assert result["status"] == "error" and result["message"]

    # One note as a web page, or as the page Electron prints: named after it, its text in it
    first = notes[0]
    for fmt in ("html", "pdf_source"):
        folder = ctx.folder(f"notes-one-{fmt}")
        result = m.rpc("export_notes", note_ids=[first["note_id"]], format=fmt, output_dir=str(folder))
        [path] = [Path(p) for p in result["files"]]
        assert result["status"] == "ok" and path.suffix == ".html" and files_under(folder) == [path]
        page = _record_page(path)
        assert f"<h1>{html.escape(first['title'])}</h1>" in page
        last_line = first["body"].strip().splitlines()[-1]
        assert html.escape(last_line) in page

    # Every note in one file (no note_ids: all of them), in each format
    for fmt, ext in (("txt", ".txt"), ("html", ".html"), ("pdf_source", ".html")):
        folder = ctx.folder(f"notes-merged-{fmt}")
        result = m.rpc("export_notes", format=fmt, mode="merged", output_dir=str(folder))
        path = Path(result["file"])
        assert result["status"] == "ok" and result["count"] == len(notes) and result["exported"] == [result["file"]]
        assert result["recently_deleted"] == sum(1 for n in notes if n["is_deleted"]) > 0
        assert same_path(path.parent, folder) and path.name == f"Notes{ext}" and files_under(folder) == [path]
        text = path.read_text(encoding="utf-8")
        assert all((html.escape(n["title"]) if ext == ".html" else n["title"]) in text for n in notes)
    # Saving them again keeps the first file
    again = m.rpc("export_notes", format="txt", mode="merged", output_dir=str(folder.parent / "notes-merged-txt"))
    assert Path(again["file"]).name == "Notes (2).txt"

    # A format or mode it doesn't know is an error, never an empty success
    assert_error_dict(m.rpc("export_notes", note_ids=[first["note_id"]], format="docx", output_dir=str(ctx.out("n-docx"))),
                      "Unsupported format")
    assert_error_dict(m.rpc("export_notes", format="txt", mode="zip", output_dir=str(ctx.out("n-zip"))), "Unsupported mode")
    assert not ctx.out("n-docx").exists() and not ctx.out("n-zip").exists()


@contract("list_browser_history")
def case_list_browser_history(ctx):
    enc = ctx.maren_enc
    expected = len(enc.expected["browser_history"])
    everything = enc.rpc("list_browser_history", browser="all", offset=0, limit=0)
    assert everything["total"] == len(everything["visits"]) == expected
    assert everything["browsers_found"] == ["safari"]
    for visit in everything["visits"][:20]:
        assert {"url", "title", "domain", "visit_date", "browser", "visit_count"} <= set(visit)
        assert visit["url"].startswith("http") and visit["browser"] == "safari"
    page = enc.rpc("list_browser_history", browser="all", offset=10, limit=10)
    assert page["visits"] == everything["visits"][10:20] and page["total"] == expected
    assert enc.rpc("list_browser_history", browser="safari", offset=0, limit=0)["total"] == expected
    assert enc.rpc("list_browser_history", browser="firefox", offset=0, limit=0)["total"] == 0


@contract("export_browser_history")
def case_export_browser_history(ctx):
    enc = ctx.maren_enc
    out = ctx.out("browser")
    result = enc.rpc("export_browser_history", output_dir=str(out))
    assert result["success"] is True and result["count"] == len(enc.expected["browser_history"])
    path = Path(result["path"])
    assert same_path(path.parent, out) and path.suffix == ".csv"
    assert path.read_bytes().startswith(b"\xef\xbb\xbf") and same_path(result["file"], path)
    rows = read_csv(path)
    assert rows[0] == ["Date", "Browser", "URL", "Title", "Domain", "Visit Count"]
    assert len(rows) - 1 == result["count"] and {row[1] for row in rows[1:]} == {"Safari"}
    result = ctx.maren.rpc("export_browser_history", output_dir=str(ctx.out("browser-plain")))
    assert result["success"] is False and result["error"]

    visits = enc.expected["browser_history"]
    for fmt, ext in (("html", ".html"), ("pdf_source", ".html"), ("txt", ".txt")):
        folder = ctx.folder(f"browser-{fmt}")
        result = enc.rpc("export_browser_history", output_dir=str(folder), format=fmt)
        path = Path(result["file"])
        assert result["success"] is True and result["count"] == len(visits), result
        assert same_path(path.parent, folder) and path.suffix == ext and files_under(folder) == [path]
        if ext == ".html":
            page = _record_page(path)
            assert page.count("<tr>") == len(visits) + 1 and "<h1>Web history</h1>" in page
            assert f"{len(visits):,} page visits" in page
        else:
            lines = path.read_text(encoding="utf-8-sig").splitlines()
            assert lines[0] == "Web history" and sum(line.startswith("[") for line in lines) == len(visits)
    assert_error_dict(enc.rpc("export_browser_history", output_dir=str(ctx.folder("browser-x")), format="xlsx"),
                      "Unsupported format")


# ── WhatsApp ─────────────────────────────────────────────────────────────────
# Its ids are ChatStorage's and overlap with sms.db's in the copy of Einstein's
# backup, so each case also checks that the same number reads different rows
# through Messages' method and WhatsApp's. Pages are in arrival order (sort),
# never message_id order.

def _looks_like_base64_protobuf(text: str) -> bool:
    """WhatsApp 2.23+ stores push names and last-message text as base64 protobuf; never shown."""
    return bool(re.fullmatch(r"[A-Za-z0-9+/]{8,}={0,2}", text or "")) and (text or "").startswith("C")


@contract("list_whatsapp_chats")
def case_list_whatsapp_chats(ctx):
    wa = ctx.whatsapp
    s = wa.plan.scenario
    result = wa.rpc("list_whatsapp_chats")
    assert "error" not in result and "empty_reason" not in result, result
    chats = result["conversations"]
    assert {c["chat_id"]: (c["display_name"], c["chat_type"], c["handle"], c["archived"]) for c in chats} == s.chats
    assert {c["chat_id"]: c["message_count"] for c in chats} == s.counts  # status updates aren't chats
    dates = [c["last_message_date"] for c in chats]
    assert dates == sorted(dates, reverse=True)  # newest first
    for c in chats:
        assert c["service"] == "WhatsApp" and c["chat_identifier"] == c["chat_jid"] and c["chat_jid"]
        assert c["is_group"] is (c["chat_type"] == "group")
        local_day(c["last_message_date"])
        assert c["last_message_preview"] and not _looks_like_base64_protobuf(c["last_message_preview"])
    by_id = {c["chat_id"]: c for c in chats}
    assert by_id[wb.CHAT_RILEY]["last_message_preview"] == "A message type from the future"  # last by arrival
    # The same chat ids as Messages' conversations, but other chats
    sms = {c["chat_id"]: c for c in wa.rpc("list_conversations")["conversations"]}
    shared = set(sms) & set(by_id)
    assert shared, "the test copy should have chat ids in both sms.db and ChatStorage"
    assert all(sms[i]["chat_identifier"] != by_id[i]["chat_identifier"] for i in shared)
    # The encrypted backup reads the same
    enc = ctx.whatsapp_enc
    assert [(c["chat_id"], c["display_name"], c["message_count"], c["last_message_date"]) for c in enc.whatsapp_chats] == \
        [(c["chat_id"], c["display_name"], c["message_count"], c["last_message_date"]) for c in chats]


@contract("get_whatsapp_messages")
def case_get_whatsapp_messages(ctx):
    wa = ctx.whatsapp
    s = wa.plan.scenario
    total = s.counts[wb.CHAT_RILEY]
    page = wa.rpc("get_whatsapp_messages", chat_id=wb.CHAT_RILEY, offset=0, limit=5)
    assert (page["total"], page["offset"], page["limit"], page["next_offset"]) == (total, 0, 5, 5)
    sorts = [m["sort"] for m in page["messages"]]
    ids = [m["message_id"] for m in page["messages"]]
    assert sorts == sorted(sorts) and len(set(sorts)) == 5  # arrival order within the page...
    assert ids != sorted(ids)                               # ...which isn't row-id order
    keys = {"message_id", "text", "message_type", "event_text", "date", "is_from_me", "sender", "sender_handle",
            "has_attachments", "attachments", "is_reaction", "sort", "sender_jid", "quoted", "reactions", "call",
            "location", "received_date", "event_code", "starred", "vcard", "link_preview"}
    for m in page["messages"]:
        assert keys <= set(m), sorted(keys - set(m))
    older = wa.rpc("get_whatsapp_messages", chat_id=wb.CHAT_RILEY, offset=5, limit=5)["messages"]
    assert len(older) == 5 and max(m["sort"] for m in older) < min(sorts)
    last = wa.rpc("get_whatsapp_messages", chat_id=wb.CHAT_RILEY, offset=total - 2, limit=5)
    assert len(last["messages"]) == 2 and last["next_offset"] == total

    messages = {m["message_id"]: m for m in wa.whatsapp_messages_of(wb.CHAT_RILEY)}
    assert len(messages) == total
    assert [m["sort"] for m in wa.whatsapp_messages_of(wb.CHAT_RILEY)] == \
        sorted(m["sort"] for m in messages.values())
    assert all(m["is_reaction"] is False for m in messages.values())  # reactions sit on their message
    notice = messages[wb.MSG_NOTICE]
    assert (notice["message_type"], notice["sender"], notice["is_from_me"]) == ("system", "", False)
    assert notice["event_text"]
    assert messages[wb.MSG_HELLO]["reactions"][0]["emoji"] == "❤️" and messages[wb.MSG_HELLO]["reactions"][0]["is_from_me"]
    reply = messages[wb.MSG_REPLY]
    assert reply["quoted"]["message_id"] == wb.MSG_HELLO and reply["quoted"]["text"] == wb.HELLO_TEXT
    assert [r["sender"] for r in reply["reactions"]] == [wb.RILEY_NAME]
    assert messages[wb.MSG_MISSED_CALL]["call"]["outcome"] == "missed"
    assert messages[wb.MSG_MISSED_CALL]["event_text"] == "Missed voice call"
    # One of the owner's that nobody answered is called what the call history's are
    assert messages[wb.MSG_VOICE_CALL]["call"]["outcome"] == "no_answer"
    assert messages[wb.MSG_VOICE_CALL]["event_text"] == "Outgoing voice call, not answered"
    location = messages[wb.MSG_LOCATION]["location"]
    assert (location["latitude"], location["longitude"], location["place_name"]) == (45.52, -122.68, wb.PLACE_NAME)
    assert location["attachment_id"] == wb.ATT_LOCATION and location["thumbnail_path"]
    image = messages[wb.MSG_IMAGE]["attachments"][0]
    assert (image["attachment_id"], image["available"], image["filename"]) == (wb.ATT_IMAGE, True, "Message/" + wb.IMAGE_PATH)
    missing = messages[wb.MSG_MISSING_IMAGE]["attachments"][0]
    assert (missing["attachment_id"], missing["available"]) == (wb.ATT_MISSING_IMAGE, False)
    assert messages[wb.MSG_LAST]["starred"] is True
    # Arrived last though the sender's clock put it earlier
    assert messages[wb.MSG_LAST]["sort"] > messages[wb.MSG_DOCUMENT]["sort"]
    assert messages[wb.MSG_LAST]["date"] < messages[wb.MSG_DOCUMENT]["date"]

    group = wa.whatsapp_messages_of(wb.CHAT_GROUP)
    assert [m["sender"] for m in group if m["message_type"] == "text" and not m["is_from_me"]] == ["Casey", "Drew"]
    # A date range with nothing in it, a chat that isn't there, status updates
    empty = wa.rpc("get_whatsapp_messages", chat_id=wb.CHAT_RILEY, offset=0, limit=50,
                   date_from="1990-01-01T00:00:00Z", date_to="1990-12-31T23:59:59Z")
    assert empty["messages"] == [] and empty["total"] == 0
    for chat_id in (10 ** 6, wb.CHAT_STATUS):
        nothing = wa.rpc("get_whatsapp_messages", chat_id=chat_id, offset=0, limit=50)
        assert (nothing["messages"], nothing["total"]) == ([], 0) and "error" not in nothing
    # The same chat id through Messages: a different conversation
    sms_texts = {m["text"] for m in wa.messages_of(wb.CHAT_RILEY)}
    assert wb.HELLO_TEXT not in sms_texts and not sms_texts & {m["text"] for m in messages.values() if m["text"]}
    # Encrypted: the same messages
    enc = ctx.whatsapp_enc
    assert [(m["message_id"], m["sort"], m["text"]) for m in enc.whatsapp_messages_of(wb.CHAT_RILEY)] == \
        [(m["message_id"], m["sort"], m["text"]) for m in wa.whatsapp_messages_of(wb.CHAT_RILEY)]


@contract("get_whatsapp_message_offset")
def case_get_whatsapp_message_offset(ctx):
    wa = ctx.whatsapp
    messages = wa.whatsapp_messages_of(wb.CHAT_RILEY)
    for i in (len(messages) - 1, len(messages) // 2, 3, 0):
        target = messages[i]
        result = wa.rpc("get_whatsapp_message_offset", chat_id=wb.CHAT_RILEY, message_id=target["message_id"])
        assert result == {"offset": len(messages) - 1 - i, "found": True}  # newer by arrival, not by id
        page = wa.rpc("get_whatsapp_messages", chat_id=wb.CHAT_RILEY, offset=result["offset"], limit=1)
        assert page["messages"][0]["message_id"] == target["message_id"]
    assert wa.rpc("get_whatsapp_message_offset", chat_id=wb.CHAT_GROUP,
                  message_id=messages[0]["message_id"]) == {"offset": 0, "found": False}


@contract("count_whatsapp_messages")
def case_count_whatsapp_messages(ctx):
    wa = ctx.whatsapp
    ids = [c["chat_id"] for c in wa.whatsapp_chats]
    assert wa.rpc("count_whatsapp_messages", chat_ids=ids)["counts"] == {
        str(i): len(wa.whatsapp_messages_of(i)) for i in ids}
    # By their dates, though the chat reads in the order they arrived
    dates = sorted(msg["date"] for msg in wa.whatsapp_messages_of(wb.CHAT_RILEY) if msg["date"])
    first, last = dates[1], dates[-2]
    counts = wa.rpc("count_whatsapp_messages", chat_ids=ids, date_from=first, date_to=last)["counts"]
    for chat_id in ids:
        within = [msg for msg in wa.whatsapp_messages_of(chat_id) if msg["date"] and first <= msg["date"] <= last]
        assert counts[str(chat_id)] == len(within)
    assert 0 < counts[str(wb.CHAT_RILEY)] < len(dates)
    # And a save of those dates writes that many, in every format
    for fmt in ("txt", "csv", "html", "pdf_source"):
        out = ctx.tmp / f"whatsapp-dates-{fmt}"
        out.mkdir()
        saved = wa.rpc("export_whatsapp_chat", chat_id=wb.CHAT_RILEY, format=fmt, output_dir=str(out),
                       display_name="Riley", date_from=first, date_to=last)
        assert saved["message_count"] == counts[str(wb.CHAT_RILEY)], fmt


@contract("search_whatsapp_messages")
def case_search_whatsapp_messages(ctx):
    wa = ctx.whatsapp

    def ids(**params):
        result = wa.rpc("search_whatsapp_messages", **params)
        assert "error" not in result and result["query"] == params["query"], result
        for r in result["results"]:
            assert {"message_id", "text", "date", "is_from_me", "sender", "chat_id", "chat_name"} <= set(r)
        return [r["message_id"] for r in result["results"]]

    assert ids(query="100%") == [wb.MSG_LAST]           # % and _ are literal
    assert ids(query=wb.HELLO_TEXT[6:]) == [wb.MSG_HELLO]
    assert ids(query="caption") == [wb.MSG_IMAGE]       # captions, any case
    assert ids(query="Quarterly") == [wb.MSG_DOCUMENT]  # document names
    in_group = wa.rpc("search_whatsapp_messages", query="o", chat_id=wb.CHAT_GROUP)["results"]
    assert in_group and {r["chat_id"] for r in in_group} == {wb.CHAT_GROUP}
    assert ids(query=wb.STATUS_TEXT) == []              # status updates are never searched
    assert ids(query=wb.LAST_TEXT, date_to="2000-01-01T00:00:00Z") == []
    assert len(ids(query="o", limit=2)) == 2
    assert ids(query="zq-no-message-says-this-7f3a") == []
    # By the app's rules (search_text.py): words in any order, without their accents or hyphens
    assert ids(query="riley hello") == [wb.MSG_HELLO]
    assert ids(query="cáption hé-re") == [wb.MSG_IMAGE]
    assert ids(query='"riley hello"') == ids(query="ep-ly") == []  # not from the middle of "Reply"
    # Messages' search doesn't see WhatsApp, nor WhatsApp's Messages
    assert wa.rpc("search_messages", query=wb.HELLO_TEXT)["results"] == []
    sms_text = next(m["text"] for m in wa.messages_of(wa.biggest_conversation["chat_id"]) if len(m["text"] or "") > 20)
    assert ids(query=sms_text) == []


@contract("get_whatsapp_attachment")
def case_get_whatsapp_attachment(ctx):
    for engine in (ctx.whatsapp, ctx.whatsapp_enc):
        s = engine.plan.scenario
        image = engine.rpc("get_whatsapp_attachment", attachment_id=wb.ATT_IMAGE)
        assert decoded(image, "image") == s.image_bytes
        assert (image["mime_type"], image["filename"], image["size"]) == ("image/jpeg", "abcd-image.jpg", len(s.image_bytes))
        thumb = engine.rpc("get_whatsapp_attachment", attachment_id=wb.ATT_IMAGE, thumbnail=True)
        assert decoded(thumb, "thumbnail") == s.thumb_bytes and thumb["mime_type"] == "image/jpeg"
        # from_photo: made from the photo itself (sharp in a chat), with the photo's own size
        made = engine.rpc("get_whatsapp_attachment", attachment_id=wb.ATT_IMAGE, thumbnail=True, from_photo=True)
        assert made["mime_type"] == "image/jpeg" and (made["width"], made["height"]) == (64, 48)
        assert decoded(made, "made thumbnail") != s.thumb_bytes  # not WhatsApp's small stored one
        map_preview = engine.rpc("get_whatsapp_attachment", attachment_id=wb.ATT_LOCATION, thumbnail=True)
        assert decoded(map_preview, "map") == s.map_bytes
        # A location has no photo: from_photo still gives its map preview
        assert decoded(engine.rpc("get_whatsapp_attachment", attachment_id=wb.ATT_LOCATION, thumbnail=True,
                                  from_photo=True), "map") == s.map_bytes
        voice = engine.rpc("get_whatsapp_attachment", attachment_id=wb.ATT_VOICE_NOTE)
        assert decoded(voice, "voice note") == wb.VOICE_BYTES and voice["mime_type"] == "audio/ogg"
        doc = engine.rpc("get_whatsapp_attachment", attachment_id=wb.ATT_DOCUMENT, as_file=True)
        path = Path(doc["path"])
        assert path.name == wb.DOCUMENT_TITLE and path.read_bytes() == wb.PDF_BYTES
        assert doc["openable"] is True  # a PDF; a program would be False (test_whatsapp_adapter.py)
        assert not path.resolve().is_relative_to(engine.backup_dir.resolve())  # a copy, never the backup's file
        assert engine.rpc("get_whatsapp_attachment", attachment_id=wb.ATT_MISSING_IMAGE) == \
            {"error": "This file isn't in the backup", "empty_reason": "not_in_backup"}
        assert engine.rpc("get_whatsapp_attachment", attachment_id=10 ** 6) == {"error": "Attachment not found"}
    # The same number through Messages' method: not this photo
    wa = ctx.whatsapp
    sms = wa.rpc("get_attachment", attachment_id=wb.ATT_IMAGE)
    assert sms.get("data") != wa.rpc("get_whatsapp_attachment", attachment_id=wb.ATT_IMAGE)["data"]


def _media_chat(engine) -> int:
    """The Messages conversation with the most files in it."""
    return Counter(chat_id for chat_id, _, _ in engine.attachments).most_common(1)[0][0]


def _moment(iso: str) -> float:
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()


@contract("list_chat_media")
def case_list_chat_media(ctx):
    # Messages: every file the conversation shows, newest first, each as get_messages gives it
    for engine in (ctx.maren, ctx.maren_enc):
        chat_id = _media_chat(engine)
        result = engine.rpc("list_chat_media", source="messages", chat_id=chat_id)
        assert "error" not in result and result["total"] == len(result["items"]) > 1, result
        newest_first = [m for m in reversed(engine.messages_of(chat_id)) if not m["is_reaction"]]
        assert [(i["message_id"], i["attachment"]) for i in result["items"]] == [
            (m["message_id"], a) for m in newest_first for a in m["attachments"]]
        by_id = {m["message_id"]: m for m in newest_first}
        for item in result["items"]:
            message = by_id[item["message_id"]]
            assert {k: item[k] for k in ("date", "is_from_me", "sender", "sender_handle")} == {
                k: message[k] for k in ("date", "is_from_me", "sender", "sender_handle")}
            assert item["attachment"]["available"] is True and item["message_type"] == "attachment"
        # The date filter keeps the files sent from then on
        since = result["items"][len(result["items"]) // 2]["date"]
        later = engine.rpc("list_chat_media", source="messages", chat_id=chat_id, date_from=since)["items"]
        assert later == [i for i in result["items"] if _moment(i["date"]) >= _moment(since)] and later
        assert engine.rpc("list_chat_media", source="messages", chat_id=10 ** 6) == {"items": [], "total": 0}

    # WhatsApp: the photo with its caption, the one not in the backup, a document and a voice message
    for engine in (ctx.whatsapp, ctx.whatsapp_enc):
        items = engine.rpc("list_chat_media", source="whatsapp", chat_id=wb.CHAT_RILEY)["items"]
        assert [(i["message_id"], i["attachment"]["attachment_id"], i["attachment"]["available"]) for i in items] == [
            (wb.MSG_VOICE_NOTE, wb.ATT_VOICE_NOTE, True), (wb.MSG_DOCUMENT, wb.ATT_DOCUMENT, True),
            (wb.MSG_MISSING_IMAGE, wb.ATT_MISSING_IMAGE, False), (wb.MSG_IMAGE, wb.ATT_IMAGE, True)]
        assert [i["message_type"] for i in items] == ["audio", "document", "image", "image"]
        assert (items[-1]["text"], items[-1]["sender"]) == (wb.CAPTION, wb.RILEY_NAME)
        assert items[1]["attachment"]["transfer_name"] == wb.DOCUMENT_TITLE
        assert engine.rpc("list_chat_media", source="whatsapp", chat_id=wb.CHAT_GROUP) == {"items": [], "total": 0}

    # The same chat id through the other store: that store's chat, never this one's files
    wa = ctx.whatsapp
    sms = wa.rpc("list_chat_media", source="messages", chat_id=wb.CHAT_RILEY)
    assert "error" not in sms and all("domain" not in i["attachment"] for i in sms["items"])  # WhatsApp's say theirs
    # A source that isn't one is refused (on Maren's engine: the WhatsApp one's log must stay clean)
    err = ctx.maren.error("list_chat_media", {"udid": ctx.maren.udid, "source": "sms", "chat_id": 1})
    assert "source" in err.message


@contract("save_chat_media")
def case_save_chat_media(ctx):
    wa = ctx.whatsapp
    out = ctx.folder("chat-media")
    seen = len(wa.notifications)
    result = wa.rpc("save_chat_media", source="whatsapp", chat_id=wb.CHAT_RILEY, output_dir=str(out),
                    chat_name=wb.RILEY_NAME)
    # Everything in the chat: the photo it hasn't got is counted, not tried
    assert (result["exported"], result["already_there"], result["not_in_backup"], result["errors"]) == (3, 0, 1, 0)
    folder = out / f"{wb.RILEY_NAME} media"
    assert same_path(result["folder"], folder)
    written = files_under(out)
    assert sorted(p.name for p in written) == sorted(["abcd-image.jpg", wb.DOCUMENT_TITLE, "voice.opus"])
    assert all(p.parent == folder for p in written)
    assert (folder / wb.DOCUMENT_TITLE).read_bytes() == wb.PDF_BYTES
    assert (folder / "voice.opus").read_bytes() == wb.VOICE_BYTES
    # Each file is dated when its message was sent
    items = {i["attachment"]["transfer_name"]: i for i in
             wa.rpc("list_chat_media", source="whatsapp", chat_id=wb.CHAT_RILEY)["items"]}
    for p in written:
        assert abs(p.stat().st_mtime - _moment(items[p.name]["date"])) < 2, p.name
    progress = [n["params"] for n in wa.notifications[seen:] if n["method"] == "export.progress"]
    assert progress and {p["kind"] for p in progress} == {"chat_media"} and {p["total"] for p in progress} == {3}
    assert (progress[0]["done"], progress[-1]["done"], progress[-1]["failed"]) == (0, 3, 0)
    # Saving again into the same folder finds them there and copies nothing twice
    again = wa.rpc("save_chat_media", source="whatsapp", chat_id=wb.CHAT_RILEY, output_dir=str(out),
                   chat_name=wb.RILEY_NAME)
    assert (again["exported"], again["already_there"]) == (3, 3) and len(files_under(out)) == 3
    # Only the files the screen shows
    out = ctx.folder("chat-media-shown")
    shown = wa.rpc("save_chat_media", source="whatsapp", chat_id=wb.CHAT_RILEY, output_dir=str(out),
                   chat_name=wb.RILEY_NAME, attachment_ids=[wb.ATT_DOCUMENT])
    assert (shown["exported"], shown["not_in_backup"]) == (1, 0)
    assert [p.name for p in files_under(out)] == [wb.DOCUMENT_TITLE]
    # Nothing to save: no folder made
    out = ctx.folder("chat-media-none")
    none = wa.rpc("save_chat_media", source="whatsapp", chat_id=wb.CHAT_RILEY, output_dir=str(out),
                  chat_name=wb.RILEY_NAME, attachment_ids=[wb.ATT_MISSING_IMAGE])
    assert none == {"exported": 0, "already_there": 0, "not_in_backup": 1, "errors": 0, "folder": None}
    assert files_under(out) == [] and list(out.iterdir()) == []

    # Messages, from the plain backup and the encrypted one: the files picked, under the names they were sent
    # with, and a chat name no folder may have made safe
    for engine, name in ((ctx.maren, "chat-media-messages"), (ctx.maren_enc, "chat-media-messages-enc")):
        chat_id = _media_chat(engine)
        picked = engine.rpc("list_chat_media", source="messages", chat_id=chat_id)["items"][:3]
        out = ctx.folder(name)
        result = engine.rpc("save_chat_media", source="messages", chat_id=chat_id, output_dir=str(out),
                            chat_name="Mom/Dad: <3", attachment_ids=[i["attachment"]["attachment_id"] for i in picked])
        assert (result["exported"], result["errors"], result["not_in_backup"]) == (3, 0, 0), result
        written = files_under(out)
        assert {p.parent.name for p in written} == {"Mom_Dad_ _3 media"} and len(written) == 3
        sent = sorted(decoded(engine.rpc("get_attachment", attachment_id=i["attachment"]["attachment_id"]), "file")
                      for i in picked)
        assert sorted(p.read_bytes() for p in written) == sent


@contract("count_chat_pictures")
def case_count_chat_pictures(ctx):
    # Before a save, as many as it then saves (case_save_chat_pictures): all of them, and between dates
    m = ctx.maren_enc
    ids = [c["chat_id"] for c in m.conversations]
    sent = [(chat, item["date"]) for chat in ids for item in m.rpc("list_chat_media", source="messages", chat_id=chat)["items"]]
    assert m.rpc("count_chat_pictures", chat_ids=ids) == {
        "pictures": len(sent), "not_in_backup": 0, "videos": 0, "chats": len({chat for chat, _ in sent})}
    dates = sorted(date for _, date in sent)
    first, last = dates[len(dates) // 4], dates[len(dates) // 2]
    between = [chat for chat, date in sent if first <= date <= last]
    assert m.rpc("count_chat_pictures", chat_ids=ids, date_from=first, date_to=last) == {
        "pictures": len(between), "not_in_backup": 0, "videos": 0, "chats": len(set(between))}
    # And of only some of the messages
    some = {i["message_id"] for i in m.rpc("list_chat_media", source="messages", chat_id=sent[0][0])["items"]}
    assert m.rpc("count_chat_pictures", chat_ids=ids, message_ids=sorted(some))["chats"] == 1
    # WhatsApp: its photo, not its voice message or document; the one the backup hasn't got is counted apart
    assert ctx.whatsapp.rpc("count_chat_pictures", whatsapp_chat_ids=[wb.CHAT_RILEY, wb.CHAT_GROUP]) == {
        "pictures": 1, "not_in_backup": 1, "videos": 0, "chats": 1}


@contract("save_chat_pictures")
def case_save_chat_pictures(ctx):
    # Every conversation's photos in one folder, from the plain backup and the encrypted one
    for engine, name in ((ctx.maren, "pictures"), (ctx.maren_enc, "pictures-enc")):
        ids = [c["chat_id"] for c in engine.conversations]
        names = {str(c["chat_id"]): c["display_name"] for c in engine.conversations}
        sent = [(c, item) for c in engine.conversations
                for item in engine.rpc("list_chat_media", source="messages", chat_id=c["chat_id"])["items"]]
        out, seen = ctx.folder(name), len(engine.notifications)
        result = engine.rpc("save_chat_pictures", chat_ids=ids, conversation_names=names,
                            output_dir=str(out))
        assert (result["exported"], result["already_there"], result["not_in_backup"], result["errors"]) == (len(sent), 0, 0, 0)
        assert result["chats"] == len({c["chat_id"] for c, _ in sent}) > 1
        folder = out / "Messages photos and videos"
        written = files_under(out)
        assert same_path(result["folder"], folder) and {p.parent for p in written} == {folder}
        # Each by its conversation, the local time it was sent and, for one of mine or a group's, who sent it
        want = Counter()
        for conv, item in sent:
            when = datetime.fromisoformat(item["date"]).astimezone().strftime("%Y-%m-%d %H.%M")
            who = " from me" if item["is_from_me"] else f" from {item['sender']}" if conv["is_group"] else ""
            want[f"{conv['display_name']} {when}{who}"] += 1
        assert Counter(re.sub(r" \(\d+\)$", "", p.stem) for p in written) == want
        assert any(" from " in n and not n.endswith(" from me") for n in want)
        assert sorted(p.stat().st_size for p in written) == sorted(i["attachment"]["total_bytes"] for _, i in sent)
        assert all(p.read_bytes()[:3] == JPEG_MAGIC for p in written)
        # The chats looked through, then the files saved
        progress = [n["params"] for n in engine.notifications[seen:] if n["method"] == "export.progress"]
        assert (progress[0]["kind"], progress[0]["total"]) == ("chat_lookup", len(ids))
        assert (progress[-1]["kind"], progress[-1]["done"], progress[-1]["total"]) == ("chat_pictures", len(sent), len(sent))
        # Again, into the same folder: nothing twice
        again = engine.rpc("save_chat_pictures", chat_ids=ids, conversation_names=names,
                           output_dir=str(out))
        assert (again["exported"], again["already_there"]) == (len(sent), len(sent)) and files_under(out) == written

    # Only the dates given, both ends included
    dates = sorted(item["date"] for _, item in sent)
    first, last = dates[len(dates) // 4], dates[len(dates) // 2]
    out = ctx.folder("pictures-dates")
    result = ctx.maren_enc.rpc("save_chat_pictures", chat_ids=ids, conversation_names=names,
                               output_dir=str(out), date_from=first, date_to=last)
    assert result["exported"] == len(files_under(out)) == sum(first <= d <= last for d in dates) < len(dates)

    # WhatsApp: its photo, not its voice message or document; the one the backup hasn't got is counted
    for engine, name in ((ctx.whatsapp, "pictures-whatsapp"), (ctx.whatsapp_enc, "pictures-whatsapp-enc")):
        out = ctx.folder(name)
        result = engine.rpc("save_chat_pictures", whatsapp_chat_ids=[wb.CHAT_RILEY, wb.CHAT_GROUP],
                            output_dir=str(out))
        assert (result["exported"], result["not_in_backup"], result["errors"], result["chats"]) == (1, 1, 0, 1)
        [picture] = files_under(out)
        assert picture.parent.name == "WhatsApp photos and videos"
        assert picture.name.startswith(f"{wb.RILEY_NAME} 20") and picture.suffix == ".jpg"

    # One person's, from both apps in one folder with their name (People): someone Maren texts and writes to on WhatsApp
    m = ctx.maren_enc
    texts = {c["chat_identifier"]: c for c in m.conversations}
    pictures = lambda source, chat: [  # noqa: E731
        i for i in m.rpc("list_chat_media", source=source, chat_id=chat["chat_id"])["items"]
        if i["attachment"]["mime_type"].startswith("image/") and i["message_type"] != "sticker"]
    both = [(texts[c["handle"]], c) for c in m.whatsapp_chats if not c["is_group"] and c["handle"] in texts]
    assert both, "nobody is on both"
    sms, wa = max(both, key=lambda pair: len(pictures("whatsapp", pair[1])))
    from_sms, from_wa = pictures("messages", sms), pictures("whatsapp", wa)
    here = [i for i in from_wa if i["attachment"]["available"]]
    person = {"display_name": "Someone", "chat_ids": [sms["chat_id"]], "conversation_names": {str(sms["chat_id"]): "Someone"},
              "whatsapp_chat_ids": [wa["chat_id"]], "whatsapp_names": {str(wa["chat_id"]): "Someone"}}
    out = ctx.folder("pictures-person")
    result = m.rpc("save_chat_pictures", output_dir=str(out), **person)
    assert (result["exported"], result["not_in_backup"]) == (len(from_sms) + len(here), len(from_wa) - len(here)) and here
    assert {p.parent.name for p in files_under(out)} == {"Someone photos and videos"}
    assert all(p.name.startswith("Someone 20") for p in files_under(out))
    # Only the messages a search left
    out = ctx.folder("pictures-person-some")
    result = m.rpc("save_chat_pictures", output_dir=str(out), **person, message_ids=[],
                   whatsapp_message_ids=[here[0]["message_id"]])
    assert result["exported"] == len(files_under(out)) == 1


@contract("export_whatsapp_chat")
def case_export_whatsapp_chat(ctx):
    wa = ctx.whatsapp
    s = wa.plan.scenario
    count = s.counts[wb.CHAT_RILEY]
    for fmt, suffix in (("txt", ".txt"), ("csv", ".csv"), ("html", ".html"), ("pdf_source", ".html")):
        out = ctx.folder(f"whatsapp-{fmt}")
        result = wa.rpc("export_whatsapp_chat", chat_id=wb.CHAT_RILEY, format=fmt, output_dir=str(out),
                        display_name=wb.RILEY_NAME)
        path = Path(result["file"])
        assert same_path(path.parent, out) and path.suffix == suffix and path.name.startswith(wb.RILEY_NAME)
        assert result["message_count"] == count
        if fmt == "html":
            assert result["failed_files"] == 0
        if fmt == "txt":
            text = path.read_text(encoding="utf-8-sig")
            lines = text.splitlines()
            assert len(lines) == count
            assert "Messages and calls are end-to-end encrypted." in lines[-1] and ": " not in lines[-1].split("] ", 1)[1]
            assert f"me: [Replying to {wb.RILEY_NAME}: {wb.HELLO_TEXT}] {wb.REPLY_TEXT}" in text
            assert text.index(wb.LAST_TEXT) < text.index(wb.DOCUMENT_TITLE)  # newest arrival first, not dates
        elif fmt == "csv":
            rows = read_csv(path)
            assert rows[0] == ["Date", "Sender", "Sender Phone", "Text", "Is From Me", "Has Attachments", "Type",
                               "Replying To", "Reactions"]
            assert len(rows) - 1 == count
            assert [row[6] for row in rows[1:]].count("Call") == 3
            assert {row[2] for row in rows[1:] if row[1] == wb.RILEY_NAME} == {"'+" + wb.RILEY}
        else:
            page = path.read_text(encoding="utf-8")
            assert page.startswith("<!DOCTYPE html>") and f"<title>WhatsApp chat: {wb.RILEY_NAME}</title>" in page
            assert '<div class="system">' in page and html.escape(wb.LAST_TEXT) in page
            assert "Photo not in this backup" in page
        if fmt == "html":
            folder = out / f"{path.stem}_attachments"
            assert (folder / f"wa{wb.ATT_IMAGE}-abcd-image.jpg").read_bytes() == s.image_bytes
            assert (folder / f"wa{wb.ATT_VOICE_NOTE}-voice.opus").read_bytes() == wb.VOICE_BYTES
            assert re.search(r'<audio controls[^>]*voice\.opus', page)
        if fmt == "pdf_source":
            images = set(re.findall(r'<img[^>]* src="(attachments/[^"]+)"', page))
            assert images == {f"attachments/wa{wb.ATT_IMAGE}.jpg", f"attachments/wamap{wb.ATT_LOCATION}.jpg"}
            for rel in images:
                assert (out / rel).read_bytes()[:3] == JPEG_MAGIC
    # Only the messages a search matches
    matches = wa.rpc("search_whatsapp_messages", query="o", chat_id=wb.CHAT_RILEY)["results"]
    result = wa.rpc("export_whatsapp_chat", chat_id=wb.CHAT_RILEY, format="txt",
                    output_dir=str(ctx.folder("whatsapp-query")), query="o")
    assert result["message_count"] == len(matches) > 0
    found = [r["message_id"] for r in matches][::2]
    result = wa.rpc("export_whatsapp_chat", chat_id=wb.CHAT_RILEY, format="csv", display_name=wb.RILEY_NAME,
                    output_dir=str(ctx.folder("whatsapp-found")), query="o", message_ids=found)
    assert result["message_count"] == len(read_csv(Path(result["file"]))) - 1 == len(found)
    assert "messages matching o" in Path(result["file"]).name
    # Media from an encrypted backup (decrypted on the way)
    enc = ctx.whatsapp_enc
    out = ctx.folder("whatsapp-encrypted-html")
    result = enc.rpc("export_whatsapp_chat", chat_id=wb.CHAT_RILEY, format="html", output_dir=str(out),
                     display_name=wb.RILEY_NAME)
    folder = out / f"{Path(result['file']).stem}_attachments"
    assert (folder / f"wa{wb.ATT_IMAGE}-abcd-image.jpg").read_bytes() == s.image_bytes
    assert_error_dict(wa.rpc("export_whatsapp_chat", chat_id=wb.CHAT_RILEY, format="docx",
                             output_dir=str(ctx.folder("whatsapp-docx"))), "Unsupported format")


@contract("export_whatsapp_chats")
def case_export_whatsapp_chats(ctx):
    wa = ctx.whatsapp
    s = wa.plan.scenario
    chat_ids = [wb.CHAT_RILEY, wb.CHAT_GROUP]
    names = {str(wb.CHAT_RILEY): wb.RILEY_NAME, str(wb.CHAT_GROUP): wb.GROUP_NAME}
    total = s.counts[wb.CHAT_RILEY] + s.counts[wb.CHAT_GROUP]
    out = ctx.folder("whatsapp-separate")
    result = wa.rpc("export_whatsapp_chats", chat_ids=chat_ids, conversation_names=names, format="csv",
                    output_dir=str(out), mode="separate")
    assert result["message_count"] == total and len(result["files"]) == 2
    assert sorted(len(read_csv(Path(f))) - 1 for f in result["files"]) == sorted(s.counts[c] for c in chat_ids)
    assert len(files_under(out)) == 2
    out = ctx.folder("whatsapp-merged")
    result = wa.rpc("export_whatsapp_chats", chat_ids=chat_ids, conversation_names=names, format="txt",
                    output_dir=str(out), mode="merged")
    assert result["message_count"] == total and len(result["files"]) == 1
    text = Path(result["files"][0]).read_text(encoding="utf-8-sig")
    assert f"(from {wb.GROUP_NAME}) Casey: Hi all" in text and f"(in {wb.RILEY_NAME})" in text
    found = [r["message_id"] for c in chat_ids for r in wa.rpc("search_whatsapp_messages", query="o", chat_id=c)["results"]]
    result = wa.rpc("export_whatsapp_chats", chat_ids=chat_ids, conversation_names=names, format="txt",
                    output_dir=str(ctx.folder("whatsapp-merged-found")), mode="merged", query="o", message_ids=found)
    assert result["message_count"] == len(found) > 0
    assert Path(result["files"][0]).name == "all_whatsapp_chats, messages matching o.txt"
    out = ctx.folder("whatsapp-merged-pdf")
    seen = len(wa.notifications)
    result = wa.rpc("export_whatsapp_chats", chat_ids=chat_ids, conversation_names=names, format="pdf_source",
                    output_dir=str(out), mode="merged")
    assert [Path(f).suffix for f in result["files"]] == [".html"] and result["message_count"] == total
    # Each starts the app's time limit for the save over (electron/sidecar.ts)
    assert wa.notifications[seen:] and {n["params"]["kind"] for n in wa.notifications[seen:]} == {"whatsapp"}


# ── Everything with one person (People's Save) ───────────────────────────────

PERSON_CSV_HEADER = ["Date", "Kind", "Conversation", "Direction", "Sender", "Sender Phone/Email", "Text",
                     "Attachments", "Attachment files", "Duration", "Transcript"]


@contract("export_person")
def case_export_person(ctx):
    p = ctx.person
    plan, s = p.plan, p.plan.scenario
    # The Messages conversation and the WhatsApp chat share an id: two different chats
    assert plan.sms_chat_id == wb.CHAT_RILEY
    sms_messages = [m for m in p.messages_of(plan.sms_chat_id) if not m["is_reaction"]]
    calls = p.rpc("list_calls", offset=0, limit=1000)["calls"]
    call_ids = [c["call_id"] for c in calls]
    assert sorted(map(str, call_ids)) == sorted([*map(str, plan.call_ids), *(f"vm_{v}" for v in plan.voicemail_audio)])
    assert {type(i) for i in call_ids} == {int, str}  # 1 and "vm_1", compared as text
    voicemails = p.rpc("list_voicemails", include_deleted=True)["voicemails"]
    params = dict(display_name=wb.RILEY_NAME, chat_ids=[plan.sms_chat_id],
                  conversation_names={str(plan.sms_chat_id): "Riley (text messages)"},
                  whatsapp_chat_ids=[wb.CHAT_RILEY], whatsapp_names={str(wb.CHAT_RILEY): wb.RILEY_NAME},
                  call_ids=call_ids, voicemail_ids=[v["id"] for v in voicemails])
    counts = {"message": len(sms_messages), "whatsapp": s.counts[wb.CHAT_RILEY], "call": len(calls),
              "voicemail": len(voicemails)}
    total = sum(counts.values())
    wa_media = [a for m in p.whatsapp_messages_of(wb.CHAT_RILEY) for a in m["attachments"]]
    sms_media = plan.sms_attachments.values()
    media = {
        "copied": sum(data is not None for _, data in sms_media) + sum(a["available"] for a in wa_media)
        + sum(audio is not None for audio in plan.voicemail_audio.values()),
        "not_in_backup": sum(data is None for _, data in sms_media) + sum(not a["available"] for a in wa_media)
        + sum(audio is None for audio in plan.voicemail_audio.values()),
        "failed": 0,
        "recordings": sum(audio is not None for audio in plan.voicemail_audio.values()),
    }
    files_total = len(sms_media) + len(wa_media) + len(voicemails)

    def originals_in(folder: Path):
        # Every source's own file, though Messages' and WhatsApp's attachment ids collide
        for att_id, (name, data) in plan.sms_attachments.items():
            assert (folder / f"{att_id}-{name}").exists() is (data is not None), name
            if data is not None:
                assert (folder / f"{att_id}-{name}").read_bytes() == data
        assert (folder / f"wa{wb.ATT_IMAGE}-abcd-image.jpg").read_bytes() == s.image_bytes
        assert (folder / f"wa{wb.ATT_DOCUMENT}-{wb.DOCUMENT_TITLE}").read_bytes() == wb.PDF_BYTES
        assert (folder / f"wa{wb.ATT_VOICE_NOTE}-voice.opus").read_bytes() == wb.VOICE_BYTES
        assert [r.read_bytes() for r in folder.glob("Voicemails/Original AMR/*.amr")] == [plan.voicemail_audio[1]]
        assert len(list(folder.glob("Voicemails/*.mp3"))) == 1

    base = None
    for fmt, suffix in (("html", ".html"), ("csv", ".csv"), ("txt", ".txt")):
        out = ctx.folder(f"person-{fmt}")
        seen = len(p.notifications)
        result = p.rpc("export_person", format=fmt, output_dir=str(out), **params)
        path = Path(result["file"])
        assert same_path(path.parent, out) and path.suffix == suffix and path.name.startswith(wb.RILEY_NAME)
        base = path.stem
        assert result["counts"] == counts and result["message_count"] == total
        assert result["media"] == media and result["errors"] == {}
        folder = Path(result["media_folder"])
        assert same_path(folder, out / f"{base}_attachments")
        originals_in(folder)
        progress = [n["params"] for n in p.notifications[seen:] if n["method"] == "export.progress"]
        assert progress and {q["kind"] for q in progress} == {"person"}
        assert {q["total"] for q in progress} == {total + files_total}
        assert (progress[0]["done"], progress[-1]["done"], progress[-1]["failed"]) == (0, total + files_total, 0)
        if fmt == "html":
            page = path.read_text(encoding="utf-8")
            assert page.startswith("<!DOCTYPE html>") and f"<title>Everything with {wb.RILEY_NAME}</title>" in page
            assert html.escape(VOICEMAIL_TRANSCRIPT) in page and "<b>soon</b>" not in page
            assert re.search(r'<audio controls[^>]*voice\.opus', page)
            assert re.search(r'<video controls[^>]*clip\.mov', page)
            assert "Image not in this backup: IMG_0009.heic" in page
            # Merged by date, newest first: the newest text message, which has the attachments (May 2024),
            # a voicemail (Mar 4), the calls (Mar 3 and 2), then WhatsApp's chat (Mar 1, 2024)
            marks = ["clip.mov", "Call me back", "Missed FaceTime audio call", "Outgoing call", wb.HELLO_TEXT]
            assert [page.index(m) for m in marks] == sorted(page.index(m) for m in marks)
            assert page.count('<span class="src">WhatsApp</span>') == counts["whatsapp"]
        elif fmt == "csv":
            rows = read_csv(path)
            assert rows[0] == PERSON_CSV_HEADER and len(rows) - 1 == total
            kinds = Counter(row[1] for row in rows[1:])
            assert (kinds["WhatsApp"], kinds["Call"], kinds["Voicemail"]) == \
                (counts["whatsapp"], counts["call"], counts["voicemail"])
            assert kinds["SMS"] + kinds["Messages"] + kinds["RCS"] == counts["message"]
            for row in rows[1:]:
                for rel in filter(None, row[8].split("; ")):
                    assert (out / rel).is_file(), rel
        else:
            text = path.read_text(encoding="utf-8-sig")
            assert f"(WhatsApp) {wb.RILEY_NAME}: {wb.HELLO_TEXT}" in text
            assert f"[Video: clip.mov -> {base}_attachments/{wb.ATT_DOCUMENT}-clip.mov]" in text
            assert "(Voicemail) Voicemail" in text and "(Call) Outgoing call" in text

    # PDF: the page goes into Electron's staging folder; every original goes beside the PDF in the
    # chosen folder, under a name free for both the PDF and the folder
    staging, chosen = ctx.folder("person-staging"), ctx.folder("person-chosen")
    (chosen / f"{base}.pdf").write_bytes(b"%PDF-1.4 saved earlier")
    result = p.rpc("export_person", format="pdf_source", output_dir=str(staging), media_dir=str(chosen), **params)
    page_path = Path(result["file"])
    assert same_path(page_path.parent, staging) and page_path.name == f"{base} (2).html"
    assert result["counts"] == counts and result["media"] == media
    assert same_path(result["media_folder"], chosen / f"{base} (2)_attachments")
    originals_in(Path(result["media_folder"]))
    page = page_path.read_text(encoding="utf-8")
    images = set(re.findall(r'<img[^>]* src="(attachments/[^"]+)"', page))
    assert {f"attachments/{wb.ATT_IMAGE}.jpg", f"attachments/wa{wb.ATT_IMAGE}.jpg"} <= images
    for rel in images:
        assert (staging / rel).read_bytes()[:3] == JPEG_MAGIC
    assert f"Saved as {wb.ATT_DOCUMENT}-clip.mov" in page and "Recording saved as Voicemails/" in page
    assert "<video" not in page and "<audio" not in page
    assert (chosen / f"{base}.pdf").read_bytes() == b"%PDF-1.4 saved earlier"

    assert_error_dict(p.rpc("export_person", format="docx", output_dir=str(ctx.folder("person-docx")), **params),
                      "Unsupported format")
    assert files_under(ctx.tmp / "person-docx") == []


@contract("plan_pdf_parts")
def case_plan_pdf_parts(ctx):
    # Synthetic backups are far too small to need splitting (python/tests/test_pdf_parts.py
    # covers the splitting): every chat plans as one file, counted the way the PDF draws it.
    m = ctx.maren
    conv = m.biggest_conversation
    messages = m.messages_of(conv["chat_id"])
    images = sum(1 for msg in messages for a in msg["attachments"] if (a["mime_type"] or "").startswith("image/"))
    plan = m.rpc("plan_pdf_parts", source="messages", chat_ids=[conv["chat_id"]])
    assert [g["chat_ids"] for g in plan["groups"]] == [[conv["chat_id"]]]
    group = plan["groups"][0]
    assert (group["split"], group["messages"], group["images"]) == (False, conv["row_count"], images)
    assert set(group["estimate"]) == {"pages", "megabytes"}
    assert group["parts"] == [{"from": None, "to": None, "label": None, "undated": True,
                               "messages": conv["row_count"], "images": images}]
    found = [msg["message_id"] for msg in messages if not msg["is_reaction"]][:5]
    plan = m.rpc("plan_pdf_parts", source="messages", chat_ids=[conv["chat_id"]], query="x", message_ids=found)
    assert plan["groups"][0]["messages"] == 5
    two = sorted(m.conversations, key=lambda c: c["message_count"])[:2]
    ids = [c["chat_id"] for c in two]
    assert [g["chat_ids"] for g in m.rpc("plan_pdf_parts", source="messages", chat_ids=ids)["groups"]] == [[i] for i in ids]
    merged = m.rpc("plan_pdf_parts", source="messages", chat_ids=ids, mode="merged")["groups"]
    assert [g["chat_ids"] for g in merged] == [ids] and merged[0]["messages"] == sum(c["row_count"] for c in two)
    wa = ctx.whatsapp
    seen = len(wa.notifications)
    plan = wa.rpc("plan_pdf_parts", source="whatsapp", chat_ids=[wb.CHAT_RILEY])
    assert {(n["params"]["kind"], n["params"]["phase"]) for n in wa.notifications[seen:]} == {("whatsapp", "reading")}
    assert plan["groups"][0]["messages"] == wa.plan.scenario.counts[wb.CHAT_RILEY]
    assert_error_dict(m.rpc("plan_pdf_parts", source="notes", chat_ids=[conv["chat_id"]]), "Unknown source")


def saved_counts(engine, out: Path) -> dict:
    """What each save Save everything calls says it wrote, by kind: the calls src/lib/saveEverything.ts makes."""
    def save(method, **params):
        result = engine.rpc(method, output_dir=str(out / method), **params)
        return None if result.get("error") or result.get("message") else result

    def chats(listed, method):
        found = engine.rpc(listed).get("conversations") or []
        result = found and save(method, chat_ids=[c["chat_id"] for c in found], format="html", mode="separate",
                                conversation_names={str(c["chat_id"]): c["display_name"] for c in found})
        return result and (result["message_count"], len(result["files"]))

    def count(method, key="count", **params):
        result = save(method, **params)
        return result and result.get(key) or None

    photos = {"album_id": "__library__", "folder_structure": "by_date", "format": "original"}
    return {
        "messages": chats("list_conversations", "export_conversations"),
        "whatsapp": chats("list_whatsapp_chats", "export_whatsapp_chats"),
        "photos": count("export_photos", "exported", options=photos),
        "contacts": len(engine.rpc("list_contacts")["contacts"]) or None,
        "calls": count("export_calls", format="html"),
        "voicemail": count("export_voicemails", "exported"),
        "voice_memos": count("export_voice_memos", format="recordings"),
        "calendar": count("export_calendar", format="ics"),
        "notes": count("export_notes", format="html", mode="merged"),
        "files": count("export_files"),
        "browser_history": count("export_browser_history", format="html"),
        "podcasts": count("export_podcasts", format="csv"),
    }


@contract("plan_everything")
def case_plan_everything(ctx):
    # Save everything's window says what the saves then write: for every backup here, kind by kind.
    engines = [ctx.maren, ctx.maren_enc, ctx.testpersona, ctx.testpersona_enc, ctx.einstein, ctx.whatsapp, ctx.podcasts,
               ctx.voice_memos, ctx.calendar, ctx.runtime.files(False)]
    seen = set()
    for n, engine in enumerate(engines):
        plan = engine.rpc("plan_everything")
        kinds = {k["kind"]: k for k in plan["kinds"]}
        assert not [k for k in kinds.values() if "problem" in k], kinds
        planned = {name: (k["count"], k["chats"]) if "chats" in k else k["count"] or None for name, k in kinds.items()}
        assert {k: v for k, v in planned.items() if v} == {k: v for k, v in saved_counts(engine, ctx.folder(f"plan-{n}")).items() if v}
        seen |= {k for k, v in planned.items() if v}
    assert seen == set(everything_plan.KINDS)

    # A count bigger than the main page's says by how many: nobody should wonder which one is right
    for engine in engines:
        o = engine.rpc("get_backup_stats")["overview"]
        for name, k in {k["kind"]: k for k in engine.rpc("plan_everything")["kinds"]}.items():
            shown = {"messages": "total_messages", "whatsapp": "total_whatsapp_messages", "photos": "photos_in_backup", "contacts": "total_contacts",
                     "calls": "total_calls", "voicemail": "total_voicemails", "voice_memos": "total_voice_memos", "calendar": "total_calendar_events",
                     "notes": "total_notes", "files": "total_files", "podcasts": "total_podcasts",
                     "browser_history": "total_web_visits"}.get(name)
            if name == "voice_memos":  # the main page has the ones without audio too
                without_audio = [m for m in engine.rpc("list_voice_memos")["voice_memos"] if not m["audio_available"] and not m["is_deleted"]]
                assert k["count"] - k["also"] + len(without_audio) == o[shown], (name, k, o)
                assert k["also"] == o["total_deleted_voice_memos_with_audio"]
            elif shown:
                assert k["count"] - k.get("also", 0) == o[shown], (name, k, o)
            if name == "voicemail":  # Save to computer's number comes from here (with deleted ones: test_voicemail_lists.py)
                lists = engine.rpc("check_voicemail")["lists"]
                assert (sum(lists.values()), lists["deleted"]) == (k["count"], k["also"])

    # What only an encrypted backup has, by the same iPhone's two: nothing in the encrypted one is left out
    assert ctx.maren.rpc("plan_everything")["left_out"] == ["calls", "browser_history"]
    assert ctx.maren_enc.rpc("plan_everything")["left_out"] == []
    for engine in (ctx.maren, ctx.maren_enc):
        calls = engine.rpc("list_calls", limit=999999)["calls"]
        overview = engine.rpc("get_backup_stats")["overview"]
        assert overview["call_history_left_out"] == all(str(c["call_id"]).startswith("vm_") for c in calls) == (engine is ctx.maren)

    # The sizes are about what the saves wrote, from the backup's own list of files
    m = ctx.maren
    plan = m.rpc("plan_everything")
    assert (plan["iphone"], plan["encrypted"]) == ("Maren's iPhone", False) and plan["backed_up"] and plan["ios"]
    kinds = {k["kind"]: k for k in plan["kinds"]}
    out = ctx.tmp / "plan-0"

    def room(folder):
        return sum(p.stat().st_size for p in files_under(out / folder))
    assert kinds["photos"]["bytes"] == room("export_photos")
    assert room("export_conversations") <= kinds["messages"]["bytes"] <= 2 * room("export_conversations")
    assert 0.5 * room("export_voicemails") <= kinds["voicemail"]["bytes"] <= 2 * room("export_voicemails")
    assert 0.5 * room("export_voice_memos") <= kinds["voice_memos"]["bytes"] <= 2 * room("export_voice_memos")
    encrypted = {k["kind"]: k for k in ctx.maren_enc.rpc("plan_everything")["kinds"]}
    assert encrypted["photos"]["bytes"] == kinds["photos"]["bytes"]


# One part of a split PDF save: only that part's months, in this computer's time zone
# (the engine runs here too), as the PDF shows its dates.
def test_pdf_save_part_keeps_only_its_months(ctx):
    m = ctx.maren
    conv = m.biggest_conversation
    months = Counter(datetime.fromisoformat(msg["date"]).astimezone().strftime("%Y-%m")
                     for msg in m.messages_of(conv["chat_id"]))
    month, count = months.most_common(1)[0]
    part = {"from": month, "to": month, "label": "x", "undated": False}
    result = m.rpc("export_conversation", chat_id=conv["chat_id"], format="txt", part=part,
                   output_dir=str(ctx.folder("pdf-part")), display_name=conv["display_name"])
    assert result["message_count"] + result["reaction_count"] == count < conv["row_count"]
    out = ctx.folder("pdf-part-merged")
    result = m.rpc("export_conversations", chat_ids=[conv["chat_id"]], format="pdf_source", mode="merged",
                   conversation_names={str(conv["chat_id"]): conv["display_name"]}, output_dir=str(out),
                   part={**part, "label": "2019–2021"})
    assert result["message_count"] + result["reaction_count"] == count
    assert [Path(f).name for f in result["files"]] == ["all_conversations 2019-2021.html"]


# ── Podcasts ─────────────────────────────────────────────────────────────────
# The library (MTLibrary.sqlite) in a copy of Einstein's backup, and in an
# encrypted backup holding only it. "Listened" is the history (a play count,
# a last played date or a position), never the app's "played" mark alone,
# which it puts on a followed show's whole back catalogue.

PODCAST_CSV_HEADER = ["Title", "Author", "Followed", "Feed URL", "Website", "Added", "Last played",
                      "Episodes", "Listened"]
EPISODE_CSV_HEADER = ["Podcast", "Title", "Published", "Duration (s)", "Listened", "Play count",
                      "Last played", "Position (s)", "State", "Saved", "Downloaded on iPhone",
                      "Audio URL", "Web page"]


@contract("list_podcasts")
def case_list_podcasts(ctx):
    pod = ctx.podcasts
    s = pod.plan.scenario
    result = pod.rpc("list_podcasts")
    assert "error" not in result and "empty_reason" not in result, result
    shows = result["podcasts"]
    assert [p["id"] for p in shows] == sorted(s.shows)  # the library's own order
    for p in shows:
        assert {k: p[k] for k in s.shows[p["id"]]} == s.shows[p["id"]], p["id"]
        for key in ("added_date", "last_played_date", "unfollowed_date"):
            if p[key]:
                local_day(p[key])
    # Played but never chosen: not followed
    assert {p["id"] for p in shows if p["followed"]} == s.followed
    assert next(p for p in shows if p["id"] == pb.SHOW_IMPLICIT)["implicitly_followed"] is True
    # The encrypted backup reads the same
    assert ctx.podcasts_enc.podcasts == shows


@contract("list_podcast_episodes")
def case_list_podcast_episodes(ctx):
    pod = ctx.podcasts
    s = pod.plan.scenario
    result = pod.rpc("list_podcast_episodes")
    assert "error" not in result and "empty_reason" not in result, result
    episodes = result["episodes"]
    assert [e["id"] for e in episodes] == s.newest_first(s.episodes)  # newest published first
    for e in episodes:
        assert {k: e[k] for k in s.episodes[e["id"]]} == s.episodes[e["id"]], e["id"]
        assert "description" not in e  # never shown; would make the answer much bigger
        assert not any("asset" in key for key in e)  # where the iPhone kept the audio means nothing here
    assert pod.rpc("list_podcast_episodes", podcast_id=None)["episodes"] == episodes
    # One show's. The app sends a number; a string reads the same.
    for podcast_id in (pb.SHOW_FIELD_NOTES, str(pb.SHOW_FIELD_NOTES)):
        ids = [e["id"] for e in pod.rpc("list_podcast_episodes", podcast_id=podcast_id)["episodes"]]
        assert ids == s.newest_first(s.episodes_of(pb.SHOW_FIELD_NOTES))
    # The listening history: not the back catalogue the app marked played
    history = pod.rpc("list_podcast_episodes", listened_only=True)["episodes"]
    assert [e["id"] for e in history] == s.newest_first(s.listened)
    assert pb.EP_BACK_CATALOGUE not in s.listened and pb.EP_IN_PROGRESS in s.listened
    one = pod.rpc("list_podcast_episodes", podcast_id=pb.SHOW_FIELD_NOTES, listened_only=True)["episodes"]
    assert {e["id"] for e in one} == {pb.EP_DOWNLOADED, pb.EP_IN_PROGRESS}
    # A show the library doesn't have: nothing, calmly
    assert pod.rpc("list_podcast_episodes", podcast_id=999) == {"episodes": [], "empty_reason": "no_records"}
    # The encrypted backup reads the same
    assert ctx.podcasts_enc.podcast_episodes == episodes


@contract("export_podcasts")
def case_export_podcasts(ctx):
    pod = ctx.podcasts
    s = pod.plan.scenario
    # OPML: the followed shows with a feed, for another podcast app
    out = ctx.folder("podcasts-opml")
    result = pod.rpc("export_podcasts", output_dir=str(out), format="opml")
    path = Path(result["path"])
    assert result == {"status": "success", "count": len(s.opml_feeds), "path": str(path), "files": [str(path)]}
    assert same_path(path.parent, out) and path.name == "Podcasts.opml"
    root = ET.parse(path).getroot()
    assert (root.tag, root.get("version")) == ("opml", "2.0")
    assert root.findtext("head/title") == f"Podcasts from {pb.DEVICE_NAME}"
    assert parsedate_to_datetime(root.findtext("head/dateCreated")).tzinfo is not None  # RFC 822
    outlines = root.findall("body/outline")
    assert {o.get("text"): o.get("xmlUrl") for o in outlines} == s.opml_feeds
    assert all(o.get("type") == "rss" for o in outlines)
    assert "Field Notes &amp; &lt;Margins&gt;" in path.read_text(encoding="utf-8")
    # Saving again never overwrites
    again = pod.rpc("export_podcasts", output_dir=str(out), format="opml")
    assert Path(again["path"]).name == "Podcasts (2).opml" and len(files_under(out)) == 2
    # CSV: every show and every episode
    out = ctx.folder("podcasts-csv")
    result = pod.rpc("export_podcasts", output_dir=str(out), format="csv")
    assert (result["status"], result["count"]) == ("success", len(s.shows))
    shows_csv, episodes_csv = (Path(f) for f in result["files"])
    assert result["path"] == result["files"][0]
    assert (shows_csv.name, episodes_csv.name) == ("Podcasts.csv", "Podcast episodes.csv")
    assert files_under(out) == sorted([shows_csv, episodes_csv])
    rows = read_csv(shows_csv)
    assert rows[0] == PODCAST_CSV_HEADER and len(rows) - 1 == len(s.shows)
    titles = [row[0] for row in rows[1:]]
    assert pb.AMPERSAND_TITLE in titles and "'" + pb.FORMULA_TITLE in titles  # never a formula
    rows = read_csv(episodes_csv)
    assert rows[0] == EPISODE_CSV_HEADER and len(rows) - 1 == len(s.episodes)
    by_title = {row[1]: row for row in rows[1:]}
    assert "'" + pb.FORMULA_EPISODE in by_title
    in_progress = by_title[s.episodes[pb.EP_IN_PROGRESS]["title"]]
    assert in_progress[7:10] == [str(int(pb.IN_PROGRESS_AT)), "In progress", "Yes"]
    published = datetime.fromisoformat(in_progress[2])
    assert published.utcoffset() is not None  # local time, with its offset
    assert published == datetime.fromisoformat(s.episodes[pb.EP_IN_PROGRESS]["published_date"])
    assert by_title[s.episodes[pb.EP_DOWNLOADED]["title"]][10] == "Yes"
    # The encrypted backup saves the same shows
    out = ctx.folder("podcasts-encrypted-opml")
    result = ctx.podcasts_enc.rpc("export_podcasts", output_dir=str(out), format="opml")
    assert result["count"] == len(s.opml_feeds)
    assert {o.get("xmlUrl") for o in ET.parse(result["path"]).getroot().iter("outline")} == set(s.opml_feeds.values())
    out = ctx.folder("podcasts-docx")
    assert_error_dict(pod.rpc("export_podcasts", output_dir=str(out), format="docx"), "Unsupported format")
    assert files_under(out) == []


# ── Voice Memos ──────────────────────────────────────────────────────────────
# The test library (CloudRecordings.db and its .m4a files) in a copy of
# Einstein's backup, and in an encrypted backup holding only it. A recording
# kept in iCloud only has no audio in the backup: said calmly, never an error.

VOICE_MEMO_CSV_HEADER = ["Title", "Date", "Duration", "Folder", "Favorite", "Recently Deleted", "Deleted Date",
                         "Recorded on Watch", "Audio File", "Transcript"]
RECORDING_NOT_FOUND = {"error": "Recording not found."}
KEPT_IN_ICLOUD = {"error": "This recording was kept in iCloud only, so it isn't in the backup.",
                  "empty_reason": "in_icloud_only"}


@contract("list_voice_memos")
def case_list_voice_memos(ctx):
    vm = ctx.voice_memos
    s = vm.plan.scenario
    result = vm.rpc("list_voice_memos")
    assert "error" not in result and "empty_reason" not in result, result
    memos = result["voice_memos"]
    assert [m["id"] for m in memos] == s.newest_first()  # newest first
    for m in memos:
        assert {k: m[k] for k in s.memos[m["id"]]} == s.memos[m["id"]], m["id"]
        local_day(m["date"])
    assert result["folders"] == s.folders
    assert next(m for m in memos if m["id"] == vb.BLOB)["title"] == vb.BLOB_TITLE  # stored as a BLOB
    # The encrypted backup reads the same
    assert ctx.voice_memos_enc.voice_memos == memos


@contract("get_voice_memo_audio")
def case_get_voice_memo_audio(ctx):
    for engine in (ctx.voice_memos, ctx.voice_memos_enc):
        s = engine.plan.scenario
        for memo_id in sorted(s.available):
            result = engine.rpc("get_voice_memo_audio", memo_id=memo_id)
            data = decoded(result, f"recording {memo_id}")
            assert data == s.audio[memo_id] and data[4:8] == M4A_MAGIC
            assert (result["mime_type"], result["memo_id"], result["size"]) == ("audio/mp4", memo_id, len(data))
            assert result["filename"].endswith("." + s.memos[memo_id]["format"]), result["filename"]
        # The app sends a number; a string reads the same.
        assert engine.rpc("get_voice_memo_audio", memo_id=str(vb.SITE_WALK))["data"] == \
            engine.rpc("get_voice_memo_audio", memo_id=vb.SITE_WALK)["data"]
        # A copy under its own name, for another app; never the backup's own file
        copy = engine.rpc("get_voice_memo_audio", memo_id=vb.LAYERED_MEMO, as_file=True)
        path = Path(copy["path"])
        assert path.read_bytes() == s.audio[vb.LAYERED_MEMO]
        assert (path.name, path.suffix, copy["openable"], copy["mime_type"]) == (copy["filename"], ".qta", True,
                                                                                 "audio/mp4")
        assert not path.resolve().is_relative_to(engine.backup_dir.resolve())
        assert engine.rpc("get_voice_memo_audio", memo_id=vb.ICLOUD) == KEPT_IN_ICLOUD
        for bad in (10 ** 6, "../../Manifest", -1, True):
            assert engine.rpc("get_voice_memo_audio", memo_id=bad) == RECORDING_NOT_FOUND, bad


@contract("get_voice_memo_transcript")
def case_get_voice_memo_transcript(ctx):
    for engine in (ctx.voice_memos, ctx.voice_memos_enc):
        result = engine.rpc("get_voice_memo_transcript", memo_id=vb.SITE_WALK)
        assert (result["memo_id"], result["text"], result["locale"]) == (vb.SITE_WALK, vb.TRANSCRIPT_TEXT, "en_US")
        assert [(x["text"], x["start"], x["end"]) for x in result["segments"]] == vb.TRANSCRIPT
        for memo_id in (vb.FORMULA, vb.ICLOUD):
            assert engine.rpc("get_voice_memo_transcript", memo_id=memo_id) == \
                {"memo_id": memo_id, "text": None, "segments": [], "locale": None}
        assert engine.rpc("get_voice_memo_transcript", memo_id=10 ** 6) == RECORDING_NOT_FOUND


@contract("export_voice_memos")
def case_export_voice_memos(ctx):
    vm = ctx.voice_memos
    s = vm.plan.scenario
    # Audio files: a "Voice Memos" folder with the recordings, their transcripts and a spreadsheet
    out = ctx.folder("voice-memos")
    seen = len(vm.notifications)
    result = vm.rpc("export_voice_memos", output_dir=str(out), format="recordings")
    folder = out / "Voice Memos"
    assert result["status"] == "success" and same_path(result["path"], folder), result
    assert (result["count"], result["not_in_backup"], result["failed"]) == \
        (len(s.available), len(s.memos) - len(s.available), 0)
    assert sorted(Path(f) for f in result["files"]) == files_under(out)
    audio = [p for p in files_under(folder) if p.suffix in (".m4a", ".qta")]
    assert len(audio) == len(s.available) and all(p.read_bytes()[4:8] == M4A_MAGIC for p in audio)
    assert [p.parent.name for p in audio if p.parent != folder] == ["Recently Deleted"]
    (text,) = [p for p in files_under(folder) if p.suffix == ".txt"]
    assert text.read_text(encoding="utf-8").strip() == vb.TRANSCRIPT_TEXT
    rows = read_csv(folder / "Voice Memos.csv")
    assert rows[0] == VOICE_MEMO_CSV_HEADER and len(rows) - 1 == len(s.memos)
    assert "'" + vb.FORMULA_TITLE in [r[0] for r in rows[1:]]  # never a formula
    assert datetime.fromisoformat(rows[1][1]).utcoffset() is not None  # local time, with its offset
    progress = [n["params"] for n in vm.notifications[seen:]]
    assert progress and {p["kind"] for p in progress} == {"voice_memos"}
    assert (progress[-1]["done"], progress[-1]["total"], progress[-1]["failed"]) == \
        (len(s.available), len(s.available), 0)
    # Saving again never overwrites
    again = vm.rpc("export_voice_memos", output_dir=str(out), format="recordings")
    assert Path(again["path"]).name == "Voice Memos (2)"
    # One recording, straight into the folder picked
    out = ctx.folder("voice-memo-one")
    result = vm.rpc("export_voice_memos", output_dir=str(out), format="recordings", memo_ids=[vb.SITE_WALK])
    assert result["count"] == 1 and Path(result["path"]).read_bytes() == s.audio[vb.SITE_WALK]
    assert sorted(p.suffix for p in files_under(out)) == [".m4a", ".txt"]
    assert vm.rpc("export_voice_memos", output_dir=str(out), format="recordings", memo_ids=[vb.ICLOUD]) == \
        KEPT_IN_ICLOUD
    assert vm.rpc("export_voice_memos", output_dir=str(out), format="recordings", memo_ids=[10 ** 6]) == \
        RECORDING_NOT_FOUND
    assert len(files_under(out)) == 2
    # The spreadsheet alone
    out = ctx.folder("voice-memos-csv")
    result = vm.rpc("export_voice_memos", output_dir=str(out), format="csv")
    assert (result["count"], [Path(f).name for f in result["files"]]) == (len(s.memos), ["Voice Memos.csv"])
    assert files_under(out) == [out / "Voice Memos.csv"]
    # The encrypted backup saves the same recordings
    out = ctx.folder("voice-memos-encrypted")
    result = ctx.voice_memos_enc.rpc("export_voice_memos", output_dir=str(out), format="recordings")
    assert result["count"] == len(s.available)
    out = ctx.folder("voice-memos-mp3")
    assert_error_dict(vm.rpc("export_voice_memos", output_dir=str(out), format="mp3"), "Unsupported format")
    assert files_under(out) == []


# ── Files ────────────────────────────────────────────────────────────────────
# Files in the Files app (files_backup.py), in a copy of Einstein's backup and in an encrypted one.

@contract("list_files")
def case_list_files(ctx):
    for encrypted in (False, True):
        engine = ctx.runtime.files(encrypted)
        result = engine.rpc("list_files")
        assert "error" not in result and "empty_reason" not in result, result
        assert [(f["folder"], f["name"], f["is_deleted"]) for f in result["files"]] == fb.LISTED
        for f in result["files"]:
            assert f["size"] == len(fb.Scenario.contents(f["folder"], f["name"], f["is_deleted"]))
            assert f["modified"] == fb.MODIFIED.isoformat()
        o = engine.rpc("get_backup_stats")["overview"]
        kept = [fb.Scenario.contents(*f) for f in fb.LISTED if not f[2]]
        assert (o["total_files"], o["total_deleted_files"], o["total_files_bytes"]) == (len(kept), 1, sum(map(len, kept)))
    assert ctx.maren.rpc("list_files") == {"files": [], "empty_reason": "no_files"}


@contract("get_file")
def case_get_file(ctx):
    for encrypted in (False, True):
        engine = ctx.runtime.files(encrypted)
        copy = engine.rpc("get_file", file_id=fb.file_id("Trips/Lisbon/Itinerary.txt"))
        path = Path(copy["path"])
        assert path.read_bytes() == fb.CONTENTS["Trips/Lisbon/Itinerary.txt"]
        assert (path.name, copy["filename"], copy["openable"]) == ("Itinerary.txt", "Itinerary.txt", True)
        assert not path.resolve().is_relative_to(engine.backup_dir.resolve())
        for bad in ("../../Manifest", 3, None):
            assert engine.rpc("get_file", file_id=bad) == {"error": "File not found."}, bad


@contract("export_files")
def case_export_files(ctx):
    for encrypted in (False, True):
        engine = ctx.runtime.files(encrypted)
        out = ctx.folder(f"files-{encrypted}")
        seen = len(engine.notifications)
        result = engine.rpc("export_files", output_dir=str(out))
        assert result["status"] == "success" and same_path(result["path"], out / "Files"), result
        assert (result["count"], result["recently_deleted"], result["failed"]) == (len(fb.LISTED), 1, 0)
        assert sorted(Path(f) for f in result["files"]) == files_under(out)
        assert (out / "Files" / "Trips" / "Budget.csv").read_bytes() == fb.CONTENTS["Trips/Budget.csv"]
        progress = [n["params"] for n in engine.notifications[seen:]]
        assert {p["kind"] for p in progress} == {"files"} and progress[-1]["done"] == len(fb.LISTED)
        out = ctx.folder(f"files-one-{encrypted}")
        engine.rpc("export_files", output_dir=str(out), file_ids=[fb.file_id("empty.txt")])
        assert files_under(out) == [out / "empty.txt"]
    out = ctx.folder("files-none")
    assert_error_dict(ctx.maren.rpc("export_files", output_dir=str(out)), "no files from the Files app")
    assert files_under(out) == []


# ── Calendar ─────────────────────────────────────────────────────────────────
# The test database (Calendar.sqlitedb) in a copy of Einstein's backup, and in
# an encrypted backup holding only it. Each kind of date has its own fields:
# instants for zoned events, wall-clock times for floating ones, days for
# all-day ones, and only instants are ever moved to another zone.

CALENDAR_CSV_HEADER = ["Calendar", "Account", "Title", "Start", "End", "All Day", "Time Zone", "Location",
                       "Address", "Latitude", "Longitude", "Notes", "URL", "Repeats", "RRULE", "Status",
                       "Availability", "Organizer", "Invitees", "Alerts", "Created", "Modified"]


@contract("list_calendars")
def case_list_calendars(ctx):
    cal = ctx.calendar
    s = cal.plan.scenario
    result = cal.rpc("list_calendars")
    assert "error" not in result and "empty_reason" not in result, result
    calendars = result["calendars"]
    assert [c["id"] for c in calendars] == [cb.CAL_DEFAULT, cb.CAL_HOME, cb.CAL_WORK, cb.CAL_HOLIDAYS,
                                            cb.CAL_BIRTHDAYS]  # no scheduling inbox, no reminders list
    for c in calendars:
        assert {k: c[k] for k in s.calendars[c["id"]]} == s.calendars[c["id"]], c["id"]
        assert c["event_count"] == len(cal.rpc("list_calendar_events", calendar_id=c["id"])["events"])
    assert ctx.calendar_enc.calendars == calendars


@contract("list_calendar_events")
def case_list_calendar_events(ctx):
    cal = ctx.calendar
    s = cal.plan.scenario
    result = cal.rpc("list_calendar_events")
    assert "error" not in result and "empty_reason" not in result, result
    assert result["hidden_count"] == len(s.hidden)
    events = result["events"]
    assert [e["id"] for e in events] == s.in_order()
    for e in events:
        assert {k: e[k] for k in s.events[e["id"]]} == s.events[e["id"]], e["id"]
    by_id = {e["id"]: e for e in events}
    assert by_id[cb.EV_FATHERS_DAY]["repeats"] == "Every year on the third Sunday of June, 10 times"
    assert by_id[cb.EV_CLIMB]["repeats"] == "Every week on Tuesday, until Aug 26, 2025"
    assert by_id[cb.EV_TRIP]["repeats"] is None
    # One calendar's. The app sends a number; a string reads the same.
    for calendar_id in (cb.CAL_WORK, str(cb.CAL_WORK)):
        ids = [e["id"] for e in cal.rpc("list_calendar_events", calendar_id=calendar_id)["events"]]
        assert ids == s.in_order(s.events_of(cb.CAL_WORK))
    assert cal.rpc("list_calendar_events", calendar_id=999) == {"events": [], "empty_reason": "no_records",
                                                                "hidden_count": 0}
    every = cal.rpc("list_calendar_events", include_hidden=True)
    assert {e["id"] for e in every["events"]} == set(s.events) | s.hidden and every["hidden_count"] == 0
    assert ctx.calendar_enc.calendar_events == events


@contract("export_calendar")
def case_export_calendar(ctx):
    cal = ctx.calendar
    s = cal.plan.scenario
    # Calendar files: one per calendar with events, in a folder named after the iPhone
    out = ctx.folder("calendar-ics")
    result = cal.rpc("export_calendar", output_dir=str(out), format="ics")
    folder = out / f"{cb.DEVICE_NAME} Calendar"
    assert (result["status"], result["count"], result["calendars"]) == ("success", len(s.events), 3), result
    assert same_path(result["path"], folder)
    assert sorted(Path(f).name for f in result["files"]) == ["Home.ics", "US Holidays.ics", "Work.ics"]
    assert sorted(Path(f) for f in result["files"]) == files_under(out)
    home = (folder / "Home.ics").read_bytes()
    assert home.startswith(b"BEGIN:VCALENDAR\r\nVERSION:2.0\r\n") and home.endswith(b"END:VCALENDAR\r\n")
    assert all(len(line) <= 75 for line in home.split(b"\r\n"))
    assert home.count(b"BEGIN:VEVENT") == len(s.events_of(cb.CAL_HOME))
    assert b"DTSTART;VALUE=DATE:20250704\r\nDTEND;VALUE=DATE:20250707\r\n" in home  # July 4 to 6
    assert b"DTSTART:20250401T183000\r\n" in home  # floating: no zone, no Z
    assert b"RECURRENCE-ID;TZID=America/Los_Angeles:20250708T190000\r\n" in home
    assert b"BEGIN:VTIMEZONE\r\nTZID:America/Los_Angeles\r\n" in home
    assert b"ORGANIZER" not in home and b"ATTENDEE" not in home
    again = cal.rpc("export_calendar", output_dir=str(out), format="ics")
    assert Path(again["path"]).name == f"{cb.DEVICE_NAME} Calendar (2)"
    # Save everything calls its folder something else
    named = cal.rpc("export_calendar", output_dir=str(ctx.folder("calendar-named")), format="ics", folder_name="Calendar")
    assert same_path(named["path"], ctx.tmp / "calendar-named" / "Calendar")
    # One calendar: one file
    out = ctx.folder("calendar-one")
    result = cal.rpc("export_calendar", output_dir=str(out), format="ics", calendar_id=cb.CAL_WORK)
    assert result["files"] == [str(out / "Work.ics")] and result["count"] == len(s.events_of(cb.CAL_WORK))
    assert Path(cal.rpc("export_calendar", output_dir=str(out), format="ics",
                        calendar_id=cb.CAL_WORK)["path"]).name == "Work (2).ics"
    assert cal.rpc("export_calendar", output_dir=str(out), format="ics", calendar_id=999) == \
        {"error": "That calendar isn't in this backup."}
    assert len(files_under(out)) == 2
    # A spreadsheet: days and wall-clock times as stored, instants in local time
    out = ctx.folder("calendar-csv")
    result = cal.rpc("export_calendar", output_dir=str(out), format="csv")
    assert (result["count"], [Path(f).name for f in result["files"]]) == (len(s.events), ["Calendar.csv"])
    rows = read_csv(out / "Calendar.csv")
    assert rows[0] == CALENDAR_CSV_HEADER and len(rows) - 1 == len(s.events)
    by_title = {r[2]: r for r in rows[1:]}
    assert by_title[cb.TRIP_TITLE][3:6] == ["2025-07-04", "2025-07-06", "Yes"]
    assert by_title["Call grandma"][3:5] == ["2025-04-01T18:30:00", "2025-04-01T19:00:00"]
    standup = datetime.fromisoformat(by_title[cb.STANDUP_TITLE][3])
    assert standup.utcoffset() is not None and standup == datetime.fromisoformat(s.events[cb.EV_STANDUP]["start"])
    assert "'" + cb.FORMULA_TITLE in by_title  # never a formula
    # The encrypted backup saves the same events
    out = ctx.folder("calendar-encrypted")
    assert ctx.calendar_enc.rpc("export_calendar", output_dir=str(out), format="ics")["count"] == len(s.events)
    out = ctx.folder("calendar-vcs")
    assert_error_dict(cal.rpc("export_calendar", output_dir=str(out), format="vcs"), "Unsupported format")
    assert files_under(out) == []


@contract("recover_messages")
def case_recover_messages(ctx):
    rec = ctx.runtime.recovery()
    plan = rec.plan
    result = rec.rpc("recover_messages")
    assert result["schema_support"] == {"recently_deleted": True}
    assert result["scanned"] == {"recently_deleted": len(plan.deleted), "orphaned": len(plan.orphaned)}
    recent_id, orphan_id = f"recent:{plan.deleted_chat_id}", f"orphan:{plan.orphan_handle}"
    by_id = {c["recovery_id"]: c for c in result["conversations"]}
    assert set(by_id) == set(result["messages_by_conversation"]) == {recent_id, orphan_id}

    recent = by_id[recent_id]
    assert (recent["source"], recent["chat_id"], recent["message_count"]) == ("recently_deleted", plan.deleted_chat_id, 3)
    original = next(c for c in ctx.einstein.conversations if c["chat_id"] == plan.deleted_chat_id)
    assert recent["display_name"] == original["display_name"]
    orphan = by_id[orphan_id]
    assert (orphan["source"], orphan["chat_id"], orphan["message_count"]) == ("orphaned", None, 2)

    found = result["messages_by_conversation"]
    assert sorted((msg["message_id"], msg["text"]) for msg in found[recent_id]) == plan.deleted
    assert sorted((msg["message_id"], msg["text"]) for msg in found[orphan_id]) == plan.orphaned
    for msg in found[recent_id]:
        assert msg["source"] == "recently_deleted"
        assert msg["deleted_date"].startswith(DELETED_AT.strftime("%Y-%m-%dT%H:%M"))
    for msg in found[orphan_id]:
        assert msg["source"] == "orphaned" and msg["deleted_date"] is None
    for msgs in found.values():
        dates = [msg["date"] for msg in msgs]
        assert dates == sorted(dates)

    # The normal views no longer show them
    counts = {c["chat_id"]: c["row_count"] for c in rec.conversations}
    assert counts[plan.deleted_chat_id] == plan.original_counts[plan.deleted_chat_id] - 3
    assert counts[plan.orphan_chat_id] == plan.original_counts[plan.orphan_chat_id] - 2
    visible = {msg["message_id"] for msg in rec.messages_of(plan.deleted_chat_id)}
    assert not visible & {message_id for message_id, _ in plan.deleted}

    # Nothing to recover in a backup with nothing deleted
    result = ctx.maren.rpc("recover_messages")
    assert result["conversations"] == [] and result["scanned"] == {"recently_deleted": 0, "orphaned": 0}


@contract("export_recovered_messages")
def case_export_recovered_messages(ctx):
    rec = ctx.runtime.recovery()
    plan = rec.plan
    texts = sorted(text for _, text in plan.deleted + plan.orphaned)
    exts = {"csv": ".csv", "html": ".html", "pdf_source": ".html", "txt": ".txt", "pdf": ".pdf"}
    for fmt, ext in exts.items():
        out = ctx.folder(f"recovered-{fmt}")
        result = rec.rpc("export_recovered_messages", format=fmt, output_dir=str(out))
        path = Path(result["file"])
        assert same_path(path.parent, out) and path.name == f"recovered_messages{ext}"
        assert (result["message_count"], result["conversation_count"]) == (len(texts), 2)
        assert [p.name for p in files_under(out)] == [path.name]
        if fmt == "csv":
            assert path.read_bytes().startswith(b"\xef\xbb\xbf")
            rows = read_csv(path)
            assert rows[0] == ["Conversation", "Source", "Date", "Sender", "Is From Me", "Text", "Deleted Date"]
            assert sorted(row[5] for row in rows[1:]) == texts
            assert {row[1] for row in rows[1:]} == {"Recently Deleted", "Orphaned"}
            # Dates in local time with the offset: the same moment as the engine's UTC
            dates = sorted(datetime.fromisoformat(row[2]) for row in rows[1:])
            found = rec.rpc("recover_messages")["messages_by_conversation"]
            assert dates == sorted(datetime.fromisoformat(m["date"]) for msgs in found.values() for m in msgs)
        elif ext == ".html":
            page = _record_page(path)
            assert f"{len(texts)} messages in 2 conversations" in page and "<h1>Recovered messages</h1>" in page
            assert all(html.escape(text).replace("\n", "<br>") in page for text in texts)
            assert "Recently Deleted" in page and "Left behind" in page  # the screen's words for where they were found
        elif fmt == "txt":
            text = path.read_text(encoding="utf-8-sig")
            assert text.startswith("Recovered messages\n") and all(t.splitlines()[0] in text for t in texts)
        else:
            assert path.read_bytes().startswith(PDF_MAGIC)
    # Saving again keeps the first file
    again = rec.rpc("export_recovered_messages", format="html", output_dir=str(ctx.tmp / "recovered-html"))
    assert Path(again["file"]).name == "recovered_messages (2).html"
    assert_error_dict(rec.rpc("export_recovered_messages", format="docx", output_dir=str(ctx.folder("recovered-docx"))),
                      "Unsupported format")
    # Save of what the screen shows (Charles, 2026-12-03): only the conversations a search leaves
    found = rec.rpc("recover_messages")
    first = found["conversations"][0]["recovery_id"]
    shown = rec.rpc("export_recovered_messages", format="csv", output_dir=str(ctx.folder("recovered-shown")),
                    recovery_ids=[first])
    assert (shown["conversation_count"], shown["message_count"]) == (1, len(found["messages_by_conversation"][first]))
    assert_error_dict(rec.rpc("export_recovered_messages", format="csv", output_dir=str(ctx.folder("recovered-none")),
                              recovery_ids=["recent:999999"]), "None of these conversations")


@contract("write_file")
def case_write_file(ctx):
    target = ctx.out("nested") / "deeper" / "timeline.html"  # missing folders are made
    content = '<p class="x">Ünïcödé 🥾 — "quotes" & <tags></p>\nsecond line\n'
    result = ctx.plain.call("write_file", {"path": str(target), "content": content})
    assert result == {"status": "ok", "path": str(target)}
    assert target.read_text(encoding="utf-8") == content
    # A multi-megabyte request line, like a long Timeline export
    big = ctx.out("big.txt")
    content = "0123456789abcdef\n" * 250_000
    ctx.plain.call("write_file", {"path": str(big), "content": content})
    assert big.read_text(encoding="utf-8") == content


@contract("get_aggregate_stats")
def case_get_aggregate_stats(ctx):
    engine = ctx.runtime.fresh("aggregate")
    assert engine.call("get_aggregate_stats") == {"total_devices": 0, "total_size_gb": 0.0, "total_messages": 0}
    item, einstein_dir = generated_backup(EINSTEIN)
    plan = ctx.runtime.recovery_plan()
    engine.call("open_backup", {"udid": item.udid, "backup_dir": str(einstein_dir)})
    engine.call("open_backup", {"udid": plan.udid, "backup_dir": str(plan.backup_dir)})
    result = engine.call("get_aggregate_stats")
    assert result["total_devices"] == 2
    assert result["total_messages"] == len(item.expected()["messages"]) + plan.message_rows
    assert isinstance(result["total_size_gb"], (int, float))
    m = ctx.maren
    result = m.call("get_aggregate_stats")
    assert (result["total_devices"], result["total_messages"]) == (1, len(m.expected["messages"]))


@contract("get_backup_stats")
def case_get_backup_stats(ctx):
    for engine in (ctx.maren, ctx.maren_enc):
        exp = engine.expected
        stats = engine.rpc("get_backup_stats")
        assert stats["errors"] == []
        o = stats["overview"]
        assert o["encrypted"] is engine.encrypted
        assert (o["ios_version"], o["product_type"]) == (exp["ios"], exp["product_type"])
        serial = plistlib.loads((engine.backup_dir / "Info.plist").read_bytes())["Serial Number"]
        assert serial and o["serial_number"] == serial
        assert o["total_messages"] == messages_and_rows(exp)[0] == sum(c["message_count"] for c in engine.conversations)
        assert o["total_conversations"] == len(exp["conversations"])
        assert o["total_photos"] + o["total_videos"] == o["photos_in_backup"] == len(exp["photos"])
        assert o["photos_missing_from_folder"] == 0
        assert o["total_contacts"] == len(exp["contacts"])
        # Not those in Recently Deleted, as the Timeline and Year count them
        deleted = sum(1 for n in exp["notes"] if n.get("deleted"))
        assert deleted and (o["total_notes"], o["total_deleted_notes"]) == (len(exp["notes"]) - deleted, deleted)
        assert stats["notes"]["total"] == o["total_notes"]
        assert o["total_voicemails"] == len(exp["voicemails"])
        assert o["total_web_visits"] == len(exp["browser_history"])
        messages = stats["messages"]
        assert messages["sent"] == sum(1 for msg in exp["messages"] if msg["is_from_me"] and not msg["is_reaction"])
        assert messages["sent"] + messages["received"] == o["total_messages"]
        assert messages["top_conversations"][0]["message_count"] == engine.biggest_conversation["message_count"]
        assert messages["group_conversations"] + messages["one_on_one_conversations"] == len(exp["conversations"])
    stats, calls = ctx.maren_enc.rpc("get_backup_stats"), ctx.maren_enc.expected["calls"]
    assert stats["overview"]["total_calls"] == len(calls)
    assert {k: stats["calls"][k] for k in ("outgoing", "answered", "missed", "not_answered")} == {
        "outgoing": sum(1 for c in calls if c["outgoing"]), "answered": sum(1 for c in calls if c["answered"]),
        "missed": sum(1 for c in calls if not c["outgoing"] and not c["answered"]),
        "not_answered": sum(1 for c in calls if c["outgoing"] and not c["answered"])}
    # Maren's WhatsApp, as her answer key has it (none from a library whose backupgen predates it)
    for engine in (ctx.maren, ctx.maren_enc):
        o, wa = engine.rpc("get_backup_stats")["overview"], engine.expected.get("whatsapp")
        want = (sum(c["message_count"] for c in wa["chats"]), len(wa["chats"]), "ok") if wa else (0, 0, "not_in_backup")
        assert (o["total_whatsapp_messages"], o["total_whatsapp_chats"], o["whatsapp_status"]) == want
    # WhatsApp: its own totals, apart from Messages'
    einstein_messages = messages_and_rows(ctx.einstein.expected)[0]
    for engine in (ctx.whatsapp, ctx.whatsapp_enc):
        s = engine.plan.scenario
        stats = engine.rpc("get_backup_stats")
        assert stats["errors"] == []
        o = stats["overview"]
        assert (o["total_whatsapp_messages"], o["total_whatsapp_chats"], o["whatsapp_status"]) == \
            (s.total_messages, len(s.counts), "ok")
        assert o["total_messages"] == (0 if engine.encrypted else einstein_messages)
    # Podcasts: every show, the followed ones, and the listening history, as the screen lists them
    o = ctx.maren.rpc("get_backup_stats")["overview"]
    assert (o["total_podcasts"], o["podcasts_status"]) == (0, "not_in_backup")
    for engine in (ctx.podcasts, ctx.podcasts_enc):
        s = engine.plan.scenario
        stats = engine.rpc("get_backup_stats")
        assert stats["errors"] == []
        o = stats["overview"]
        assert (o["total_podcasts"], o["total_podcasts_followed"], o["total_podcast_episodes_listened"],
                o["podcasts_status"]) == (len(s.shows), len(s.followed), len(s.listened), "ok")
        assert o["total_podcasts"] == len(engine.podcasts)
        assert o["total_podcast_episodes_listened"] == len(engine.rpc("list_podcast_episodes", listened_only=True)["episodes"])
    # Voice Memos and Calendar: Maren's as her answer key has them (none from a backupgen that predates them),
    # and the test libraries' as their screens list them
    for engine in (ctx.maren, ctx.maren_enc):
        o, memos, cal = engine.rpc("get_backup_stats")["overview"], engine.expected.get("voice_memos"), \
            engine.expected.get("calendar")
        kept = [m for m in memos or [] if not m["is_deleted"]]
        want = (len(kept), int(round(sum(m["duration_seconds"] for m in kept))), len(memos) - len(kept), "ok") \
            if memos else (0, 0, 0, "not_in_backup")
        assert (o["total_voice_memos"], o["total_voice_memo_seconds"], o["total_deleted_voice_memos"],
                o["voice_memos_status"]) == want
        assert o["total_voice_memos_with_audio"] == sum(1 for m in memos or [] if m["audio_available"])
        if cal:
            kinds = {c["id"]: c["kind"] for c in cal["calendars"]}
            mine = [e for e in cal["events"] if kinds[e["calendar_id"]] == "normal"]
            want = (len(mine), len(cal["events"]) - len(mine),
                    sum(1 for c in cal["calendars"] if c["kind"] == "normal"), len({e["calendar_id"] for e in mine}),
                    "ok")
        else:
            want = (0, 0, 0, 0, "not_in_backup")
        assert (o["total_calendar_events"], o["total_subscribed_events"], o["total_calendars"],
                o["total_calendars_with_events"], o["calendar_status"]) == want
    for engine in (ctx.voice_memos, ctx.voice_memos_enc):
        s = engine.plan.scenario
        stats = engine.rpc("get_backup_stats")
        assert stats["errors"] == []
        o = stats["overview"]
        assert (o["total_voice_memos"], o["total_voice_memo_seconds"], o["total_deleted_voice_memos"],
                o["voice_memos_status"]) == (len(s.kept), s.kept_seconds, len(s.memos) - len(s.kept), "ok")
        assert o["total_voice_memos_with_audio"] == len(s.available)
    for engine in (ctx.calendar, ctx.calendar_enc):
        s = engine.plan.scenario
        stats = engine.rpc("get_backup_stats")
        assert stats["errors"] == []
        o = stats["overview"]
        assert (o["total_calendar_events"], o["total_subscribed_events"], o["total_calendars"],
                o["total_calendars_with_events"], o["calendar_status"]) == \
            (len(s.own_events), len(s.events) - len(s.own_events), len(s.own),
             len({s.events[i]["calendar_id"] for i in s.own_events}), "ok")


@contract("get_backup_days")
def case_get_backup_days(ctx):
    m = ctx.maren
    found = m.rpc("get_backup_days")
    assert found["complete"] is True and found["years"] == sorted(set(found["years"]))
    # Every day anything can be picked out by is between the two, in a year that's listed
    days = [local_day(item["date"]) for kind in ("messages", "photos", "voicemails") for item in m.expected[kind] if item.get("date")]
    assert found["first"] <= min(days) and max(days) <= found["last"]
    assert {int(day[:4]) for day in days} <= set(found["years"])
    assert (found["years"][0], found["years"][-1]) == (int(found["first"][:4]), int(found["last"][:4]))


@contract("get_year_counts")
def case_get_year_counts(ctx):
    m = ctx.maren
    texts = [msg for msg in m.expected["messages"] if not msg["is_reaction"]]
    first = m.rpc("get_year_counts", year=2000)  # "years" and the history span cover the whole backup
    years = first["years"]
    assert (first["year"], first["days"], first["errors"]) == (2000, {}, {})
    assert years == sorted(years) and {int(local_day(msg["date"])[:4]) for msg in texts} <= set(years)
    assert first["history_start"] == min(local_day(msg["date"]) for msg in texts)
    totals = Counter()
    for year in years:
        result = m.rpc("get_year_counts", year=year)
        assert result["year"] == year and result["errors"] == {}
        for day, counts in result["days"].items():
            assert day.startswith(f"{year}-") and set(counts) <= TIMELINE_TYPES and min(counts.values()) > 0
            totals.update(counts)
    # What the Timeline lists: messages but not tapbacks, every photo, every voicemail
    assert totals["message"] == len(texts)
    assert totals["photo"] == len(m.expected["photos"])
    assert totals["voicemail"] == len(m.expected["voicemails"])
    assert totals["note"] == m.rpc("get_backup_stats")["overview"]["total_notes"] > 0
    year = years[-1]
    everyone = m.rpc("get_year_counts", year=year)["days"]
    only = m.rpc("get_year_counts", year=year, types=["photo"])["days"]
    assert only == {day: {"photo": c["photo"]} for day, c in everyone.items() if "photo" in c}
    person = m.rpc("get_year_counts", year=year, identifiers=[m.biggest_conversation["chat_identifier"]])["days"]
    assert person and all(set(c) <= PERSON_TYPES for c in person.values())
    assert all(n <= everyone[day][t] for day, c in person.items() for t, n in c.items())
    err = m.error("get_year_counts", {"udid": m.udid, "year": year, "types": ["bogus"]})
    assert "Unknown data types" in err.message
    # WhatsApp too: every dated message of every chat the WhatsApp screen lists, which the Timeline shows
    wa = ctx.whatsapp
    chats = {c["chat_id"]: c for c in wa.rpc("list_whatsapp_chats")["conversations"]}
    dated = {i: Counter(local_day(msg["date"]) for msg in wa.rpc("get_whatsapp_messages", chat_id=i, limit=1000)["messages"] if msg["date"])
             for i in chats}

    def on_year(**params):
        years = wa.rpc("get_year_counts", year=2000, types=["whatsapp"], **params)["years"]
        return Counter({day: c["whatsapp"] for y in years for day, c in wa.rpc("get_year_counts", year=y, types=["whatsapp"], **params)["days"].items()})

    assert on_year() == sum(dated.values(), Counter()) != Counter()
    assert on_year(identifiers=[chats[wb.CHAT_RILEY]["handle"]]) == dated[wb.CHAT_RILEY]


@contract("get_messages_on_day")
def case_get_messages_on_day(ctx):
    m = ctx.maren
    year = int(local_day(m.biggest_conversation["last_message_date"])[:4])
    days = m.rpc("get_year_counts", year=year, types=["message"])["days"]
    picked = sorted(days, key=lambda d: (-days[d]["message"], d))[:3] + [min(days), max(days)]
    for day in picked:
        result = m.rpc("get_messages_on_day", day=day)
        messages = [msg for c in result["conversations"] for msg in c["messages"]]
        assert all(local_day(msg["date"]) == day for msg in messages), day
        assert sum(1 for msg in messages if not msg["is_reaction"]) == days[day]["message"]
        for c in result["conversations"]:
            ids = [msg["message_id"] for msg in c["messages"]]
            assert ids and ids == sorted(ids)
    assert m.rpc("get_messages_on_day", day="1999-01-01") == {"conversations": []}


# Live-iPhone methods. No CI runner has an iPhone (or, on Linux and Windows, the
# usbmuxd service that finds one), so each must answer with a result or a clean
# error the Back up my iPhone screen understands, quickly, and leave the engine running.

@contract("backup.list_devices")
def case_backup_list_devices(ctx):
    engine = ctx.device
    try:
        result = engine.call("backup.list_devices", timeout=180)
    except SidecarError as e:
        # Linux without usbmuxd, Windows without Apple Devices: a setup step, not a crash
        assert e.message.startswith("DEVICE_SERVICE_REQUIRED: ") or "Apple Devices" in e.message, e.message
    else:
        assert isinstance(result["devices"], list)
        for device in result["devices"]:  # a developer's own iPhone may be plugged in
            assert isinstance(device["udid"], str) and device["udid"] and isinstance(device["name"], str)
            assert device["connection_type"] == "usb" and isinstance(device["trusted"], bool)
    engine.assert_alive()


@contract("backup.connected_devices")
def case_backup_connected_devices(ctx):
    # Asked every second, so it must be quick, and never an error, with or without usbmuxd.
    started = time.perf_counter()
    result = ctx.device.call("backup.connected_devices", timeout=30)
    assert time.perf_counter() - started < 10
    assert isinstance(result["service"], bool) and isinstance(result["connected"], list), result
    for device in result["connected"]:  # a developer's own iPhone may be plugged in
        assert set(device) == {"udid", "attach"}


@contract("backup.pair_device")
def case_backup_pair_device(ctx):
    engine = ctx.device
    err = engine.error("backup.pair_device", {"udid": FAKE_UDID}, timeout=90)
    # macOS: usbmuxd has no such iPhone. Linux, Windows: no usbmuxd to ask.
    assert FAKE_UDID in err.message or "not found" in err.message.lower() \
        or err.message.startswith(DEVICE_SETUP_PREFIXES), err.message
    assert "udid" in engine.error("backup.pair_device", {}).message


@contract("backup.start")
def case_backup_start(ctx):
    engine = ctx.runtime.fresh("backup-start")  # its own engine: nothing else waits on it if it hangs
    out = ctx.out("device-backup")
    started = time.perf_counter()
    err = engine.error("backup.start", {"udid": FAKE_UDID, "output_dir": str(out), "encrypted": False}, timeout=90)
    assert err.message.startswith(DEVICE_SETUP_PREFIXES), err.message
    assert time.perf_counter() - started < 90
    assert files_under(out) == []
    for note in engine.notifications:
        assert note["jsonrpc"] == "2.0" and note["method"] == "backup.progress" and "id" not in note
        params = note["params"]
        assert params["phase"] in BACKUP_PHASES and 0 <= params["percent"] <= 100
        assert all(isinstance(params[k], int) for k in ("percent", "files_done", "files_total", "bytes_done"))


@contract("backup.install_device_support")
def case_backup_install_device_support(ctx):
    if sys.platform == "win32":
        pytest.skip("On Windows this installs Apple Devices with winget and starts it, which a test must "
                    "never do. It is only checked to be registered (test_every_engine_method_has_a_contract_case).")
    started = time.perf_counter()
    err = ctx.device.error("backup.install_device_support", {}, timeout=30)
    assert "only windows" in err.message.lower(), err.message
    assert time.perf_counter() - started < 10


@contract("backup.list_older")
def case_backup_list_older(ctx):
    # A generated backup has no OpenExtract marker, so nothing may go because of it.
    for engine in (ctx.maren, ctx.maren_enc):
        assert engine.rpc("backup.list_older") == {"backups": []}


@contract("backup.check_older")
def case_backup_check_older(ctx):
    for engine in (ctx.maren, ctx.maren_enc):
        before = files_under(engine.backup_dir)
        result = engine.rpc("backup.check_older", backup_dir=str(engine.backup_dir))
        assert result["allowed"] is False and "only moves a finished backup" in result["reason"], result
        assert files_under(engine.backup_dir) == before


@contract("backup.check_trash")
def case_backup_check_trash(ctx):
    # Only looks: what the question needs, or why not. Nothing in the folder changes.
    for engine in (ctx.maren, ctx.maren_enc):
        before = files_under(engine.backup_dir)
        result = ctx.plain.call("backup.check_trash", {"backup_dir": str(engine.backup_dir)})
        assert files_under(engine.backup_dir) == before
        if sys.platform not in ("darwin", "win32"):
            assert result["allowed"] is False and "Linux" in result["reason"], result
            continue
        if not result["allowed"]:  # a Recycle Bin too small on this runner, say
            assert isinstance(result["reason"], str) and result["reason"], result
            continue
        backup = result["backup"]
        assert same_path(backup["backup_dir"], engine.backup_dir)
        assert backup["encrypted"] is engine.encrypted
        assert backup["unfinished"] is False
        assert backup["bytes"] > 0 and backup["device_name"] and backup["last_backup"]
        assert isinstance(result["others"], list) and result["more_others"] >= 0
        assert isinstance(result["stamp"], str) and result["stamp"]
    nothing = ctx.folder("not-a-backup")
    result = ctx.plain.call("backup.check_trash", {"backup_dir": str(nothing)})
    assert result["allowed"] is False and "no iPhone backup" in result["reason"], result
    assert ctx.plain.call("backup.check_trash", {})["allowed"] is False


@contract("backup.release_folder")
def case_backup_release_folder(ctx):
    # A folder no open backup is in: nothing to close.
    assert ctx.plain.call("backup.release_folder", {"backup_dir": str(ctx.folder("nothing-open"))}) == {"closed": 0}
    assert ctx.plain.call("backup.release_folder", {}) == {"closed": 0}
    # The open backup's own folder: closed, so it has to be opened again before it's read.
    e = ctx.einstein
    assert ctx.plain.call("open_backup", {"udid": e.udid, "backup_dir": str(e.backup_dir)})["status"] == "open"
    assert ctx.plain.call("backup.release_folder", {"backup_dir": str(e.backup_dir)}) == {"closed": 1}
    err = ctx.plain.error("list_conversations", {"udid": e.udid})
    assert "not open" in err.message.lower(), err.message


def test_every_engine_method_has_a_contract_case():
    served = set(engine_methods())
    missing = sorted(served - set(CONTRACT))
    stale = sorted(set(CONTRACT) - served)
    problems = []
    if missing:
        problems.append(
            f"The engine serves {missing} with no contract test. For each, add a case to CONTRACT in "
            "python/tests/test_rpc_contract.py that calls it the way the app does and checks the answer:\n\n"
            '    @contract("<method>")\n'
            "    def case_<method>(ctx):\n"
            '        result = ctx.maren.rpc("<method>", ...)  # ctx.maren: Maren\'s backup, opened\n'
            "        assert ...                               # shape, values, files written\n\n"
            "If it reads a kind of data Einstein's backup doesn't have, add an EMPTY_STATES entry too."
        )
    if stale:
        problems.append(f"CONTRACT has cases for {stale}, which the engine no longer serves. Remove them.")
    assert not problems, "\n\n".join(problems)


@pytest.mark.parametrize("method", sorted(CONTRACT))
def test_contract(method, ctx):
    CONTRACT[method](ctx)


def test_encrypted_backup_reads_like_the_plain_one(ctx):
    """The encrypted copy of Maren's backup opens with its password and reads the same as the plain one."""
    plain, enc = ctx.maren, ctx.maren_enc
    assert enc.open_result["status"] == "open" and enc.open_result["info"]["encrypted"] is True
    assert sorted(c["message_count"] for c in enc.conversations) == sorted(c["message_count"] for c in plain.conversations)
    assert sorted(n["title"] for n in enc.notes) == sorted(n["title"] for n in plain.notes)
    assert sorted(p["filename"] for p in enc.photos) == sorted(p["filename"] for p in plain.photos)
    assert all(p["file_hash"].startswith("dcim:") for p in enc.photos)
    assert len(enc.rpc("list_contacts")["contacts"]) == len(plain.rpc("list_contacts")["contacts"])
    assert sorted((v["id"], v["duration"]) for v in enc.voicemails) == sorted((v["id"], v["duration"]) for v in plain.voicemails)


# ── Empty states: Einstein has Messages and Contacts and nothing else ────────

EMPTY_STATES: dict[str, Callable[[BackupEngine, Path], None]] = {}


def empty_state(method: str):
    def register(check):
        EMPTY_STATES[method] = check
        return check
    return register


@empty_state("list_albums")
def empty_list_albums(e, out):
    assert e.rpc("list_albums")["albums"] == []


@empty_state("list_photos")
def empty_list_photos(e, out):
    result = e.rpc("list_photos", offset=0, limit=100)
    assert result["photos"] == [] and result["total"] == 0 and result.get("not_in_backup", 0) == 0


@empty_state("get_photo_thumbnail")
def empty_get_photo_thumbnail(e, out):
    assert_error_dict(e.rpc("get_photo_thumbnail", file_hash="0" * 40), "not found")


@empty_state("get_photo")
def empty_get_photo(e, out):
    assert_error_dict(e.rpc("get_photo", file_hash="0" * 40), "not found")


@empty_state("get_photo_path")
def empty_get_photo_path(e, out):
    assert_error_dict(e.rpc("get_photo_path", file_hash="0" * 40), "not found")


@empty_state("get_photo_metadata")
def empty_get_photo_metadata(e, out):
    assert_error_dict(e.rpc("get_photo_metadata", asset_uuid="00000000-0000-0000-0000-000000000000"))


@empty_state("get_attachment")
def empty_get_attachment(e, out):
    assert e.rpc("get_attachment", attachment_id=1) == {"error": "Attachment not found"}


@empty_state("list_voicemails")
def empty_list_voicemails(e, out):
    result = e.rpc("list_voicemails")
    assert result["voicemails"] == [] and result.get("empty_reason") == "not_in_backup" and "error" not in result


@empty_state("check_voicemail")
def empty_check_voicemail(e, out):
    result = e.rpc("check_voicemail")
    assert result["empty_reason"] == "not_in_backup" and "error" not in result
    assert result["lists"] == {"voicemail": 0, "spam": 0, "deleted": 0} and result["recordings"] == 0


@empty_state("check_missing")
def empty_check_missing(e, out):
    result = e.rpc("check_missing")
    assert result["voicemail"] == {"no_recording": 0, "calls": []} and "whatsapp" not in result, result
    assert all(result.get(kind, {"missing": 0})["missing"] == 0 for kind in ("messages", "photos")), result


@empty_state("get_voicemail_audio")
def empty_get_voicemail_audio(e, out):
    assert_error_dict(e.rpc("get_voicemail_audio", voicemail_id=1), "isn't in the backup")


@empty_state("list_calls")
def empty_list_calls(e, out):
    result = e.rpc("list_calls", offset=0, limit=100)
    assert result["calls"] == [] and result["total"] == 0
    # Only an unencrypted backup is told that encrypting would bring call history in
    assert result["empty_reason"] == ("not_in_backup" if e.encrypted else "requires_encryption")


@empty_state("list_notes")
def empty_list_notes(e, out):
    assert e.rpc("list_notes")["notes"] == []


@empty_state("list_browser_history")
def empty_list_browser_history(e, out):
    result = e.rpc("list_browser_history", browser="all", offset=0, limit=0)
    assert result["visits"] == [] and result["total"] == 0


@empty_state("recover_messages")
def empty_recover_messages(e, out):
    result = e.rpc("recover_messages")
    assert result["conversations"] == [] and result["messages_by_conversation"] == {}
    assert result["scanned"] == {"recently_deleted": 0, "orphaned": 0}


@empty_state("export_photos")
def empty_export_photos(e, out):
    result = e.rpc("export_photos", output_dir=str(out), options={})
    assert (result["exported"], result["errors"]) == (0, 0) and files_under(out) == []


@empty_state("export_voicemails")
def empty_export_voicemails(e, out):
    assert e.rpc("export_voicemails", output_dir=str(out)) == {"status": "success", "exported": 0}
    assert files_under(out) == []


@empty_state("export_bundle")
def empty_export_bundle(e, out):
    result = e.rpc("export_bundle", output_dir=str(out))
    path = Path(result["path"])
    assert check_bundle(path) == [] and result["errors"] == {}
    assert result["counts"]["messages"] == len(e.expected["messages"])
    types = json.loads((path / "manifest.json").read_text(encoding="utf-8"))["types"]
    for kind in ("calls", "voicemail", "photos"):
        assert types[kind]["count"] == 0 and types[kind]["empty_reason"], (kind, types[kind])
    assert types["voicemail"]["empty_reason"] == "not_in_backup"


@empty_state("export_calls")
def empty_export_calls(e, out):
    result = e.rpc("export_calls", output_dir=str(out))
    assert result["success"] is False and "no calls" in result["error"].lower() and files_under(out) == []


@empty_state("export_notes")
def empty_export_notes(e, out):
    result = e.rpc("export_notes", note_ids=[1, 2, 3], format="txt", output_dir=str(out))
    assert result["status"] == "error" and result["message"] and files_under(out) == []


@empty_state("export_browser_history")
def empty_export_browser_history(e, out):
    result = e.rpc("export_browser_history", output_dir=str(out))
    assert result["success"] is False and "no browser history" in result["error"].lower()
    assert files_under(out) == []


@empty_state("export_recovered_messages")
def empty_export_recovered_messages(e, out):
    out.mkdir()
    result = e.rpc("export_recovered_messages", format="csv", output_dir=str(out))
    assert (result["message_count"], result["conversation_count"]) == (0, 0)
    assert len(read_csv(Path(result["file"]))) == 1  # the header and nothing else


@empty_state("list_whatsapp_chats")
def empty_list_whatsapp_chats(e, out):
    assert e.rpc("list_whatsapp_chats") == {"conversations": [], "empty_reason": "not_in_backup"}


@empty_state("list_chat_media")
def empty_list_chat_media(e, out):
    # chat 1 is a Messages conversation in this backup: never read as a WhatsApp chat
    assert e.rpc("list_chat_media", source="whatsapp", chat_id=1) == {
        "items": [], "total": 0, "empty_reason": "not_in_backup"}


@empty_state("save_chat_media")
def empty_save_chat_media(e, out):
    result = e.rpc("save_chat_media", source="whatsapp", chat_id=1, output_dir=str(out), chat_name="Anyone")
    assert result == {"exported": 0, "already_there": 0, "not_in_backup": 0, "errors": 0, "folder": None}
    assert not out.exists()


@empty_state("count_chat_pictures")
def empty_count_chat_pictures(e, out):
    assert e.rpc("count_chat_pictures", whatsapp_chat_ids=[1]) == {"pictures": 0, "not_in_backup": 0, "videos": 0, "chats": 0}


@empty_state("save_chat_pictures")
def empty_save_chat_pictures(e, out):
    result = e.rpc("save_chat_pictures", whatsapp_chat_ids=[1], output_dir=str(out))
    assert result == {"exported": 0, "already_there": 0, "not_in_backup": 0, "errors": 0, "videos": 0, "chats": 0, "folder": None}
    assert not out.exists()


@empty_state("get_whatsapp_messages")
def empty_get_whatsapp_messages(e, out):
    # chat 1 is a Messages conversation in this backup: never read through here
    assert e.rpc("get_whatsapp_messages", chat_id=1, offset=0, limit=50) == {
        "messages": [], "total": 0, "next_offset": 0, "offset": 0, "limit": 50, "empty_reason": "not_in_backup"}


@empty_state("get_whatsapp_message_offset")
def empty_get_whatsapp_message_offset(e, out):
    assert e.rpc("get_whatsapp_message_offset", chat_id=1, message_id=1) == {"offset": 0, "found": False}


@empty_state("count_whatsapp_messages")
def empty_count_whatsapp_messages(e, out):
    assert e.rpc("count_whatsapp_messages", chat_ids=[1], date_from="2025-01-01T00:00:00Z") == {"counts": {"1": 0}}


@empty_state("search_whatsapp_messages")
def empty_search_whatsapp_messages(e, out):
    assert e.rpc("search_whatsapp_messages", query="the") == {"results": [], "query": "the", "empty_reason": "not_in_backup"}


@empty_state("get_whatsapp_attachment")
def empty_get_whatsapp_attachment(e, out):
    not_here = {"error": "WhatsApp is not in this backup", "empty_reason": "not_in_backup"}
    assert e.rpc("get_whatsapp_attachment", attachment_id=1) == not_here
    assert e.rpc("get_whatsapp_attachment", attachment_id=1, as_file=True) == not_here


@empty_state("export_whatsapp_chat")
def empty_export_whatsapp_chat(e, out):
    result = e.rpc("export_whatsapp_chat", chat_id=1, format="txt", output_dir=str(out))
    assert result == {"error": "WhatsApp is not in this backup", "empty_reason": "not_in_backup"}
    assert files_under(out) == []


@empty_state("export_whatsapp_chats")
def empty_export_whatsapp_chats(e, out):
    for mode in ("separate", "merged"):
        result = e.rpc("export_whatsapp_chats", chat_ids=[1], conversation_names={"1": "X"}, format="html",
                       output_dir=str(out), mode=mode)
        assert result == {"error": "WhatsApp is not in this backup", "empty_reason": "not_in_backup"}
    assert files_under(out) == []


@empty_state("export_person")
def empty_export_person(e, out):
    # WhatsApp, calls and voicemail aren't in Einstein's backup: the Messages part is still saved,
    # and the part that isn't there is named
    conv = e.biggest_conversation
    messages = [m for m in e.messages_of(conv["chat_id"]) if not m["is_reaction"]]
    out.mkdir()
    result = e.rpc("export_person", format="csv", output_dir=str(out), display_name=conv["display_name"],
                   chat_ids=[conv["chat_id"]], whatsapp_chat_ids=[conv["chat_id"]], call_ids=["vm_1", 1],
                   voicemail_ids=[1])
    assert result["counts"] == {"message": len(messages), "whatsapp": 0, "call": 0, "voicemail": 0}
    assert result["errors"] == {"whatsapp": "WhatsApp is not in this backup"}
    assert result["media"] == {"copied": 0, "not_in_backup": 0, "failed": 0} and "media_folder" not in result
    assert len(read_csv(Path(result["file"]))) - 1 == len(messages)
    assert files_under(out) == [Path(result["file"])]
    # Only what isn't there: nothing to save, and nothing written
    nothing = out / "nothing"
    result = e.rpc("export_person", format="html", output_dir=str(nothing), display_name="X",
                   whatsapp_chat_ids=[1], call_ids=["vm_1"], voicemail_ids=[1])
    assert result == {"error": "WhatsApp is not in this backup", "errors": {"whatsapp": "WhatsApp is not in this backup"}}
    assert not nothing.exists()


@empty_state("list_podcasts")
def empty_list_podcasts(e, out):
    assert e.rpc("list_podcasts") == {"podcasts": [], "empty_reason": "not_in_backup"}


@empty_state("list_podcast_episodes")
def empty_list_podcast_episodes(e, out):
    nothing = {"episodes": [], "empty_reason": "not_in_backup"}
    assert e.rpc("list_podcast_episodes") == nothing
    assert e.rpc("list_podcast_episodes", podcast_id=1, listened_only=True) == nothing


@empty_state("export_podcasts")
def empty_export_podcasts(e, out):
    for fmt in ("opml", "csv"):
        result = e.rpc("export_podcasts", output_dir=str(out), format=fmt)
        assert result == {"error": "There are no podcasts in this backup to save.", "empty_reason": "not_in_backup"}
    assert files_under(out) == []


@empty_state("list_voice_memos")
def empty_list_voice_memos(e, out):
    assert e.rpc("list_voice_memos") == {"voice_memos": [], "empty_reason": "not_in_backup"}


@empty_state("get_voice_memo_audio")
def empty_get_voice_memo_audio(e, out):
    for memo_id in (1, "1"):
        assert e.rpc("get_voice_memo_audio", memo_id=memo_id) == RECORDING_NOT_FOUND
        assert e.rpc("get_voice_memo_audio", memo_id=memo_id, as_file=True) == RECORDING_NOT_FOUND


@empty_state("get_voice_memo_transcript")
def empty_get_voice_memo_transcript(e, out):
    assert e.rpc("get_voice_memo_transcript", memo_id=1) == RECORDING_NOT_FOUND


@empty_state("export_voice_memos")
def empty_export_voice_memos(e, out):
    nothing = {"error": "There are no voice memos in this backup to save.", "empty_reason": "not_in_backup"}
    for params in ({"format": "recordings"}, {"format": "csv"}, {"format": "recordings", "memo_ids": [1]}):
        assert e.rpc("export_voice_memos", output_dir=str(out), **params) == nothing
    assert files_under(out) == []


@empty_state("list_calendars")
def empty_list_calendars(e, out):
    assert e.rpc("list_calendars") == {"calendars": [], "empty_reason": "not_in_backup"}


@empty_state("list_calendar_events")
def empty_list_calendar_events(e, out):
    nothing = {"events": [], "empty_reason": "not_in_backup"}
    assert e.rpc("list_calendar_events") == nothing
    assert e.rpc("list_calendar_events", calendar_id=1, include_hidden=True) == nothing


@empty_state("export_calendar")
def empty_export_calendar(e, out):
    nothing = {"error": "There are no calendar events in this backup to save.", "empty_reason": "not_in_backup"}
    for params in ({"format": "ics"}, {"format": "csv"}, {"format": "ics", "calendar_id": 1}):
        assert e.rpc("export_calendar", output_dir=str(out), **params) == nothing
    assert files_under(out) == []


@empty_state("get_backup_stats")
def empty_get_backup_stats(e, out):
    stats = e.rpc("get_backup_stats")
    assert stats["errors"] == []
    o = stats["overview"]
    assert o["total_messages"] == messages_and_rows(e.expected)[0] and o["total_contacts"] == len(e.expected["contacts"])
    for key in ("total_photos", "total_videos", "photos_in_backup", "total_calls", "total_notes", "total_deleted_notes", "total_voicemails",
                "total_whatsapp_messages", "total_whatsapp_chats", "total_podcasts", "total_podcasts_followed",
                "total_podcast_episodes_listened", "total_voice_memos", "total_voice_memo_seconds",
                "total_deleted_voice_memos", "total_voice_memos_with_audio", "total_deleted_voice_memos_with_audio", "total_calendar_events", "total_subscribed_events", "total_calendars",
                "total_calendars_with_events", "total_web_visits"):
        assert o[key] == 0, key
    assert o["whatsapp_status"] == "not_in_backup"
    assert o["podcasts_status"] == "not_in_backup"
    assert o["voice_memos_status"] == "not_in_backup"
    assert o["calendar_status"] == "not_in_backup"


@empty_state("get_year_counts")
def empty_get_year_counts(e, out):
    years = e.rpc("get_year_counts", year=2000)["years"]
    assert years
    for year in years:
        result = e.rpc("get_year_counts", year=year)
        assert result["errors"] == {} and result["days"]
        assert {t for counts in result["days"].values() for t in counts} == {"message"}


@pytest.mark.parametrize("method", sorted(EMPTY_STATES))
@pytest.mark.parametrize("key", [EINSTEIN, EINSTEIN_ENCRYPTED])
def test_empty_state(key, method, runtime, tmp_path):
    EMPTY_STATES[method](runtime.backup(key), tmp_path / "out")


# ── Robustness: what a bad request does to the engine ────────────────────────

def test_malformed_json_gets_a_parse_error(runtime):
    engine = runtime.engine("robust")
    for line in ('{"id": 1, "method": "ping"', "not json at all", "{'id': 1, 'method': 'ping'}"):
        reply = engine.send_raw(line)
        assert reply["id"] is None and "result" not in reply, reply
        assert reply["error"]["code"] == -32700 and reply["error"]["message"].startswith("Parse error")
    # A blank line gets no reply at all: the next reply is the ping's
    reply = engine.send_raw("\n" + json.dumps({"id": "after-blank", "method": "ping"}))
    assert reply["id"] == "after-blank" and reply["result"]["status"] == "ok"
    engine.assert_alive()


def test_unknown_method_gets_method_not_found(runtime):
    engine = runtime.engine("robust")
    reply = engine.send_raw(json.dumps({"jsonrpc": "2.0", "id": "u-1", "method": "no_such_method", "params": {}}))
    assert reply["id"] == "u-1" and reply["error"]["code"] == -32601
    assert "no_such_method" in reply["error"]["message"]
    reply = engine.send_raw(json.dumps({"jsonrpc": "2.0", "id": "u-2", "params": {}}))  # no method at all
    assert reply["id"] == "u-2" and reply["error"]["code"] == -32601
    engine.assert_alive()


@pytest.mark.parametrize("method, params, missing", [
    ("open_backup", {}, "udid"),
    ("get_messages", {"udid": FAKE_UDID}, "chat_id"),
    ("get_whatsapp_messages", {"udid": FAKE_UDID}, "chat_id"),
    ("get_attachment", {"udid": FAKE_UDID}, "attachment_id"),
    ("get_whatsapp_attachment", {"udid": FAKE_UDID}, "attachment_id"),
    ("get_voice_memo_audio", {"udid": FAKE_UDID}, "memo_id"),
    ("get_voice_memo_transcript", {"udid": FAKE_UDID}, "memo_id"),
    ("write_file", {"path": "never-written.txt"}, "content"),
    ("get_backup_size", {}, "backup_dir"),
    ("backup.pair_device", {}, "udid"),
    ("backup.start", {"udid": FAKE_UDID}, "output_dir"),
], ids=lambda v: v if isinstance(v, str) else None)
def test_missing_required_param_gets_an_error(runtime, method, params, missing):
    engine = runtime.engine("robust")
    err = engine.error(method, params)  # also checks the engine still answers ping
    assert err.code == -32000 and missing in err.message, err.message


def _unopened_params(tmp_path: Path) -> dict:
    """Every parameter a method that needs an open backup reads before it looks the backup up."""
    return {
        "udid": "00000000-NOT-OPENED-0000", "chat_id": 1, "chat_ids": [1], "message_id": 1,
        "attachment_id": 1, "query": "hello", "file_hash": "0" * 40, "asset_uuid": "X",
        "voicemail_id": 1, "memo_id": 1, "note_ids": [1], "year": 2025, "day": "2025-01-01", "format": "txt",
        "output_dir": str(tmp_path / "never-written"), "offset": 0, "limit": 10,
    }


@pytest.mark.parametrize("method", methods_needing_an_open_backup())
def test_backup_that_is_not_open_gets_a_clean_error(runtime, method, tmp_path):
    engine = runtime.engine("robust")
    err = engine.error(method, _unopened_params(tmp_path))
    assert err.code == -32000
    assert "Backup not open: 00000000-NOT-OPENED-0000" in err.message, (
        f"{method}: {err.message!r}. If that names a parameter, add it to _unopened_params.")
    assert not (tmp_path / "never-written").exists()


@pytest.mark.parametrize("request_id", ["abc", "ünïcødé-🔑", "", "42", 0, -7, 2 ** 53 - 1], ids=repr)
def test_request_id_is_echoed_exactly(runtime, request_id):
    engine = runtime.engine("robust")
    reply = engine.send_raw(json.dumps({"jsonrpc": "2.0", "id": request_id, "method": "ping", "params": {}}))
    assert reply["id"] == request_id and type(reply["id"]) is type(request_id), reply
    assert reply["result"]["status"] == "ok"


def test_every_response_has_its_id_and_one_of_result_or_error(runtime):
    engine = runtime.engine("robust")
    requests = [("ping", {}), ("no_such_method", {}), ("list_conversations", {"udid": FAKE_UDID}),
                ("get_aggregate_stats", {}), ("get_messages", {})]
    for n, (method, params) in enumerate(requests, start=1000):
        reply = engine.send_raw(json.dumps({"jsonrpc": "2.0", "id": n, "method": method, "params": params}))
        assert reply["id"] == n and ("result" in reply) != ("error" in reply), reply
        if "error" in reply:
            assert isinstance(reply["error"]["code"], int) and isinstance(reply["error"]["message"], str)


@pytest.mark.parametrize("params", [None, [], "udid", 7], ids=repr)
def test_params_that_are_not_an_object_get_an_error(runtime, params):
    engine = runtime.engine("robust")
    reply = engine.send_raw(json.dumps({"jsonrpc": "2.0", "id": 9, "method": "list_conversations", "params": params}))
    assert reply["id"] == 9 and isinstance(reply["error"]["code"], int), reply
    engine.assert_alive()


@pytest.mark.parametrize("line", ['[{"jsonrpc": "2.0", "id": 1, "method": "ping"}]', '"ping"', "42", "null"],
                         ids=["batch", "string", "number", "null"])
def test_valid_json_that_is_not_an_object_gets_an_error(runtime, line):
    engine = runtime.fresh("not-an-object")
    try:
        reply = engine.send_raw(line, timeout=30)
    except ProtocolError as e:
        pytest.fail(f"the engine exited instead of answering: {e}")
    assert reply["id"] is None and reply["error"]["code"] == -32600, reply
    engine.assert_alive()


def test_method_that_is_not_a_string_gets_method_not_found(runtime):
    engine = runtime.fresh("method-not-a-string")
    for n, method in enumerate([["ping"], {"name": "ping"}, 42, True]):
        try:
            reply = engine.send_raw(json.dumps({"jsonrpc": "2.0", "id": n, "method": method, "params": {}}), timeout=30)
        except ProtocolError as e:
            pytest.fail(f"the engine exited on method {method!r}: {e}")
        assert reply["id"] == n and reply["error"]["code"] == -32601, reply
    engine.assert_alive()


def test_raw_utf8_request_like_electron(runtime, tmp_path, monkeypatch):
    """Electron sends JSON.stringify output, which leaves non-ASCII text as raw UTF-8 bytes.

    SidecarClient uses Python's json.dumps, which escapes it as \\uXXXX, so the
    cases above never send raw UTF-8. This test does, with Electron's environment:
    no PYTHONUTF8 or PYTHONIOENCODING.
    """
    monkeypatch.delenv("PYTHONUTF8", raising=False)
    monkeypatch.delenv("PYTHONIOENCODING", raising=False)
    engine = runtime.fresh("utf8")
    target = tmp_path / "Łódź café 🥾" / "naïve.txt"
    content = "Łódź, Zürich, São Paulo, Ōsaka, 東京, 🥾\n"
    request = {"jsonrpc": "2.0", "id": "utf8", "method": "write_file", "params": {"path": str(target), "content": content}}
    try:
        reply = engine.send_raw(json.dumps(request, ensure_ascii=False), timeout=30)
    except ProtocolError as e:
        pytest.fail(f"the engine exited on a UTF-8 request: {e}")
    assert reply.get("result") == {"status": "ok", "path": str(target)}, reply
    assert target.read_text(encoding="utf-8") == content
    engine.assert_alive()


def test_whatsapp_reads_send_no_raw_bytes(runtime):
    """Every WhatsApp read, over the whole test backup, leaves no "[RPC ERROR]" in the engine's log.

    The engine turns raw bytes in a result into text and only logs it, so a
    ZMETADATA or ZRECEIPTINFO blob leaking out would pass every shape check.
    """
    wa = runtime.whatsapp()
    for chat in wa.rpc("list_whatsapp_chats")["conversations"]:
        page = wa.rpc("get_whatsapp_messages", chat_id=chat["chat_id"], offset=0, limit=500)
        for m in page["messages"]:
            for a in m["attachments"]:
                wa.rpc("get_whatsapp_attachment", attachment_id=a["attachment_id"], thumbnail=bool(a["thumbnail_path"]))
        wa.rpc("search_whatsapp_messages", query="e", chat_id=chat["chat_id"])
    wa.rpc("get_backup_stats")
    log = Path(wa.client._tmp.name) / "python_log.txt"
    errors = [line for line in log.read_text(encoding="utf-8").splitlines() if "[RPC ERROR]" in line] if log.exists() else []
    assert not errors, errors[:5]


def test_podcast_reads_send_no_raw_bytes(runtime):
    """Every Podcasts read, over the whole test backup, leaves no "[RPC ERROR]" in the engine's log.

    One episode title is stored as a BLOB, as some libraries do: it must come
    back as text, and the engine would only log raw bytes, not fail.
    """
    pod = runtime.podcasts()
    for show in pod.rpc("list_podcasts")["podcasts"]:
        pod.rpc("list_podcast_episodes", podcast_id=show["id"])
    pod.rpc("list_podcast_episodes", listened_only=True)
    pod.rpc("get_backup_stats")
    log = Path(pod.client._tmp.name) / "python_log.txt"
    errors = [line for line in log.read_text(encoding="utf-8").splitlines() if "[RPC ERROR]" in line] if log.exists() else []
    assert not errors, errors[:5]


def test_voice_memo_reads_send_no_raw_bytes(runtime):
    """Every Voice Memos read, over the whole test library, leaves no "[RPC ERROR]" in the engine's log.

    One title is stored as a BLOB: it must come back as text, and the engine
    would only log raw bytes, not fail.
    """
    vm = runtime.voice_memos()
    for memo in vm.rpc("list_voice_memos")["voice_memos"]:
        vm.rpc("get_voice_memo_audio", memo_id=memo["id"])
        vm.rpc("get_voice_memo_transcript", memo_id=memo["id"])
    vm.rpc("get_backup_stats")
    log = Path(vm.client._tmp.name) / "python_log.txt"
    errors = [line for line in log.read_text(encoding="utf-8").splitlines() if "[RPC ERROR]" in line] if log.exists() else []
    assert not errors, errors[:5]


def test_calendar_reads_send_no_raw_bytes(runtime):
    """Every Calendar read, over the whole test database, leaves no "[RPC ERROR]" in the engine's log.

    One event's title is stored as a BLOB: it must come back as text.
    """
    cal = runtime.calendar()
    for calendar in cal.rpc("list_calendars")["calendars"]:
        cal.rpc("list_calendar_events", calendar_id=calendar["id"])
    cal.rpc("list_calendar_events", include_hidden=True)
    cal.rpc("get_backup_stats")
    log = Path(cal.client._tmp.name) / "python_log.txt"
    errors = [line for line in log.read_text(encoding="utf-8").splitlines() if "[RPC ERROR]" in line] if log.exists() else []
    assert not errors, errors[:5]


# ── Speed ────────────────────────────────────────────────────────────────────

def test_performance_budgets(runtime, record_property, capsys):
    item, backup_dir = generated_backup(MAREN)
    engine = runtime.fresh("perf")
    timings = {"engine_start": engine.start_seconds}

    def timed(name, method, **params):
        started = time.perf_counter()
        result = engine.call(method, params)
        timings[name] = time.perf_counter() - started
        return result

    udid = item.udid
    assert timed("open_backup", "open_backup", udid=udid, backup_dir=str(backup_dir))["status"] == "open"
    conversations = timed("list_conversations", "list_conversations", udid=udid)["conversations"]
    biggest = max(conversations, key=lambda c: c["message_count"])
    assert timed("get_messages", "get_messages", udid=udid, chat_id=biggest["chat_id"], offset=0, limit=50)["messages"]
    attachment = next(
        a for c in conversations
        for msg in engine.call("get_messages", {"udid": udid, "chat_id": c["chat_id"], "offset": 0, "limit": 10_000})["messages"]
        for a in msg["attachments"]
    )
    assert "data" in timed("get_attachment_thumb", "get_attachment", udid=udid,
                           attachment_id=attachment["attachment_id"], thumbnail=True)
    photos = timed("list_photos", "list_photos", udid=udid, offset=0, limit=100)["photos"]
    assert "data" in timed("get_photo_thumbnail", "get_photo_thumbnail", udid=udid, file_hash=photos[0]["file_hash"], size=200)
    assert timed("search_messages", "search_messages", udid=udid, query="the")["results"]
    assert timed("get_backup_stats", "get_backup_stats", udid=udid)["errors"] == []
    year = int(item.expected()["backup_date"][:4])
    assert timed("get_year_counts", "get_year_counts", udid=udid, year=year)["days"]

    lines = [f"engine timings on {MAREN} ({sys.platform}), seconds:"]
    for name, budget in PERF_BUDGETS.items():
        record_property(f"seconds_{name}", round(timings[name], 4))
        lines.append(f"  {name:<22}{timings[name]:8.3f}   budget {budget:5.1f}")
    with capsys.disabled():
        print("\n" + "\n".join(lines))
    assert set(timings) == set(PERF_BUDGETS)
    over = {name: round(timings[name], 3) for name, budget in PERF_BUDGETS.items() if timings[name] > budget}
    assert not over, f"over budget (seconds): {over}; budgets: {PERF_BUDGETS}"


# ── Last: stdout stayed pure JSON-RPC ────────────────────────────────────────

def test_stdout_stayed_pure_json(runtime):
    """Every engine this run started wrote only JSON-RPC to stdout (libraries' prints go to stderr).

    SidecarClient also fails the call that sees a stray line; this catches any left after the last call.
    Run last: it's the last test in the file.
    """
    problems = {e.name: e.protocol_errors for e in runtime.live_engines() if e.protocol_errors}
    assert not problems, f"non-JSON lines or stray ids on stdout: {problems}"
    for engine in runtime.live_engines():
        for note in engine.notifications:
            assert note.get("jsonrpc") == "2.0" and note.get("method") in ("backup.progress", "export.progress"), note
            if note["method"] == "export.progress":
                params = note["params"]
                shape = {"kind", "done", "total", "failed"}
                if params.get("kind") in ("messages", "whatsapp"):
                    shape |= {"phase", "chat", "chats", "percent"}
                    assert params["phase"] in ("reading", "saving") and 0 <= params["percent"] <= 100, note
                    assert 1 <= params["chat"] <= params["chats"], note
                assert set(params) == shape, note
                assert 0 <= params["failed"] <= params["done"] <= params["total"], note
