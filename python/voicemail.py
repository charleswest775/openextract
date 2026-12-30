"""
Voicemail adapter.

Delegates ``list_voicemails`` to ``ios_backup_core.extractors.voicemail.VoicemailExtractor``.
Wraps ``get_audio_path`` (path-only) into ``get_audio`` returning base64 — the
shape openextract's ``get_voicemail_audio`` RPC has historically returned.
Keeps openextract's CSV + audio-folder export wrapper.
"""

import base64
import csv
import os
import re

from ios_backup_core.db import connect_readonly, get_database
from ios_backup_core.extractors.voicemail import (
    VoicemailExtractor as _CoreVoicemailExtractor,
)

from local_dates import csv_date, local_datetime
from record_document import unused_path, wanted_ids
from save_files import SaveStopped, make_folder, new_page, saving_into
from save_names import SaveNames, copy_new, same_file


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

    # ── openextract-only: bulk export to disk (CSV + audio folder) ───────────

    def export_voicemails(self, backup, contacts: dict, output_dir: str, voicemail_ids=None) -> dict:
        """Every voicemail, spam and deleted ones too: a CSV saying which list each
        is in, and the audio in audio/ (spam in audio/Spam, deleted in audio/Deleted).
        With ``voicemail_ids``, just those: what the screen shows (one list, a
        search). Ids are compared as text, as the app holds them.

        The CSV names the caller twice: Contact is their address-book name (the
        number when they aren't in it), Phone Number is always the number, so a
        saved contact's number isn't lost. Spam is True for every voicemail
        marked spam, including one that was then deleted (its List is Deleted).
        Dates are in the computer's time zone, as message saves are: the CSV's
        as ISO 8601 with the offset, the audio file names by the local day, so
        a voicemail left in the evening isn't filed under the next day.

        Nothing already in the folder is replaced: a list saved again is
        "voicemails (2).csv", a different recording of the same name "... (2).amr",
        and the same recording isn't copied again.

        ``exported`` counts the voicemails in the list, recording or not. ``lists``
        says how many of them are in each list (Voicemail, Spam, Deleted), and
        ``no_recording`` how many had no recording in the backup, so only their
        line in the list was saved. The app says so after the save and in its
        activity log (OE-342/343: "Saved N voicemails" didn't say whether each
        one's audio came too).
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

        audio_dir = os.path.join(output_dir, "audio")
        names = SaveNames()
        exported_count = 0
        copied = 0
        lists = {name: 0 for name in _LIST_NAMES}
        no_recording = 0

        try:
            make_folder(audio_dir)
            csv_path = unused_path(output_dir, "voicemails", ".csv")
            # A byte-order mark, so Excel reads names and transcripts in any alphabet right. The list
            # gets its name once it's whole: a save that stops leaves no list cut short.
            with new_page(csv_path, newline='', encoding='utf-8-sig') as f:
                writer = csv.writer(f)
                writer.writerow(CSV_HEADER)

                for vm in voicemails:
                    folder = vm.get("folder", "voicemail")
                    writer.writerow([
                        vm["id"],
                        _LIST_NAMES.get(folder, folder),
                        self._csv_date(vm["date_received"]),
                        vm["contact_name"],
                        vm.get("phone_number") or "",
                        # An older ios-backup-core has no is_spam: then only the Spam list is known
                        bool(vm.get("is_spam", folder == "spam")),
                        vm["duration"],
                        vm["is_read"],
                        vm["transcript"]
                    ])

                    lists[folder] = lists.get(folder, 0) + 1
                    # Copy audio file if present
                    src = self._inner.get_audio_path(backup, vm["id"])
                    if not (src and os.path.exists(src)):
                        no_recording += 1
                    else:
                        try:
                            # No room, the folder gone or not allowed stops the save (SaveStopped)
                            with saving_into(output_dir):
                                dest_dir = audio_dir if folder == "voicemail" else os.path.join(audio_dir, _LIST_NAMES[folder])
                                os.makedirs(dest_dir, exist_ok=True)
                                name = _safe_name(f"{vm['contact_name']}_{self._file_day(vm['date_received'])}_{vm['id']}")
                                dest, there = names.place(dest_dir, f"{name}.amr", lambda p: same_file(p, src))
                                if not there:
                                    copy_new(src, dest)
                                    copied += 1
                        except OSError as e:
                            # One recording's own problem, which new_page mustn't take for the drive's
                            raise _RecordingNotCopied(e.strerror or str(e)) from e

                    exported_count += 1

            return {"status": "success", "exported": exported_count, "path": output_dir,
                    "lists": lists, "no_recording": no_recording}
        except SaveStopped as e:
            # The recordings copied before it are whole; the list, cut short, was taken back
            return {"error": str(e.after(copied, "voicemail recording"))}
        except Exception as e:
            return {"error": f"Export failed: {e}"}

    # ── Dates in saves ───────────────────────────────────────────────────────
    # The library gives each voicemail's date in UTC ("2024-07-06T00:48:12+00:00").
    # Saves show it in local time, like the other saves (local_dates.py).

    def _csv_date(self, iso) -> str:
        """ISO 8601 in local time with its offset, e.g. "2024-07-05T17:48:12-07:00":
        the same moment as the library's UTC value, and the clock time people expect."""
        return csv_date(iso, self.local_tz)

    def _file_day(self, iso) -> str:
        """The local day, "2024-07-05", for an audio file's name."""
        dt = local_datetime(iso, self.local_tz)
        return dt.date().isoformat() if dt is not None else (iso or "")[:10]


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


class _RecordingNotCopied(Exception):
    """One recording couldn't be copied for a reason of its own (not the drive's)."""

CSV_HEADER = ["ID", "List", "Date", "Contact", "Phone Number", "Spam", "Duration", "Is Read", "Transcript"]


def _safe_name(name: str) -> str:
    """A file name that works on Windows, macOS and Linux."""
    return "".join("_" if c in '<>:"/\\|?*' or ord(c) < 32 else c for c in name).strip(" .") or "voicemail"
