"""
Backup discovery, validation, and multi-backup state.

The actual file-access logic (manifest lookup, decryption, temp-file caching)
lives in ``ios_backup_core.backup.LocalBackupAccessor``. ``OpenBackup`` is a
thin subclass that re-exposes one private helper as a public method
(``get_manifest_db``) for compatibility with openextract's photo extractor.

What stays in openextract:
  * BackupManager — multi-backup state across RPC calls, default-location
    discovery (Mac / Windows / Linux), size-cache at ~/.openextract/, prewarm
    of common DB files for encrypted backups.
  * OpenBackup    — adapter that satisfies the BackupAccessor protocol
    expected by ios-backup-core extractors AND retains the legacy
    ``get_manifest_db`` public method that ``photos.py`` calls.
"""

import contextlib
import os
import sys
import json
import plistlib
import tempfile
import time
import uuid
from pathlib import Path
from datetime import datetime, timezone
from typing import Optional

from ios_backup_core.backup import (
    LocalBackupAccessor,
    manifest_format,
    open_local_backup,
)

import backup_beside
import backup_search
import backup_status
import older_backups
from save_files import NO_ROOM_TO_DECRYPT, SaveStopped, out_of_space, remove

# Re-export for any code paths still importing EncryptedBackup directly via
# this module (none in main.py, but kept to avoid surprises).
# OSError too: pycryptodome raises it when Windows refuses to load one of its
# DLLs (Smart App Control, #169), and the engine must still start.
try:
    from iphone_backup_decrypt import EncryptedBackup  # noqa: F401
    HAS_DECRYPT = True
except (ImportError, OSError):
    HAS_DECRYPT = False


def _size_cache_path() -> str:
    cache_dir = os.path.join(Path.home(), ".openextract")
    os.makedirs(cache_dir, exist_ok=True)
    return os.path.join(cache_dir, "size_cache.json")


