"""
Files adapter: what's kept in the iPhone's Files app under On My iPhone.

Delegates finding the files to ``ios_backup_core.extractors.files``. Keeps
what is openextract's own:

  * ``get_file``: a copy under the file's own name, for another app to open
    (app_copies.py), since a backup stores each file under a hash;
  * ``export_files``: a "Files" folder with the same folders inside as on the
    iPhone, and what was in Recently Deleted in a folder of that name. With
    ``file_ids``, only those files: in that folder with ``in_folder`` (what
    the screen shows), else straight into the folder picked (one file's Save).

A saved file has the date it was last changed. A save never overwrites a
file: a second one is "Files (2)". One that can't be had from the backup, or
can't be written where it's going, is counted and the rest are saved; a full
drive stops the save (save_files.py).

iCloud Drive's files are never in a backup, and the folders other apps show
under On My iPhone aren't listed (see the library's module).
"""

import os
import sys
from datetime import datetime

from app_copies import AppCopies, NotEnoughSpace, is_openable, join_name, split_name
from export_progress import ExportProgress
from podcasts import _unused_name
from save_files import NO_ROOM_TO_DECRYPT, FileNotSaved, SaveStopped, copy_whole, make_folder, saving_into
from save_names import SaveNames, same_file

try:
    from ios_backup_core.extractors.files import FilesExtractor as _CoreFilesExtractor
except ImportError:
    # An ios-backup-core from before Files support: every other section still works.
    _CoreFilesExtractor = None

__all__ = ["FilesExtractor", "NOTHING_TO_SAVE"]

NOTHING_TO_SAVE = "There are no files from the Files app in this backup to save."
NOT_FOUND = "File not found."
FILE_UNREADABLE = "This file couldn't be read from the backup."
MISSING_FROM_FOLDER = "This file is listed in the backup, but it's missing from the backup's folder."
FILE_NOT_COPIED = "This file couldn't be copied to open it."
NO_ROOM_TO_OPEN = "There isn't enough space on this computer to open this file. Free up some space and try again."
NONE_SAVED = "None of these files could be saved. {}"

FOLDER_NAME = "Files"
DELETED_FOLDER = "Recently Deleted"


def _why_not(why) -> dict:
    """What the app is told about a file the backup lists that couldn't be had from it."""
    if why == "no_space":
        return {"error": NO_ROOM_TO_DECRYPT}
    if why == "missing_from_folder":
        return {"error": MISSING_FROM_FOLDER, "empty_reason": "missing_from_folder"}
    if why == "unreadable":
        return {"error": FILE_UNREADABLE}
    return {"error": NOT_FOUND}


def _set_date(path: str, iso) -> None:
    """Give a saved file the date it was last changed, where there is one and the drive takes it."""
    try:
        stamp = datetime.fromisoformat(iso).timestamp()
        os.utime(path, (stamp, stamp))
    except (TypeError, ValueError, OverflowError, OSError):
        pass


def safe_name(name: str) -> str:
    """A file's or folder's own name as every system accepts it: never "..", never a path."""
    stem, ext = split_name(name)
    return join_name(stem, ext, "Untitled")


