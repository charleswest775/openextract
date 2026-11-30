"""
A new backup never goes into a folder that holds one.

pymobiledevice3's Mobilebackup2Service.backup(full=True) empties <folder>/<udid>/Manifest.plist and
rewrites Info.plist and Status.plist before the iPhone has even asked for its passcode. The first
holds an encrypted backup's keys, so up to 0.18.0 any try that failed left the backup already there
locked for good.

Saving those files and putting them back wouldn't be enough: near the end the iPhone replaces the
backup's files one at a time, each with a new key, and the old keys can't read those. Swapping the
new backup in and deleting the old isn't safe either: nothing here can prove the new one can be
unlocked, or that the old one had nothing the iPhone has since lost (it may have been erased, or
handed down). So a backup never writes to, renames or deletes one that's already there:

    <folder>/<udid>/                      the backup already there
    <folder>/OpenExtract-new/<udid>/      the try
    <folder>/<udid>-20261121-190512/      the try, renamed once the iPhone has reported success

That name is the one iTunes gives a backup it archives. A try that fails, is killed or loses power
has touched nothing else, so there's nothing to put back on the next launch. If it can't be renamed
(Windows won't while another program has a file in it open) it stays where it is, and is listed.

A try with nothing of a backup in it yet is written over by the next, as a first backup's is. One
that has something (its list of files, keys or stored files) is a backup like any other: the next
try goes into OpenExtract-new-2, and so on.

While there's a backup under either of the other names the next gets a dated name too, even if
<folder>/<udid> has gone to the Trash (older_backups.py): putting that back would otherwise merge
it into a newer backup.

While files arrive this takes no more room than before: in a full backup every file lands in
Snapshot before any old one is replaced. It's afterwards that both backups stay on the drive.

When the last backup of this iPhone here finished, the try starts as a copy of it, made of hard
links where the drive allows, and the iPhone sends only what changed (backup_incremental.py). The
two backups then share every file that didn't change. Such a try that stops before the iPhone has
sent its new list of files is removed, not kept: what it lists is the last backup again.
"""

from __future__ import annotations

import errno
import os
import re
import time

import backup_incremental
import backup_status

# Short: Windows paths stop at 260 characters.
WORK_DIR = "OpenExtract-new"
_WORK_DIR_RE = re.compile(re.escape(WORK_DIR) + r"(?:-\d+)?")

# Windows won't rename a folder while any file in it is open, as antivirus and the Search indexer
# have files that were just written.
RENAME_WAIT_S = 20.0
_RENAME_RETRY_S = 0.5

_INDEX_OR_STORED_RE = re.compile(r"manifest\.db|manifest\.mbdb|[0-9a-f]{40}", re.IGNORECASE)
_HEX_DIR_RE = re.compile(r"[0-9a-f]{2}", re.IGNORECASE)
_CLUTTER = frozenset({".DS_Store", "desktop.ini", "Thumbs.db"})
_UDID_RE = re.compile(r"[0-9A-Za-z-]+")

INVALID_ID = "Your iPhone didn't give a valid ID. Unplug it, plug it back in, then try again."
NOT_WHOLE = (
    "Your iPhone said the backup had finished, but the new backup isn't complete, so it can't be "
    "relied on. Try again."
)


def _quiet(_msg: str) -> None:
    pass


def holds_a_backup(folder: str) -> bool:
    """
    folder holds something of a backup that a try would destroy: a list of files (in place, or in
    Snapshot waiting to be moved), keys, or stored files. False for what a try that stopped early
    leaves. True if it can't tell.
    """
    try:
        with os.scandir(folder) as entries:
            for entry in entries:
                name = entry.name
                if _INDEX_OR_STORED_RE.fullmatch(name):
                    return True
                if name == "Manifest.plist" and entry.stat().st_size > 0:
                    return True
                if name == backup_status.SNAPSHOT_DIR and os.path.lexists(os.path.join(entry.path, "Manifest.db")):
                    return True
                if _HEX_DIR_RE.fullmatch(name) and entry.is_dir():
                    with os.scandir(entry.path) as stored:
                        if any(f.name not in _CLUTTER and not f.name.startswith("._") for f in stored):
                            return True
    except FileNotFoundError:
        # Nothing there, unless it's a link to a drive that isn't plugged in, or something in
        # it went away while it was being read.
        return os.path.lexists(folder)
    except OSError:
        return True
    return False


def is_work_dir(name: str) -> bool:
    return _WORK_DIR_RE.fullmatch(name) is not None


