"""
Store a file the iPhone sends more than once as one file with several names.

An iPhone or iPad counts every hard link and every APFS clone of a file at its full size when it
works out how much room a backup needs, and then really does send each one as its own file. A
device with a lot of cloned files (video and photo editing apps keep whole copies of a project as
clones) can ask for several times the space it uses: a 1 TB iPad holding 854 GB asked for more
than 4 TB free (OE-344). Apple's own app backs the same iPad up to a drive with 1.3 TB free.

So while the backup runs, each file that arrives is compared with the files already received
that have exactly the same size. When one has the same contents, the new name becomes a hard link
to it: the same file under two names, which takes the room of one. The backup reads exactly as
before, to OpenExtract and to anything else that opens it.

Only stored files (<xx>/<fileID>, or Snapshot/<xx>/<fileID> while the backup runs) of at least
MIN_SIZE are compared, and a file is only read back when another of exactly its size has
arrived, so most files are never read twice. An encrypted backup gives each file its own key, so
two copies of a file never match there and nothing is compared.

A hard link must never be written into in place, or both names would change. The DeviceLink is
guarded (backup_incremental.guard), so every file it writes, moves or copies is written as a new
file. On a drive that can't make hard links (FAT, exFAT, some network drives) the first failed
link turns this off and every file is kept as sent, as before.
"""

from __future__ import annotations

import hashlib
import os
import re
import stat
import tempfile
from typing import Callable, Optional

MIN_SIZE = 1 << 20  # 1 MiB: smaller files aren't worth reading back
_CHUNK = 1 << 20
_STORED_RE = re.compile(r"[0-9a-f]{40}", re.IGNORECASE)
# A file that already has this many names gets no more: NTFS allows 1024 per file.
_MAX_LINKS = 1000


def _quiet(_msg: str) -> None:
    pass


def links_work(folder: str) -> bool:
    """Whether the drive folder is on can give a file a second name (a hard link)."""
    try:
        os.makedirs(folder, exist_ok=True)
        fd, first = tempfile.mkstemp(prefix=".openextract-link-test-", dir=folder)
        os.close(fd)
    except OSError:
        return False
    second = first + "-2"
    try:
        os.link(first, second)
        return os.stat(first).st_nlink >= 2
    except (OSError, NotImplementedError, AttributeError):
        return False
    finally:
        for path in (second, first):
            try:
                os.unlink(path)
            except OSError:
                pass


def _digest(path: str) -> str:
    h = hashlib.blake2b(digest_size=32)
    with open(path, "rb") as f:
        while chunk := f.read(_CHUNK):
            h.update(chunk)
    return h.hexdigest()


class Repeats:
    """Links each file that arrives with the same contents as an earlier one (see the module)."""

    def __init__(self, log: Callable[[str], None] = _quiet):
        self._log = log
        self._by_size: dict[int, list[str]] = {}
        self._size_of: dict[str, int] = {}  # every path in _by_size, for moves
        # path -> (inode, size, mtime_ns, digest), so a file is read at most once
        self._digests: dict[str, tuple[int, int, int, str]] = {}
        self.enabled = True
        self.linked = 0
        self.bytes_saved = 0
        self.compared = 0

    def attach(self, dl) -> bool:
        """Has dl report each file it receives, moves or copies. False if this DeviceLink can't."""
        try:
            from pymobiledevice3.safe_paths import resolve_device_path
        except ImportError:
            return False
        if not hasattr(dl, "post_file_receive") or not hasattr(dl, "root_path"):
            return False
        root = dl.root_path
        before = dl.post_file_receive

        def received(name, other):
            if before is not None:
                before(name, other)
            try:
                path = str(resolve_device_path(root, name))
                source = None
                try:
                    source = str(resolve_device_path(root, other))
                except Exception:
                    pass  # a device-side name ("HomeDomain/..."), not a path in the backup
                self.arrived(path, moved_from=source)
            except Exception as e:  # this must never stop a backup
                self._log(f"couldn't compare a received file: {e!r}")

        dl.post_file_receive = received
        return True

    def arrived(self, path: str, moved_from: Optional[str] = None) -> None:
        """Called once the file at path is complete: after an upload, a move or a copy."""
        if (moved_from and moved_from != path and moved_from in self._size_of
                and not os.path.lexists(moved_from)):
            self._rename(moved_from, path)
            return
        if not self.enabled or not _STORED_RE.fullmatch(os.path.basename(path)):
            return
        try:
            st = os.lstat(path)
        except OSError:
            return
        if not stat.S_ISREG(st.st_mode) or st.st_size < MIN_SIZE:
            return
        if path in self._size_of:
            self._forget(path)  # written again: what was known about it is out of date
        same_size = self._by_size.setdefault(st.st_size, [])
        if same_size:
            digest = self._digest_of(path, st)
            for earlier in list(same_size):
                try:
                    est = os.stat(earlier)
                except OSError:
                    self._forget(earlier)
                    continue
                if est.st_size != st.st_size:
                    self._forget(earlier)
                    continue
                if (est.st_dev, est.st_ino) == (st.st_dev, st.st_ino):
                    return
                if est.st_nlink >= _MAX_LINKS:
                    continue
                self.compared += 1
                if self._digest_of(earlier, est) == digest and self._link(earlier, path):
                    self.linked += 1
                    self.bytes_saved += st.st_size
                    return
        same_size.append(path)
        self._size_of[path] = st.st_size

    def _rename(self, old: str, new: str) -> None:
        if new in self._size_of:
            self._forget(new)  # moved over a file that was there
        size = self._size_of.pop(old)
        paths = self._by_size[size]
        paths[paths.index(old)] = new
        self._size_of[new] = size
        if old in self._digests:
            self._digests[new] = self._digests.pop(old)

    def _forget(self, path: str) -> None:
        size = self._size_of.pop(path, None)
        if size is not None:
            self._by_size[size].remove(path)
        self._digests.pop(path, None)

    def _digest_of(self, path: str, st: os.stat_result) -> str:
        known = self._digests.get(path)
        if known and known[:3] == (st.st_ino, st.st_size, st.st_mtime_ns):
            return known[3]
        digest = _digest(path)
        self._digests[path] = (st.st_ino, st.st_size, st.st_mtime_ns, digest)
        return digest

    def _link(self, earlier: str, path: str) -> bool:
        """Makes path a second name for earlier. False, and the file kept as sent, if it can't."""
        temp = path + ".openextract-link"
        try:
            if os.path.lexists(temp):
                os.unlink(temp)
            os.link(earlier, temp)
            os.replace(temp, path)
        except (OSError, NotImplementedError) as e:
            try:
                os.unlink(temp)
            except OSError:
                pass
            self.enabled = False
            self._log(f"can't link repeated files on this drive, so each is kept as sent: {e!r}")
            return False
        self._digests.pop(path, None)
        return True

    def summary(self) -> str:
        return (f"{self.linked} repeated files stored once ({self.bytes_saved / 1e9:.1f} GB saved, "
                f"{self.compared} compared)")
