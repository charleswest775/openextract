"""
Voicemail adapter.

Delegates ``list_voicemails`` to ``ios_backup_core.extractors.voicemail.VoicemailExtractor``.
Wraps ``get_audio_path`` (path-only) into ``get_audio`` returning base64 — the
shape openextract's ``get_voicemail_audio`` RPC has historically returned.
Keeps openextract's own save: a folder with a page to play them on, a CSV and the audio.
"""

import base64
import csv
import os
import re
from typing import Optional

from ios_backup_core.db import connect_readonly, get_database
from ios_backup_core.extractors.voicemail import (
    VoicemailExtractor as _CoreVoicemailExtractor,
)

from export_progress import ExportProgress, ProgressCallback
from local_dates import csv_date, local_datetime
from record_document import file_base, unused_path, wanted_ids
from save_files import SaveStopped, make_folder, new_page, saving_into
from voicemail_audio import ORIGINALS_FOLDER, RecordingSaver
from voicemail_page import SavedVoicemail, page_html


class VoicemailExtractor:
    """Adapter wrapping the ios-backup-core VoicemailExtractor."""

    # The time zone saves show dates in; None is this computer's, as the app
    # and the other saves use (local_dates.py). Tests set a fixed one.
    local_tz = None

    def __init__(self):
        self._inner = _CoreVoicemailExtractor()

    def list_voicemails(self, backup, contacts: dict, include_deleted: bool = False) -> dict:
        """The library's list, each voicemail with ``has_recording``: whether the backup has its
        audio, so the screen can say so in the list rather than once someone presses play."""
        result = self._inner.list_voicemails(backup, contacts, include_deleted=include_deleted)
        if result.get("voicemails"):
            try:
                paths = {e["path"] for e in backup.list_files(domain="HomeDomain", path_like="Library/Voicemail/%.amr")}
            except Exception:
                return result  # not known: the screen then says so only when one is played
            for vm in result["voicemails"]:
                vm["has_recording"] = _recording_path(vm["id"]) in paths
        return result

    def get_audio(self, backup, voicemail_id) -> dict:
        """Extract voicemail audio file as base64 (RPC ``get_voicemail_audio``)."""
        file_path = self._inner.get_audio_path(backup, voicemail_id)

        if not file_path or not os.path.exists(file_path):
            return {"error": "This voicemail's audio isn't in the backup."}

        try:
            with open(file_path, "rb") as f:
                data = base64.b64encode(f.read()).decode("ascii")

            return {
                "data": data,
                "mime_type": "audio/amr",
                "voicemail_id": voicemail_id,
                "file_path": file_path,
            }
        except Exception as e:
            return {"error": f"Failed to read voicemail: {e}"}

    # ── openextract-only: how the backup keeps voicemail, as counts ─────────

    def check_voicemail(self, backup, leftovers: bool = False) -> dict:
        """How the backup keeps its voicemail, as counts only, for the activity log and a
        problem report about Voicemail (RPC ``check_voicemail``).

        OE-342/343: an iPhone listed more deleted voicemails than a backup gave, and
        nothing in the report could tell whether the backup left voicemails out or
        kept them without their recordings. These counts tell:

        - ``lists``: how many are in Voicemail, Spam and Deleted, as the screen lists them.
        - ``no_recording``: of those, by list, how many have no recording in the backup.
        - ``recordings``: the recordings (.amr) the backup holds, listed or not.
        - ``stores``: the voicemail.db files: the main one and any in a folder of its own.
          ``unlisted_stores``: of those, ones the list doesn't read (a folder without the
          "A-" of a line's own store).
        - ``deleted_table``: rows of voicemail.db's own ``deleted`` table, which aren't listed.
        - ``recording_only``, with ``leftovers``: the recordings with no row in voicemail.db
          (OE-389), which the list shows in Deleted, so ``lists`` counts them there too.
          ``recording_only_named`` is how many of them the ``deleted`` table says who and when
          for. Finding them reads each one, so this isn't asked while a backup opens.
        - ``other_files``: other files in the voicemail folder, by extension (".plist": 2).

        No names, numbers, dates or ids. A backup without voicemail gives its
        ``empty_reason`` and the counts at nought.
        """
        result = self._inner.voicemail_rows(backup)
        if "error" in result:
            return {"error": result["error"]}

        lists = {name: 0 for name in _LIST_NAMES}
        no_recording = {name: 0 for name in _LIST_NAMES}
        try:
            paths = {e["path"] for e in backup.list_files(domain="HomeDomain", path_like="Library/Voicemail/%")}
        except Exception:
            paths = set()
        for row in result.get("rows", []):
            folder = row["folder"] if row["folder"] in lists else "voicemail"
            lists[folder] += 1
            if _recording_path(row["id"]) not in paths:
                no_recording[folder] += 1

        stores, unlisted, other = [], 0, {}
        recordings = 0
        for path in paths:
            name = path.rsplit("/", 1)[-1]
            store = _STORE.match(path)
            if store:
                stores.append(path)
                if store.group(1) and not store.group(1).startswith("A-"):
                    unlisted += 1
            elif name.endswith(".amr"):
                recordings += 1
            elif not (name.endswith(".transcript") or _STORE_PART.match(path)):
                ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
                key = f".{ext}" if _EXTENSION.match(ext) else "other"
                other[key] = other.get(key, 0) + 1

        counts = {
            "lists": lists,
            "no_recording": no_recording,
            "recordings": recordings,
            "stores": len(stores),
            "unlisted_stores": unlisted,
            "deleted_table": _deleted_table_rows(backup, stores),
            "other_files": dict(sorted(other.items(), key=lambda kv: (-kv[1], kv[0]))[:_MAX_OTHER_KINDS]),
        }
        if "empty_reason" in result:
            counts["empty_reason"] = result["empty_reason"]
        elif leftovers:
            left = self._inner.recordings_without_a_row(backup)
            lists["deleted"] += len(left)
            counts["recording_only"] = len(left)
            counts["recording_only_named"] = sum(1 for row in left if row["date"])
        return counts

    # ── openextract-only: bulk export to disk (a folder with a page, a list and the audio) ──

    def export_voicemails(self, backup, contacts: dict, output_dir: str, voicemail_ids=None,
                          on_progress: Optional[ProgressCallback] = None,
                          folder_name: Optional[str] = None) -> dict:
        """Every voicemail, spam and deleted ones too, in one new folder in ``output_dir``:

          Voicemails/
            Voicemails.html   the page to open: each voicemail with a player (voicemail_page.py)
            Voicemails.csv    the same list as a spreadsheet
            MP3/              every recording, one flat folder
            Original AMR/     the iPhone's own file of each, under the same name

        Spam and deleted ones aren't in folders of their own: they had one beside the MP3s and
        another beside the originals, and which held what was hard to follow (Charles, 2026-12-31).
        Their file names end in "(spam)" or "(deleted)", and the page and the list say it too.

        With ``voicemail_ids``, just those: what the screen shows (one list, a search), or the ones
        picked. Ids are compared as text, as the app holds them. When all of them are spam or deleted
        the folder and its page are "Spam voicemails" or "Deleted voicemails".

        Everything is newest first, with those of no known date last. The CSV names the caller
        twice: Contact is their address-book name (the number when they aren't in it), Phone
        Number is always the number, so a saved contact's number isn't lost. Spam is True for
        every voicemail marked spam, including one that was then deleted (its List is Deleted).
        Dates are in the computer's time zone, as message saves are: the CSV's as ISO 8601 with
        the offset, the audio file names by the local day and time, so a voicemail left in the
        evening isn't filed under the next day. Audio File says which file is whose, from the
        folder the CSV is in.

        Each save makes a folder of its own ("Voicemails (2)"), so nothing already there is touched.
        ``folder_name`` calls it something else: Save everything's folder for this kind.

        Returns ``path``, that folder, and ``file``, its page. ``exported`` counts the voicemails
        in the list, recording or not. ``lists`` says how many of them are in each list (Voicemail,
        Spam, Deleted), and ``no_recording`` how many had no recording in the backup, so only their
        line in the list was saved. The app says so after the save and in its activity log
        (OE-342/343: "Saved N voicemails" didn't say whether each one's audio came too).
        ``not_converted`` is how many recordings couldn't be made into an MP3, so only the
        original was saved.

        ``on_progress`` hears how many are done (export_progress.py). Each report also starts the
        app's 5-minute limit over: making an MP3 of each of thousands can take longer than that.
        """
        voicemails_data = self.list_voicemails(backup, contacts, include_deleted=True)
        if "error" in voicemails_data:
            return voicemails_data

        voicemails = voicemails_data.get("voicemails", [])
        wanted = wanted_ids(voicemail_ids)
        if wanted is not None:
            voicemails = [vm for vm in voicemails if str(vm.get("id")) in wanted]
            if not voicemails:
                return {"error": "None of these voicemails are in the backup now."}
        if not voicemails:
            return {"status": "success", "exported": 0}

        voicemails = sorted(voicemails, key=self._moment, reverse=True)
        lists = {name: 0 for name in _LIST_NAMES}
        for vm in voicemails:
            folder = vm.get("folder", "voicemail")
            lists[folder] = lists.get(folder, 0) + 1
        title = next((f"{_LIST_NAMES[name]} voicemails" for name in ("spam", "deleted")
                      if lists[name] == len(voicemails)), "Voicemails")
        save_dir = unused_path(output_dir, file_base(folder_name, title), "")
        recordings = RecordingSaver()
        saved = []
        copied = 0

        try:
            make_folder(save_dir)
            progress = ExportProgress(on_progress, len(voicemails))
            for done, vm in enumerate(voicemails):
                progress.update(done, 0)
                one = SavedVoicemail(vm, _LIST_NAMES.get(vm.get("folder", "voicemail"), "Voicemail"))
                saved.append(one)
                src = self._inner.get_audio_path(backup, vm["id"])
                if not (src and os.path.exists(src)):
                    continue
                try:
                    # No room, the folder gone or not allowed stops the save (SaveStopped)
                    with saving_into(save_dir):
                        files = recordings.save(src, vm, os.path.join(save_dir, MP3_FOLDER),
                                                os.path.join(save_dir, ORIGINALS_FOLDER), self.local_tz)
                except OSError as e:
                    # One recording's own problem, which mustn't be taken for the drive's
                    raise _RecordingNotCopied(e.strerror or str(e)) from e
                copied += files.new
                one.original = _relative(files.original, save_dir)
                one.mp3 = _relative(files.mp3, save_dir) if files.mp3 else ""

            progress.update(len(voicemails), 0)
            self._write_list(os.path.join(save_dir, "Voicemails.csv"), saved)
            page = os.path.join(save_dir, f"{title}.html")
            with new_page(page) as f:
                f.write(page_html(title, saved, self.local_tz))
            return {"status": "success", "exported": len(saved), "path": save_dir, "file": page, "lists": lists,
                    "no_recording": sum(1 for one in saved if not one.original),
                    "not_converted": sum(1 for one in saved if one.original and not one.mp3)}
        except SaveStopped as e:
            # The recordings copied before it are whole; a list or a page cut short was taken back
            _remove_empty(save_dir)
            return {"error": str(e.after(copied, "voicemail recording"))}
        except Exception as e:
            _remove_empty(save_dir)
            return {"error": f"Export failed: {e}"}

    def _moment(self, vm: dict) -> tuple:
        """For sorting by date: those with no date after (reversed), by their file's date."""
        dt = local_datetime(vm.get("date_received"), self.local_tz)
        by = dt or local_datetime(vm.get("file_date"), self.local_tz)
        return dt is not None, by.timestamp() if by is not None else 0

    def _write_list(self, path: str, saved: list) -> None:
        # A byte-order mark, so Excel reads names and transcripts in any alphabet right
        with new_page(path, newline='', encoding='utf-8-sig') as f:
            writer = csv.writer(f)
            writer.writerow(CSV_HEADER)
            for one in saved:
                vm = one.vm
                writer.writerow([
                    vm["id"],
                    one.list_name,
                    self._csv_date(vm["date_received"]),
                    vm["contact_name"],
                    vm.get("phone_number") or "",
                    # An older ios-backup-core has no is_spam: then only the Spam list is known
                    bool(vm.get("is_spam", one.list_name == "Spam")),
                    vm["duration"],
                    vm["is_read"],
                    vm["transcript"],
                    one.best,
                ])

    # ── Dates in saves ───────────────────────────────────────────────────────
    # The library gives each voicemail's date in UTC ("2024-07-06T00:48:12+00:00").
    # Saves show it in local time, like the other saves (local_dates.py).

    def _csv_date(self, iso) -> str:
        """ISO 8601 in local time with its offset, e.g. "2024-07-05T17:48:12-07:00":
        the same moment as the library's UTC value, and the clock time people expect."""
        return csv_date(iso, self.local_tz)