def _other_backup_here(folder: str, udid: str) -> str:
    """
    A backup of this iPhone in folder under the other names backups here get: the newest
    <udid>-<date>-<time>, else one still in a work folder. "" if there's neither.
    """
    dated = re.compile(re.escape(udid) + r"-\d{8}-\d{6}(?:-\d+)?")
    try:
        with os.scandir(folder) as entries:
            found = [e.path for e in entries if dated.fullmatch(e.name) and holds_a_backup(e.path)]
    except OSError:
        return ""
    if found:
        return max(found)
    waiting = [p for p in unplaced(folder) if os.path.basename(p) == udid and holds_a_backup(p)]
    return max(waiting, default="")


def unplaced(folder: str) -> list[str]:
    """Folders that could be backups in folder's work folders: tries that weren't renamed."""
    found: list[str] = []
    try:
        with os.scandir(folder) as entries:
            works = [e.path for e in entries if is_work_dir(e.name) and e.is_dir()]
    except OSError:
        return found
    for work in works:
        try:
            with os.scandir(work) as entries:
                # A try seeded from the last backup that's no use is removed, never offered.
                found.extend(e.path for e in entries if e.is_dir() and not backup_incremental.is_disposable(e.path))
        except OSError:
            continue
    return sorted(found)


class Destination:
    """
    Where one backup is written.

        destination = Destination(output_dir)
        root = destination.prepare(udid)   # before anything is given the folder to write to
        ... the backup, into <root>/<udid> ...
        path = destination.finish()        # only once it has finished
        destination.close()                # always

    While `beside` is true, `earlier` is a backup that was already there, and nothing is written
    to it, then or later.
    """

    def __init__(self, output_dir: str, log=_quiet):
        self._output_dir = output_dir
        self._log = log
        self._new = ""
        self._named = ""  # <folder>/<udid>, which the new one's dated name starts with
        self.root = output_dir
        self.earlier = ""
        self.beside = False
        self._finished = False

    def prepare(self, udid: str) -> str:
        """The folder to give pymobiledevice3 as backup_directory. Asked again for each retry."""
        # The name comes from the device, and becomes part of a path.
        if not _UDID_RE.fullmatch(udid or ""):
            raise RuntimeError(INVALID_ID)
        self._named = self.earlier = os.path.join(self._output_dir, udid)
        self.beside = holds_a_backup(self._named)
        if not self.beside:
            other = _other_backup_here(self._output_dir, udid)
            if other:
                self.earlier, self.beside = other, True
        self.root, self._new = self._output_dir, self._named
        if not self.beside:
            return self.root
        n = 1
        while True:
            self.root = os.path.join(self._output_dir, WORK_DIR if n == 1 else f"{WORK_DIR}-{n}")
            self._new = os.path.join(self.root, udid)
            # lexists is False when it can't tell, so this ends: making the folder says why.
            if not os.path.lexists(self._new) or not holds_a_backup(self._new):
                break
            if backup_incremental.is_seeded(self._new):
                # A try that started from the last backup and didn't finish (a retry's, or one
                # the engine stopped during): removed if nothing in it is lost by starting again.
                backup_incremental.settle(self._new, self._log)
                if not os.path.lexists(self._new):
                    break
            n += 1
        self._log(f"the folder has a backup of this iPhone: backing up beside it, in {self._new!r}")
        return self.root

    @property
    def folder(self) -> str:
        """<root>/<udid>, where the try is written. Known once prepare() has been called."""
        return self._new

    def finish(self) -> str:
        """
        The new backup's folder, renamed to its own name beside the one already there. Raises if
        it isn't a whole backup, whatever the iPhone said.
        """
        if not self.beside:
            return self._new
        status = backup_status.check(self._new)
        if not status.finished or not status.openable:
            self._log(f"the iPhone reported success but the new backup isn't whole: {status.signs}")
            raise RuntimeError(NOT_WHOLE)
        backup_incremental.finished(self._new)
        self._finished = True
        name = dest = f"{self._named}-{time.strftime('%Y%m%d-%H%M%S')}"
        n = 1
        while os.path.lexists(dest):
            n += 1
            dest = f"{name}-{n}"
        return dest if self._rename(self._new, dest) else self._new

    def _rename(self, src: str, dst: str) -> bool:
        deadline = time.monotonic() + RENAME_WAIT_S
        while True:
            try:
                os.rename(src, dst)
                return True
            except OSError as e:
                busy = isinstance(e, PermissionError) or e.errno == errno.EBUSY
                if not busy or time.monotonic() >= deadline:
                    self._log(f"the new backup stays in {src!r}, as it couldn't be renamed: {e!r}")
                    return False
            time.sleep(_RENAME_RETRY_S)

    def close(self) -> None:
        if not self.beside:
            return
        if not self._finished:
            backup_incremental.settle(self._new, self._log)
        for folder in (self._new, self.root):
            try:
                os.rmdir(folder)  # only ever an empty one
            except OSError:
                pass