def _load_size_cache() -> dict:
    try:
        with open(_size_cache_path(), "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def _save_size_cache(cache: dict) -> None:
    try:
        with open(_size_cache_path(), "w", encoding="utf-8") as f:
            json.dump(cache, f)
    except Exception:
        pass


_LOG_PATH = os.environ.get('OPENEXTRACT_LOG_PATH') or os.path.join(tempfile.gettempdir(), 'python_log.txt')

# How open_backup's error starts when the backup isn't where the app said it was, so the
# app can offer to find it (src/lib/foundBackups.ts). It used to say only "Backup not
# found: <udid>", which reads as if the backup were gone (in-app report OE-40).
BACKUP_MISSING = "BACKUP_MISSING:"

# What the app says instead of SQLite's bare "disk I/O error", reading an open backup whose
# folder is there (BackupManager.read_error). The drive it's on failed a read: in in-app
# report OE-337 (Windows) a backup on another drive dropped out for a moment and came back,
# and every conversation said just "disk I/O error" until the backup was opened again.
DRIVE_READ_ERROR = (
    "Your computer had trouble reading this backup from its drive (an input/output error). This "
    "can happen when an external drive is unplugged for a moment or goes to sleep. Check the drive "
    "is plugged straight into the computer (not a hub), keep the computer awake, and try again. If "
    "it keeps happening, or the backup is on the computer's own drive, restart the computer."
)


def _tlog(msg: str) -> None:
    try:
        with open(_LOG_PATH, "a", encoding="utf-8") as f:
            f.write(f"[TIMING {time.strftime('%H:%M:%S')}] {msg}\n")
    except Exception:
        pass


# Files to pre-decrypt on open_backup() so the first list_conversations /
# get_messages call doesn't stall for 10-15s on encrypted backups.
_PREWARM_FILES = [
    ("Library/AddressBook/AddressBook.sqlitedb", "HomeDomain"),
    ("Library/SMS/sms.db",                       "HomeDomain"),
]


def _speed_up_file_lookups(decrypted_backup) -> None:
    """Have finding a file in an encrypted backup use its path, not read the whole list of files.

    iphone-backup-decrypt looks each file up with "relativePath = ? AND domain LIKE ?
    AND flags = 1 ORDER BY domain". Manifest.db indexes both relativePath and flags,
    and with no statistics to go on SQLite picks flags, which nearly every row
    matches. In a backup of 400,000 files that was 468 ms a file on a Windows PC
    (154 ms on a Mac), so a save with 8,000 photos spent an hour only looking them
    up. Without that index it picks relativePath (0.02 ms). Nothing that searches by
    flags alone is slower without it, as that reads nearly every row either way.

    This changes only the decrypted temporary copy of Manifest.db, never the backup.
    """
    try:
        with decrypted_backup.manifest_db_cursor() as cur:
            cur.execute("DROP INDEX IF EXISTS FilesFlagsIdx")
    except Exception as e:  # the backup still opens and works, only slower
        _tlog(f"couldn't speed up file lookups: {type(e).__name__}: {e}")


class OpenBackup(LocalBackupAccessor):
    """An opened backup, satisfying ios-backup-core's BackupAccessor protocol.

    Inherits ``get_file``, ``list_files``, ``_lookup_file_hash``,
    ``_decrypted_backup``, ``_get_manifest_db``, ``cleanup``, and the
    properties ``backup_dir``, ``udid``, ``info``, ``encrypted`` from
    ``LocalBackupAccessor``. We override the four properties as plain
    instance attributes so legacy openextract code that *sets* them (none
    today, but keeping the option open) continues to work.

    Adds ``get_manifest_db`` as a public alias for ``_get_manifest_db`` so
    that ``photos._resolve_file`` can call it without reaching into private
    API.
    """

    def __init__(self, backup_dir: str, udid: str, info: dict, encrypted: bool,
                 decrypted_backup=None):
        super().__init__(
            backup_dir=backup_dir,
            udid=udid,
            info=info,
            encrypted=encrypted,
            decrypted_backup=decrypted_backup,
        )
        # The four legacy attributes (backup_dir, udid, info, encrypted) are
        # inherited as @property descriptors from LocalBackupAccessor, which
        # forward to self._backup_dir / _udid / _info / _encrypted. No setters
        # exist on the base — attempting to assign here would raise
        # ``AttributeError: property '...' of '...' object has no setter``.
        # Read access works transparently through the descriptors.
        # Decrypted copies made for a screen in the middle of a save (for_a_screen)
        self._window_copies: set = set()

    def get_manifest_db(self) -> Optional[str]:
        """Public alias for the inherited private ``_get_manifest_db``.

        ``photos._resolve_file`` calls this to read the unencrypted
        Manifest.db directly when looking up logical paths from a fileID
        hash. Kept public to avoid reaching into private API there.
        """
        return self._get_manifest_db()

    def may_hold(self, file_id: str) -> bool:
        """False only when the backup's folder surely has no file stored as ``file_id``.

        A folder that can't be looked in (a drive with a fault or unplugged, no
        permission) isn't proof: locate_file says None for that too.
        """
        for path in (os.path.join(self.backup_dir, file_id[:2], file_id), os.path.join(self.backup_dir, file_id)):
            try:
                os.stat(path)
                return True
            except (FileNotFoundError, NotADirectoryError):
                continue
            except OSError:
                return True
        # Nothing there: believe it only while the backup itself is
        return not any(os.path.exists(os.path.join(self.backup_dir, name))
                       for name in ("Manifest.plist", "Manifest.db", "Manifest.mbdb", "Info.plist"))

    def get_file_again(self, relative_path: str, domain: str) -> Optional[str]:
        """Look again for a file get_file found nothing for, saying so if there was no room to decrypt it.

        get_file says None both for a file that can't be had and for a full temp
        folder, and goes on saying it until the backup is opened again, however
        much space has been freed or whatever drive has been plugged back in.
        Raises SaveStopped when there's no room; None for any other failure.
        """
        cache_key = f"{domain}:{relative_path}"
        if not (self._encrypted and self._decrypted_backup):
            self._file_cache.pop(cache_key, None)
            return self.get_file(relative_path, domain)
        ext = os.path.splitext(relative_path)[1]
        ext = ext if ext[1:].isalnum() and ext.isascii() else ""
        out = os.path.join(self._temp_dir, f"{uuid.uuid4().hex}{ext}")
        try:
            self._ensure_temp_dir()
            self._decrypted_backup.extract_file(relative_path=relative_path, domain_like=domain, output_filename=out)
        except Exception as e:
            remove(out)  # the iOS 9 decryptor leaves what it had written
            if out_of_space(e):
                raise SaveStopped(NO_ROOM_TO_DECRYPT) from None
            return None
        if not os.path.exists(out):
            return None
        self._file_cache[cache_key] = out
        track = getattr(self, "_track", None)  # ios-backup-core's budget for decrypted copies, when it has one
        if callable(track):
            track(cache_key, out)
        return out

    def _is_temp_copy(self, path) -> bool:
        """True for a file get_file decrypted into the temp folder (they're all directly in it)."""
        return bool(self._encrypted and path) and (
            os.path.normcase(os.path.dirname(os.path.abspath(path)))
            == os.path.normcase(os.path.abspath(self._temp_dir)))

    def temp_copies(self) -> set:
        """The decrypted temp copies kept now: a save leaves these for whoever already has them."""
        return {path for path in self._file_cache.values() if self._is_temp_copy(path)}

    @contextlib.contextmanager
    def for_a_screen(self):
        """Around answering a screen in the middle of a save: a copy decrypted in here is the screen's.

        The save deletes its own copies as it goes, and would take the photo or video
        someone has just opened with them.
        """
        before, transient = self.temp_copies(), getattr(self, "_transient", 0)
        self._transient = 0  # not transient_copies(), which the save is in
        try:
            yield
        finally:
            self._transient = transient
            self._window_copies |= self.temp_copies() - before

    def drop_temp_copy(self, path: str) -> None:
        """Delete ``path`` if it's a decrypted temp copy, and forget it: get_file decrypts it again if asked.

        A save from an encrypted backup drops each photo's copy once it's saved,
        so it needs room on this computer for one photo, not for all it saves.
        """
        if not self._is_temp_copy(path) or path in self._window_copies:
            return
        drop_copy = getattr(super(), "drop_copy", None)  # also takes it off the library's budget
        if callable(drop_copy) and drop_copy(path):
            return
        for key in [key for key, value in self._file_cache.items() if value == path]:
            del self._file_cache[key]
        remove(path)

    def close(self) -> None:
        """Close the cached Manifest.db connection and delete the temp files.

        An unclosed sqlite3 connection sits in a reference cycle with its
        statement cache, so it stays open until the garbage collector runs.
        On Windows an open file can't be deleted or moved, which would keep
        the backup folder locked until then.
        """
        conn = self._manifest_conn
        self._manifest_conn = None
        if conn is not None:
            conn.close()
        self.cleanup()


class BackupManager:
    """Discovers iPhone backups and tracks opened ones across RPC calls."""

    def __init__(self):
        self._open_backups: dict[str, OpenBackup] = {}

    def _get_default_backup_dirs(self) -> list[str]:
        """Return the platform's usual backup locations, whether or not they exist.

        list_backups() skips the missing ones. Checking here with os.path.isdir()
        would also drop a folder macOS won't let us read, because isdir() returns
        False on a permission error, and the home screen could never ask for
        Full Disk Access (#84).
        """
        dirs = []
        if sys.platform == "darwin":
            home = Path.home()
            dirs.append(str(home / "Library" / "Application Support" / "MobileSync" / "Backup"))
        elif sys.platform == "win32":
            # APPDATA — classic iTunes (Apple website installer)
            appdata = os.environ.get("APPDATA", "")
            if appdata:
                dirs.append(os.path.join(appdata, "Apple Computer", "MobileSync", "Backup"))
                dirs.append(os.path.join(appdata, "Apple", "MobileSync", "Backup"))
            # LOCALAPPDATA — Apple Devices app (Microsoft Store, Windows 11+)
            localappdata = os.environ.get("LOCALAPPDATA", "")
            if localappdata:
                dirs.append(os.path.join(localappdata, "Apple", "MobileSync", "Backup"))
                dirs.append(os.path.join(localappdata, "Apple Computer", "MobileSync", "Backup"))
            # USERPROFILE — some versions store directly in the user's home folder
            userprofile = os.environ.get("USERPROFILE", "")
            if userprofile:
                dirs.append(os.path.join(userprofile, "Apple", "MobileSync", "Backup"))
                dirs.append(os.path.join(userprofile, "Apple Computer", "MobileSync", "Backup"))
        else:
            home = Path.home()
            dirs.append(str(home / "MobileSync" / "Backup"))

        return list(dict.fromkeys(dirs))

    @staticmethod
    def _permission_error(path: str) -> RuntimeError:
        """User-facing error for a folder the OS won't let us read."""
        if sys.platform == "darwin":
            # ~/Library/Application Support/MobileSync is protected by macOS
            # privacy controls (TCC); reading it needs Full Disk Access (#84).
            return RuntimeError(
                "FULL_DISK_ACCESS_REQUIRED: macOS is blocking OpenExtract from reading "
                f"{path}. Open System Settings → Privacy & Security → Full Disk Access, "
                "turn on OpenExtract, then quit and reopen OpenExtract."
            )
        return RuntimeError(
            f"OpenExtract doesn't have permission to read {path}. "
            "Check the folder's permissions and try again."
        )

    @staticmethod
    def _missing_error(backup_dir: Optional[str]) -> ValueError:
        """User-facing error for a backup that isn't where the app said it was.

        The app keeps the folder of each backup in its recent list, so this is mostly a
        backup moved, renamed or deleted since, or one on a drive that isn't plugged in.
        The folder is named so the user knows which one (the feedback form hides it).
        """
        if backup_dir and not os.path.isdir(backup_dir):
            where = (
                f"It was in {backup_dir}, and that folder isn't there now. "
                "If it's on an external drive, plug the drive in and try again. "
                "If the folder was moved or renamed, click Find it and choose where it is now."
            )
        elif backup_dir:
            where = (
                f"There's no iPhone backup in {backup_dir} now. "
                "If the backup was moved, click Find it and choose where it is now."
            )
        else:
            where = (
                "It isn't in the usual backup folders on this computer. "
                "If it's saved somewhere else, click Find it and choose its folder."
            )
        return ValueError(f"{BACKUP_MISSING} OpenExtract can't find this backup. {where}")

    def _ensure_readable(self, path: str) -> None:
        """Raise a clear error if *path* exists but can't be listed.

        Without this, a blocked folder looks exactly like one with no backup in it,
        because os.path.exists() returns False on permission errors.
        """
        try:
            with os.scandir(path):
                pass
        except PermissionError:
            raise self._permission_error(path) from None

    def list_backups(self, custom_path: Optional[str] = None) -> dict:
        """Discover all iPhone backups on the system."""
        if custom_path and os.path.isdir(custom_path):
            self._ensure_readable(custom_path)
        backups = []
        search_dirs = []
        permission_denied = []

        if custom_path and os.path.isdir(custom_path):
            # If the user picked a backup folder itself, return only that backup —
            # not its siblings, or the caller may open a different device (#81).
            info = self._read_backup_info(custom_path)
            if info:
                return {"backups": [info], "search_dirs": [custom_path]}
            search_dirs = [custom_path]
        else:
            search_dirs = self._get_default_backup_dirs()

        searched = []
        for search_dir in search_dirs:
            try:
                entries = os.listdir(search_dir)
            except (FileNotFoundError, NotADirectoryError):
                continue
            except PermissionError:
                permission_denied.append(search_dir)
                continue
            searched.append(search_dir)
            for entry in entries:
                backup_dir = os.path.join(search_dir, entry)
                if not os.path.isdir(backup_dir):
                    continue

                info = self._read_backup_info(backup_dir)
                if info:
                    backups.append(info)
            for backup_dir in backup_beside.unplaced(search_dir):
                info = self._read_backup_info(backup_dir)
                if info and info["openable"]:  # a try with nothing to open isn't a backup to offer
                    backups.append(info)

        hint = ""
        if custom_path and searched and not backups:
            # Not the backup or the folder just above it: inside a backup, or further up (#191).
            inside = backup_search.enclosing(custom_path, self._read_backup_info)
            if inside:
                return {"backups": [inside], "search_dirs": [custom_path]}
            deeper, stopped = backup_search.find_below(custom_path, self._read_backup_info)
            backups.extend(deeper)
            if not backups:
                hint = backup_search.describe(custom_path, stopped=stopped)

        # Newest first. last_backup is an ISO date in UTC, or "" when unknown.
        backups.sort(key=lambda b: str(b.get("last_backup") or ""), reverse=True)
        result = {"backups": backups, "search_dirs": searched,
                  "permission_denied": permission_denied}
        if hint:
            result["hint"] = hint
        return result

    def read_info(self, backup_dir: str) -> Optional[dict]:
        """What's known about the backup in this folder now, or None if it isn't one."""
        return self._read_backup_info(backup_dir)

    def _read_backup_info(self, backup_dir: str) -> Optional[dict]:
        """Read metadata from a backup directory.

        A backup folder has a Manifest.db, or a Manifest.mbdb if iOS 9 or
        earlier made it (``manifest_format`` "db" or "mbdb"). Both have the
        same Info.plist and Manifest.plist.

        A backup that stopped partway is listed too, with ``unfinished`` set
        (backup_status.py says how that's told). ``openable`` is False when
        there's nothing in it to open: it stopped before the iPhone sent its
        Manifest.db, or it's encrypted and the failed try emptied the
        Manifest.plist that held its keys.
        """
        info_plist = os.path.join(backup_dir, "Info.plist")
        manifest_plist = os.path.join(backup_dir, "Manifest.plist")

        fmt = manifest_format(backup_dir)
        completion = backup_status.check(backup_dir)
        if fmt is None and not completion.is_backup:
            return None

        info = {}

        # Read Info.plist
        if os.path.exists(info_plist):
            try:
                with open(info_plist, "rb") as f:
                    plist = plistlib.load(f)
                info = {
                    "udid": plist.get("Unique Identifier", os.path.basename(backup_dir)),
                    "device_name": plist.get("Device Name", "Unknown"),
                    "product_type": plist.get("Product Type", "Unknown"),
                    "product_version": plist.get("Product Version", "Unknown"),
                    "serial_number": plist.get("Serial Number", ""),
                    "phone_number": plist.get("Phone Number", ""),
                    # pymobiledevice3's Info.plist has no date. The iPhone's last Status.plist
                    # does, and the newest of one iPhone's backups has to be listed first.
                    "last_backup": (plist.get("Last Backup Date")
                                    or (completion.finished and self._status_date(backup_dir)) or ""),
                }
                # Convert datetime to ISO string. plistlib returns a naive
                # datetime holding UTC; mark it as UTC so the renderer shows
                # it in local time instead of reading it as local already.
                last_backup = info["last_backup"]
                if isinstance(last_backup, datetime):
                    if last_backup.tzinfo is None:
                        last_backup = last_backup.replace(tzinfo=timezone.utc)
                    info["last_backup"] = last_backup.isoformat()
            except Exception:
                info = {
                    "udid": os.path.basename(backup_dir),
                    "device_name": "Unknown",
                    "product_type": "Unknown",
                    "product_version": "Unknown",
                }
        else:
            # No Info.plist — still provide the required fields so the rest of the
            # code (open_backup, dashboard) doesn't crash on missing keys.
            info = {
                "udid": os.path.basename(backup_dir),
                "device_name": "Unknown",
                "product_type": "Unknown",
                "product_version": "Unknown",
                "serial_number": "",
                "phone_number": "",
                "last_backup": "",
            }

        # Read Manifest.plist for encryption status
        encrypted = False
        if os.path.exists(manifest_plist):
            try:
                with open(manifest_plist, "rb") as f:
                    manifest = plistlib.load(f)
                encrypted = manifest.get("IsEncrypted", False)
            except Exception:
                pass

        info["encrypted"] = encrypted or completion.problem == backup_status.CANT_UNLOCK
        info["backup_dir"] = backup_dir
        info["manifest_format"] = fmt
        info["unfinished"] = not completion.finished
        info["openable"] = completion.openable
        if not completion.finished:
            info["unfinished_signs"] = completion.signs

        # Size is computed lazily via get_backup_size() to keep list_backups fast.
        info["size_bytes"] = None
        info["size_gb"] = None

        return info

    @staticmethod
    def _status_date(backup_dir: str) -> Optional[datetime]:
        try:
            with open(os.path.join(backup_dir, "Status.plist"), "rb") as f:
                date = plistlib.load(f).get("Date")
        except Exception:  # missing, empty or damaged: no date
            return None
        return date if isinstance(date, datetime) else None

    @staticmethod
    def _norm_udid(udid: str) -> str:
        """Normalise a UDID for comparison: strip dashes, lowercase."""
        return udid.replace("-", "").lower()

    def _find_backup_in_subdirs(self, parent_dir: str, udid: str) -> Optional[dict]:
        """Find the backup for *udid* one level below *parent_dir*.

        Prefers the subfolder whose Info.plist UDID (or folder name) matches;
        falls back to the first backup found only when none match. Among
        those, one with something to open comes before one that stopped too
        early to have anything.
        """
        norm = self._norm_udid(udid or "")
        matches, others = [], []
        for entry in sorted(os.scandir(parent_dir), key=lambda e: e.name):
            if not entry.is_dir():
                continue
            info = self._read_backup_info(entry.path)
            if not info:
                continue
            if norm and norm in (self._norm_udid(info.get("udid") or ""), self._norm_udid(entry.name)):
                matches.append(info)
            else:
                others.append(info)
        # One iPhone can have several here (backup_beside.py): the newest.
        matches.sort(key=lambda b: str(b.get("last_backup") or ""), reverse=True)
        for candidates in (matches, others):
            if candidates:
                return next((b for b in candidates if b["openable"]), candidates[0])
        return None

    def open_backup(self, udid: str, password: Optional[str] = None,
                    backup_dir: Optional[str] = None) -> dict:
        """
        Open a backup for reading. Decrypts if encrypted and password provided.
        Accepts an optional backup_dir to skip re-scanning — important when the
        backup was found via a custom/browse path or a non-default location.
        """
        _tlog(f"open_backup called: udid={udid!r} backup_dir={backup_dir!r}")
        backup_info = None
        norm_udid = self._norm_udid(udid)

        # Fast path: use the provided directory directly.
        # When backup_dir is explicitly supplied (e.g. immediately after
        # creating a backup), trust it unconditionally — do NOT reject on a
        # UDID mismatch because pymobiledevice3 may format UDIDs differently
        # from what iTunes writes into Info.plist.
        if backup_dir and os.path.isdir(backup_dir):
            self._ensure_readable(backup_dir)
            _tlog("open_backup fast-path: dir exists, reading backup info")
            backup_info = self._read_backup_info(backup_dir)
            _tlog(f"open_backup fast-path: _read_backup_info returned {'OK' if backup_info else 'None'}")

            if not backup_info:
                # Safety net: scan one level deep in case the caller pointed
                # at the parent directory rather than the backup itself.
                try:
                    backup_info = self._find_backup_in_subdirs(backup_dir, udid)
                    if backup_info:
                        _tlog(f"open_backup fast-path fallback: found in subdir {backup_info['backup_dir']!r}")
                except Exception as exc:
                    _tlog(f"open_backup fast-path fallback scan error: {exc}")

            if backup_info:
                _tlog(
                    f"open_backup fast-path OK: dir={backup_dir!r} "
                    f"udid_param={udid!r} udid_plist={backup_info.get('udid')!r}"
                )
            else:
                _tlog(
                    f"open_backup fast-path MISS: dir={backup_dir!r} "
                    f"udid_param={udid!r} — no Manifest.db or Manifest.mbdb at this path or one level deep"
                )
        elif backup_dir:
            _tlog(f"open_backup: backup_dir supplied but is not a directory: {backup_dir!r}")

        # Slow path: scan all default locations. With a folder given, only to learn whether it's one
        # the system won't let us read.
        blocked = []
        if not backup_info:
            _tlog(f"open_backup slow-path: scanning default backup locations for udid={udid!r}")
            all_backups = self.list_backups()
            _tlog(f"open_backup slow-path: found {len(all_backups['backups'])} backup(s) in default dirs")
            blocked = all_backups["permission_denied"]
            if backup_dir:
                # That folder's backup or none: another of the same iPhone isn't the one that was
                # chosen (each has its own row, with its folder, on the home screen: OE-404)
                same_iphone = []
                blocked = [b for b in blocked if os.path.normpath(backup_dir).startswith(os.path.normpath(b))]
            else:
                same_iphone = [b for b in all_backups["backups"] if self._norm_udid(b["udid"]) == norm_udid]
            if same_iphone:
                backup_info = next((b for b in same_iphone if b["openable"]), same_iphone[0])
                _tlog(f"open_backup slow-path: matched udid in {backup_info['backup_dir']!r}")

        if not backup_info:
            _tlog(f"open_backup FAILED: backup not found for udid={udid!r} backup_dir={backup_dir!r}")
            if blocked:
                # Most likely it's in a folder we weren't allowed to read.
                raise self._permission_error(blocked[0])
            raise self._missing_error(backup_dir)

        # Ensure udid is always present — _read_backup_info falls back to the
        # directory name when Info.plist is absent, but guard here as well.
        if not backup_info.get("udid"):
            _tlog(f"open_backup: backup_info missing udid, filling from param: {udid!r}")
            backup_info["udid"] = udid

        backup_dir = backup_info["backup_dir"]
        encrypted = backup_info["encrypted"]

        # A backup that stopped partway opens with whatever arrived (the app says it didn't
        # finish), unless there's nothing to open.
        if backup_info.get("unfinished"):
            _tlog(f"open_backup: this backup didn't finish: {backup_info.get('unfinished_signs')}")
            problem = backup_status.check(backup_dir).problem
            if problem:
                raise RuntimeError(problem)

        # Surface the same "needs password" sentinel response openextract has
        # always returned BEFORE delegating to ios-backup-core (which raises).
        if encrypted and not password:
            return {
                "status": "password_required",
                "info": backup_info,
            }

        # Delegate passphrase validation + EncryptedBackup construction for
        # encrypted backups to ios-backup-core (which decrypts iOS 9-and-earlier
        # backups itself). It raises ValueError on bad password ("Failed to
        # decrypt backup: ...") and RuntimeError if the optional
        # iphone-backup-decrypt extra is missing. An unencrypted backup needs
        # neither.
        # Before the keys and list of files are read, so a change from then on is noticed.
        opened_as = older_backups.identity(backup_dir)
        decrypted_backup = None
        if encrypted:
            decrypted_backup = open_local_backup(backup_dir, password=password)._decrypted_backup
            _speed_up_file_lookups(decrypted_backup)

        # OpenBackup keeps get_manifest_db() and the overridden plain-attribute
        # properties for backward compatibility.
        backup = OpenBackup(
            backup_dir=backup_dir,
            udid=udid,
            info=backup_info,
            encrypted=encrypted,
            decrypted_backup=decrypted_backup,
        )
        backup.opened_as = opened_as
        if not encrypted:
            # Read the backup's list of files now (an iOS 9 one is turned into a database),
            # so a damaged one fails here with a clear message instead of every screen coming
            # up empty. (Opening an encrypted one above has already read it.)
            t_mb = time.perf_counter()
            try:
                backup.check_manifest()
            except ValueError:
                backup.close()
                raise
            _tlog(f"open_backup read the list of files: {time.perf_counter()-t_mb:.3f}s")

        # Opening a backup again replaces the earlier one; release its files.
        self.close_backup(backup_info["udid"])
        self._open_backups[self._norm_udid(backup_info["udid"])] = backup

        # For encrypted backups, pre-decrypt the most-accessed files now so that
        # list_conversations / get_messages don't stall on first use.
        # Unencrypted get_file is a fast hash lookup — no pre-warm needed.
        if encrypted:
            t_pw = time.perf_counter()
            for path, domain in _PREWARM_FILES:
                t_f = time.perf_counter()
                result = backup.get_file(path, domain)
                _tlog(f"open_backup prewarm {path}: {time.perf_counter()-t_f:.3f}s {'OK' if result else 'MISSING'}")
            _tlog(f"open_backup prewarm total={time.perf_counter()-t_pw:.3f}s")

        _tlog(f"open_backup SUCCESS: udid={udid!r} backup_dir={backup_dir!r} encrypted={encrypted}")
        return {
            "status": "open",
            "info": backup_info,
        }

    def validate_password(self, udid: str, password: str,
                          backup_dir: Optional[str] = None) -> dict:
        """Fast check: is this passphrase correct for the encrypted backup?

        Only decrypts the keybag / manifest — does NOT create an OpenBackup or
        prewarm any files, so it returns in under a second.
        """
        # Resolve the backup directory (same logic as open_backup fast-path)
        if backup_dir and os.path.isdir(backup_dir):
            self._ensure_readable(backup_dir)
            info = self._read_backup_info(backup_dir)
            if not info:
                info = self._find_backup_in_subdirs(backup_dir, udid)
                if info:
                    backup_dir = info["backup_dir"]
        else:
            info = None
            for b in self.list_backups()["backups"]:
                if self._norm_udid(b["udid"]) == self._norm_udid(udid):
                    info = b
                    backup_dir = b["backup_dir"]
                    break

        if not info:
            return {"valid": False, "error": "Backup not found"}
        if not info.get("encrypted"):
            return {"valid": True}
        if not HAS_DECRYPT:
            return {"valid": False, "error": "Decryption library not installed"}

        # ios-backup-core's open_local_backup() validates the passphrase by
        # querying the decrypted manifest, then raises ValueError on failure.
        try:
            open_local_backup(backup_dir, password=password)
            return {"valid": True}
        except Exception:
            return {"valid": False, "error": "Incorrect password"}

    def get_backup_size(self, backup_dir: str) -> dict:
        """
        Return the total size of a backup directory.
        Results are cached in ~/.openextract/size_cache.json keyed by backup_dir
        and the mtime of Manifest.db (Manifest.mbdb for iOS 9 and earlier), so
        repeated calls are instant.
        """
        manifest = os.path.join(backup_dir, "Manifest.db")
        # iOS 9 and earlier (Manifest.mbdb) kept the files directly in the folder.
        flat = not os.path.exists(manifest)
        if flat:
            manifest = os.path.join(backup_dir, "Manifest.mbdb")
        try:
            mtime = os.path.getmtime(manifest)
        except OSError:
            mtime = 0.0

        cache = _load_size_cache()
        key = backup_dir
        entry = cache.get(key)
        if entry and entry.get("mtime") == mtime:
            return {"size_bytes": entry["size_bytes"], "size_gb": entry["size_gb"]}

        # Compute by scanning one level of hex subdirs, or for iOS 9 and
        # earlier the files directly in the folder.
        total_size = 0
        try:
            for entry_dir in os.scandir(backup_dir):
                if entry_dir.is_dir() and len(entry_dir.name) == 2:
                    for f in os.scandir(entry_dir.path):
                        if f.is_file():
                            total_size += f.stat().st_size
                elif flat and entry_dir.is_file():
                    total_size += entry_dir.stat().st_size
        except Exception:
            pass

        size_gb = round(total_size / (1024 ** 3), 2)
        cache[key] = {"mtime": mtime, "size_bytes": total_size, "size_gb": size_gb}
        _save_size_cache(cache)
        return {"size_bytes": total_size, "size_gb": size_gb}

    def open_backups(self) -> list:
        return list(self._open_backups.values())

    def open_backup_if_any(self, udid) -> Optional[OpenBackup]:
        """The backup open as ``udid``, or None (never raises: for things done around a request)."""
        if not isinstance(udid, str):
            return None
        return self._open_backups.get(self._norm_udid(udid))

    def get_open_backup(self, udid: str) -> OpenBackup:
        """Get an already-opened backup by UDID.

        Raises a ValueError for people when its folder has gone since it was
        opened: a drive unplugged, or back under another name after the computer
        slept, or the folder moved. Reading on would find no files at all, and
        every screen would say its things aren't in the backup (in-app report
        OE-245: "There are no voice memos in this backup to save").
        """
        key = self._norm_udid(udid)
        if key not in self._open_backups:
            raise ValueError(f"Backup not open: {udid}. Call open_backup first.")
        backup = self._open_backups[key]
        if not os.path.isdir(backup.backup_dir):
            raise self._gone_error(backup.backup_dir)
        return backup

    @staticmethod
    def _gone_error(backup_dir: str) -> ValueError:
        """User-facing error for an open backup whose folder isn't there any more."""
        return ValueError(
            f"OpenExtract can't reach this backup now. It was in {backup_dir}, "
            "and that folder isn't there any more. If it's on an external drive, plug the drive in "
            "and try again. If the folder was moved or renamed, go back to Your backups and open it again."
        )

    def read_error(self, udid) -> str:
        """What to say when reading an open backup's database failed with SQLite's "disk I/O error".

        Its folder gone: what get_open_backup says. Otherwise the drive failed
        a read, and ios-backup-core has already opened the database again and
        tried once more (in-app report OE-337).
        """
        backup = self.open_backup_if_any(udid)
        if backup is not None and not os.path.isdir(backup.backup_dir):
            return str(self._gone_error(backup.backup_dir))
        return DRIVE_READ_ERROR

    def close_backup(self, udid: str) -> None:
        """Close an opened backup, releasing its database handles and temp files."""
        backup = self._open_backups.pop(self._norm_udid(udid), None)
        if backup is not None:
            backup.close()