MP3_FOLDER = "MP3"

_LIST_NAMES = {"voicemail": "Voicemail", "spam": "Spam", "deleted": "Deleted"}

# A voicemail.db: the main one, or one in a folder of its own (group 1)
_STORE = re.compile(r"^Library/Voicemail/(?:([^/]+)/)?voicemail\.db$")
# voicemail.db's own -wal, -shm and -journal, which go with it
_STORE_PART = re.compile(r"^Library/Voicemail/(?:[^/]+/)?voicemail\.db-(?:wal|shm|journal)$")
# An extension worth naming in a report: a short word, never text of someone's
_EXTENSION = re.compile(r"^[a-z0-9]{1,10}$")
_MAX_OTHER_KINDS = 8


def _recording_path(voicemail_id) -> str:
    """Where a listed voicemail's recording is in the backup: its ROWID, or "<folder>.<ROWID>"."""
    text = str(voicemail_id)
    store, _, rowid = text.rpartition(".")
    folder = f"Library/Voicemail/{store}" if store else "Library/Voicemail"
    return f"{folder}/{rowid}.amr"


def _deleted_table_rows(backup, stores) -> int:
    """Rows in the ``deleted`` table of every voicemail.db, which the list doesn't read."""
    total = 0
    for rel in stores:
        try:
            path = get_database(backup, rel, domain="HomeDomain")
            if not path:
                continue
            conn = connect_readonly(path, backup)
            try:
                if conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'deleted'").fetchone():
                    total += conn.execute("SELECT COUNT(*) FROM deleted").fetchone()[0]
            finally:
                conn.close()
        except Exception:
            continue  # a store that won't open has no count to give
    return total


def _relative(path: str, folder: str) -> str:
    """The path from ``folder``, with / on every system, as the page and the CSV give it."""
    return os.path.relpath(path, folder).replace(os.sep, "/")


def _remove_empty(folder: str) -> None:
    """Take back a new folder that a stopped save put nothing in; one with files stays as it is."""
    for path in (os.path.join(folder, MP3_FOLDER), os.path.join(folder, ORIGINALS_FOLDER), folder):
        try:
            os.rmdir(path)
        except OSError:
            pass  # not made, or not empty


class _RecordingNotCopied(Exception):
    """One recording couldn't be copied for a reason of its own (not the drive's)."""


CSV_HEADER = ["ID", "List", "Date", "Contact", "Phone Number", "Spam", "Duration", "Is Read", "Transcript",
              "Audio File"]