class FilesExtractor:
    """Adapter wrapping the ios-backup-core FilesExtractor."""

    def __init__(self):
        self._inner = _CoreFilesExtractor() if _CoreFilesExtractor is not None else None
        self._copies = AppCopies("files")

    def list_files(self, backup) -> dict:
        """Every file by folder then name, Recently Deleted last (the library's answer, unchanged)."""
        if self._inner is None:
            return {"files": [], "empty_reason": "no_files"}
        return self._inner.list_files(backup)

    def get_file(self, backup, file_id, on_progress=None) -> dict:
        """``{path, filename, size, openable}``: a copy of one file for another app, or ``{error}``."""
        reading = self._inner.reading(backup) if self._inner is not None else None
        record = next((f for f in reading.result["files"] if f["id"] == file_id), None) if reading else None
        if record is None:
            return {"error": NOT_FOUND}
        source, why = reading.fetch(record["id"])
        if source is None:
            return _why_not(why)
        filename = safe_name(record["name"])
        try:
            path = self._copies.copy(source, (getattr(backup, "udid", ""), record["id"]), filename, on_progress)
            size = os.path.getsize(path)
        except NotEnoughSpace:
            return {"error": NO_ROOM_TO_OPEN}
        except OSError as e:
            print(f"[files] could not copy {record['id']}: {e.strerror or type(e).__name__}", file=sys.stderr, flush=True)
            return {"error": FILE_NOT_COPIED}
        return {"path": path, "filename": filename, "size": size, "openable": is_openable(filename)}

    def export_files(self, backup, output_dir: str, file_ids=None, in_folder: bool = False, on_progress=None) -> dict:
        """Save the files (see the module docstring) into ``output_dir``.

        Returns ``{"status": "success", "count", "path", "files",
        "missing_from_folder", "unreadable", "failed", "recently_deleted"}``:
        count is the files saved, path the "Files" folder or the first file,
        recently_deleted how many of those saved were in Recently Deleted.
        Nothing to save, or nothing that could be, is an error.
        """
        reading = self._inner.reading(backup) if self._inner is not None else None
        records = reading.result["files"] if reading else []
        if not records:
            return {"error": NOTHING_TO_SAVE, "empty_reason": "no_files"}
        if file_ids is not None:
            wanted = {i for i in (file_ids if isinstance(file_ids, (list, tuple)) else [file_ids]) if isinstance(i, str)}
            records = [f for f in records if f["id"] in wanted]
            if not records:
                return {"error": NOT_FOUND}
        keep_folders = file_ids is None or in_folder
        make_folder(output_dir)
        root = output_dir
        if keep_folders:
            root = os.path.join(output_dir, _unused_name(output_dir, FOLDER_NAME, ""))
            make_folder(root)
        done = self._copy_each(reading, records, root, keep_folders, on_progress)
        if not done["files"]:
            if keep_folders:
                _remove_empty(root)
            if len(records) == 1 and done["why"]:
                return _why_not(done["why"])
            return {"error": NONE_SAVED.format("They couldn't be written there." if done["failed"]
                                               else "They couldn't be read from the backup.")}
        return {"status": "success", "count": len(done["files"]),
                "path": root if keep_folders else done["files"][0], "files": done["files"],
                **{key: done[key] for key in ("missing_from_folder", "unreadable", "failed", "recently_deleted")}}

    @staticmethod
    def _copy_each(reading, records, root, keep_folders: bool, on_progress) -> dict:
        done = {"files": [], "missing_from_folder": 0, "unreadable": 0, "failed": 0, "recently_deleted": 0, "why": None}
        names = SaveNames()
        progress = ExportProgress(on_progress, len(records))
        progress.update(0, 0)
        for handled, record in enumerate(records, 1):
            source, why = reading.fetch(record["id"])
            if why == "no_space":
                # Every file after it would fail the same way (OE-270)
                raise SaveStopped(NO_ROOM_TO_DECRYPT).after(len(done["files"]), "file")
            if source is None:
                done["why"] = why
                done["missing_from_folder" if why == "missing_from_folder" else "unreadable"] += 1
            else:
                folder = root
                if keep_folders:
                    parts = [safe_name(part) for part in record["folder"].split("/") if part]
                    folder = os.path.join(root, *([DELETED_FOLDER] if record["is_deleted"] else []), *parts)
                try:
                    # No room, the folder gone or not allowed stops the save; one file's own problem doesn't
                    with saving_into(root):
                        os.makedirs(folder, exist_ok=True)
                        path, there = names.place(folder, safe_name(record["name"]),
                                                  lambda p, source=source: same_file(p, source))
                        if not there:
                            copy_whole(source, path)
                            _set_date(path, record["modified"])
                    done["files"].append(path)
                    done["recently_deleted"] += 1 if record["is_deleted"] else 0
                except SaveStopped as e:
                    raise e.after(len(done["files"]), "file") from None
                except (OSError, FileNotSaved) as e:
                    cause = e if isinstance(e, OSError) else e.__cause__
                    print(f"[files] could not save {record['id']}: {getattr(cause, 'strerror', None) or type(e).__name__}",
                          file=sys.stderr, flush=True)
                    done["failed"] += 1
            progress.update(handled, done["failed"] + done["missing_from_folder"] + done["unreadable"])
        return done


def _remove_empty(folder: str) -> None:
    """Take back a folder this save made and put nothing in: only empty folders go."""
    for parent, _folders, _files in os.walk(folder, topdown=False):
        try:
            os.rmdir(parent)
        except OSError:
            pass
