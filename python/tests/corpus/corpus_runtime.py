"""Per-item test context: one sidecar per backup, opened once, results cached for the session."""

from __future__ import annotations

import os
import plistlib
from functools import cached_property
from pathlib import Path
from typing import Optional

import pytest

from corpus.facts import ExtractedData
from corpus.manifest import Item, load_manifest
from corpus.synthetic import SyntheticItem, ensure_generated, load_synthetic, mark_used, persona_available
from raw_backup import RawBackup
from sidecar_client import SidecarClient, SidecarError

PAGE = 500


def require_fetched() -> bool:
    """When set, a missing item fails the run instead of being skipped (used by the weekly job)."""
    return os.environ.get("OPENEXTRACT_CORPUS_REQUIRE") == "1"


def all_items() -> dict:
    """Downloaded items (corpus/manifest.json) and generated ones (corpus/synthetic.json)."""
    return {**load_manifest(), **load_synthetic()}


def selected_keys(items: dict) -> list[str]:
    """Items named in $OPENEXTRACT_CORPUS_ITEMS, or else every fetched item plus the 'pr'-tier synthetic ones."""
    raw = os.environ.get("OPENEXTRACT_CORPUS_ITEMS", "").strip()
    if not raw:
        return [
            key for key, item in items.items()
            if (isinstance(item, SyntheticItem) and "pr" in item.tiers and persona_available(item.persona))
            or (isinstance(item, Item) and item.backup_dir() is not None)
        ]
    keys = [k.strip() for k in raw.split(",") if k.strip()]
    unknown = [k for k in keys if k not in items]
    if unknown:
        raise pytest.UsageError(f"OPENEXTRACT_CORPUS_ITEMS names unknown items: {unknown}")
    return keys


class ItemContext:
    """Everything the tests need for one corpus item. Built lazily and shared across tests."""

    def __init__(self, item: Item, backup_dir: Path):
        self.item = item
        self.backup_dir = backup_dir
        with open(backup_dir / "Info.plist", "rb") as f:
            info = plistlib.load(f)
        self.udid = item.udid or info.get("Unique Identifier") or backup_dir.name
        self.client = SidecarClient()
        self.open_result: Optional[dict] = None
        try:
            self.client.start()
            if not item.encrypted or item.password:
                self.open_result = self.client.call(
                    "open_backup", {"udid": self.udid, "password": item.password, "backup_dir": str(backup_dir)}
                )
        except Exception:
            self.client.close()  # don't leave the sidecar running
            raise

    def close(self) -> None:
        self.client.close()
        if "raw" in self.__dict__:
            self.raw.close()

    # ── helpers ──────────────────────────────────────────────────────────────

    @property
    def is_open(self) -> bool:
        return bool(self.open_result) and self.open_result.get("status") == "open"

    def require_open(self) -> None:
        if not self.is_open:
            pytest.skip(f"{self.item.key}: backup can't be opened (encrypted, password not published)")

    def rpc(self, method: str, **params):
        return self.client.call(method, {"udid": self.udid, **params})

    @cached_property
    def raw(self) -> RawBackup:
        self.require_open()
        return RawBackup(self.backup_dir, self.item.password)

    @cached_property
    def backup_date(self):
        return self.item.backup_date()

    # ── extracted data, fully paged ──────────────────────────────────────────

    @cached_property
    def conversations_result(self) -> dict:
        return self.rpc("list_conversations")

    @cached_property
    def conversations(self) -> list[dict]:
        return self.conversations_result.get("conversations", [])

    @cached_property
    def message_pages(self) -> dict[int, dict]:
        """chat_id → {"messages": [...], "total": rows, "message_total": messages} with every page fetched."""
        out = {}
        for conversation in self.conversations:
            chat_id = conversation["chat_id"]
            messages, offset, total, message_total = [], 0, 0, 0
            while True:
                page = self.rpc("get_messages", chat_id=chat_id, offset=offset, limit=PAGE)
                messages.extend({**m, "chat_id": chat_id} for m in page.get("messages", []))
                total, message_total = page.get("total", 0), page.get("message_total", 0)
                next_offset = page.get("next_offset", offset + PAGE)
                if next_offset >= total or next_offset <= offset:
                    break
                offset = next_offset
            out[chat_id] = {"messages": messages, "total": total, "message_total": message_total}
        return out

    @cached_property
    def messages(self) -> list[dict]:
        return [m for page in self.message_pages.values() for m in page["messages"]]

    # WhatsApp: kept apart from the Messages properties above. Its chat and
    # message ids overlap with sms.db's, and every check on ``messages`` assumes
    # sms rows.

    @cached_property
    def whatsapp_result(self) -> dict:
        return self.rpc("list_whatsapp_chats")

    @cached_property
    def whatsapp_chats(self) -> list[dict]:
        return self.whatsapp_result.get("conversations", [])

    @cached_property
    def whatsapp_pages(self) -> dict[int, dict]:
        """chat_id → {"messages": [...] in arrival order, "total": n, "error": str|None}, every page fetched."""
        out = {}
        for chat in self.whatsapp_chats:
            chat_id = chat["chat_id"]
            pages, offset, total, error = [], 0, 0, None
            while True:
                page = self.rpc("get_whatsapp_messages", chat_id=chat_id, offset=offset, limit=PAGE)
                error = error or page.get("error")
                pages.append([{**m, "chat_id": chat_id} for m in page.get("messages", [])])
                total = page.get("total", 0)
                next_offset = page.get("next_offset", offset + PAGE)
                if next_offset >= total or next_offset <= offset:
                    break
                offset = next_offset
            # Each page is the next-older batch, in arrival order within itself.
            out[chat_id] = {"messages": [m for p in reversed(pages) for m in p], "total": total, "error": error}
        return out

    @cached_property
    def whatsapp_messages(self) -> list[dict]:
        return [m for page in self.whatsapp_pages.values() for m in page["messages"]]

    # Podcasts: the shows in MTLibrary.sqlite and every episode row, unpaged
    # (the engine returns them in one answer, newest published first).

    @cached_property
    def podcasts_result(self) -> dict:
        return self.rpc("list_podcasts")

    @cached_property
    def podcasts(self) -> list[dict]:
        return self.podcasts_result.get("podcasts", [])

    @cached_property
    def podcast_episodes_result(self) -> dict:
        return self.rpc("list_podcast_episodes")

    # Voice Memos and Calendar: each list in one answer, as the screens ask for it.

    @cached_property
    def voice_memos_result(self) -> dict:
        return self.rpc("list_voice_memos")

    @cached_property
    def calendars_result(self) -> dict:
        return self.rpc("list_calendars")

    @cached_property
    def calendar_events_result(self) -> dict:
        return self.rpc("list_calendar_events")

    def _paged(self, method: str, key: str, **params) -> dict:
        items, offset = [], 0
        while True:
            page = self.rpc(method, offset=offset, limit=PAGE, **params)
            batch = page.get(key, [])
            items.extend(batch)
            total = page.get("total")
            offset += PAGE
            # Page by `total`, not by empty pages: list_photos leaves out assets it
            # can't address, so a page can be empty with more photos after it.
            done = offset >= total if total is not None else not batch
            if done:
                return {**page, key: items, "total": len(items) if total is None else total}

    @cached_property
    def calls_result(self) -> dict:
        return self._paged("list_calls", "calls")

    @cached_property
    def photos_result(self) -> dict:
        return self._paged("list_photos", "photos")

    @cached_property
    def albums_result(self) -> dict:
        return self.rpc("list_albums")

    def photos_in_album(self, album_id: str) -> dict:
        return self._paged("list_photos", "photos", album_id=album_id)

    @cached_property
    def contacts(self) -> list[dict]:
        return self.rpc("list_contacts").get("contacts", [])

    @cached_property
    def notes_result(self) -> dict:
        return self.rpc("list_notes")

    @cached_property
    def voicemails_result(self) -> dict:
        return self.rpc("list_voicemails")

    @cached_property
    def browser_result(self) -> dict:
        return self.rpc("list_browser_history", browser="all", offset=0, limit=0)

    @cached_property
    def stats(self) -> dict:
        return self.rpc("get_backup_stats")

    def result_or_empty(self, name: str) -> dict:
        """A cached result, or {} if the RPC failed (test_no_extractor_errors reports the failure)."""
        try:
            return getattr(self, name)
        except SidecarError:
            return {}

    @cached_property
    def _extracted(self) -> ExtractedData:
        data, errors = {}, {}
        sources = {
            "messages": lambda: self.messages,
            "calls": lambda: self.calls_result.get("calls", []),
            "notes": lambda: self.notes_result.get("notes", []),
            "visits": lambda: self.browser_result.get("visits", []),
            "photos": lambda: self.photos_result.get("photos", []),
            "albums": lambda: self.albums_result.get("albums", []),
            "whatsapp_messages": lambda: self.whatsapp_messages,
        }
        for name, fetch in sources.items():
            try:
                data[name] = fetch()
            except SidecarError as e:
                data[name], errors[name] = [], str(e)
        return ExtractedData(**data, errors=errors)

    def extracted_data(self) -> ExtractedData:
        return self._extracted


class CorpusRuntime:
    def __init__(self):
        self.items = all_items()
        self._contexts: dict[str, ItemContext] = {}
        # Items whose sidecar wouldn't start or open the backup: fail their other tests
        # at once instead of starting (and decrypting) again for every test.
        self._failures: dict[str, str] = {}

    def context(self, key: str) -> ItemContext:
        if key in self._failures:
            pytest.fail(f"{key}: setup failed earlier in this run: {self._failures[key]}")
        if key not in self._contexts:
            item = self.items[key]
            if isinstance(item, SyntheticItem):
                backup_dir = ensure_generated(item)
                message = (f"{key} can't be generated: ios-backup-core's backupgen (with persona "
                           f"'{item.persona}') wasn't found; set OPENEXTRACT_IOS_BACKUP_CORE")
            else:
                backup_dir = item.backup_dir()
                message = f"{key} is not fetched; run: python -m corpus.fetch fetch {key}"
            if backup_dir is None:
                if require_fetched():
                    pytest.fail(message)
                pytest.skip(message)
            try:
                self._contexts[key] = ItemContext(item, backup_dir)
            except Exception as e:
                self._failures[key] = f"{type(e).__name__}: {e}"
                raise
        ctx = self._contexts[key]
        if isinstance(ctx.item, SyntheticItem):
            mark_used(ctx.backup_dir.parent)  # still in use, so other runs' pruning leaves it alone
        return ctx

    def close(self) -> None:
        for ctx in self._contexts.values():
            ctx.close()
        self._contexts.clear()
