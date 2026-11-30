"""
Back up only what changed since the last backup.

An iPhone does an incremental backup by itself when the folder it's given already holds its last
backup: it reads that backup's Status.plist, Manifest.plist and Manifest.db, sends only the files
that are new or changed, and asks the computer to remove the ones it no longer has. The rest stay
as they are. A backup of a phone that changed little since then takes minutes instead of hours.

But a backup is never written into a folder that already holds one (backup_beside.py). So the new
backup's folder is seeded with the last backup first:

    <folder>/<udid>-20261121-190512/        the last backup, never written to
    <folder>/OpenExtract-new/<udid>/        the try, seeded from it, then given to the iPhone

  - Its own files (Info.plist, Status.plist, Manifest.plist, Manifest.db and the rest at the top)
    are copied: pymobiledevice3 writes Info.plist and Status.plist in place before the backup
    starts, and the iPhone replaces the others.
  - Its stored files (<xx>/<fileID>) are hard links where the drive allows it, copies where it
    doesn't (FAT and exFAT drives). A link takes no room, and the backup that stays and the one
    that's kept share each file that didn't change, so keeping both takes little more room than
    one. Either can go to the Trash later without touching the other.

A hard link is the same file under two names, so writing into one in place would change the last
backup too. Nothing writes into a stored file in place on its own: the iPhone sends a changed file
to Snapshot/<xx>/<fileID> and moves it over the old one. But pymobiledevice3 opens a file it
receives with open(..., "wb"), which writes into whatever is at that name, and on Windows moving
onto a file that's already there falls back to copying into it. guard() has the DeviceLink remove
whatever is at a destination before it writes there, so the link is broken and the last backup
keeps its own file. A removed name is what a rename onto it would have done anyway.

If anything goes wrong while seeding, the try's folder is emptied and the backup is a full one,
as before. The iPhone decides for itself whether it can do an incremental backup from what it
reads: if not (it was erased or restored, or its backup password changed), it sends everything,
and the result is a full backup that cost no more than one.

A seeded try that stops before the iPhone has sent its new list of files (Manifest.db) is no use
to anyone: what it lists is the last backup, and the new files that arrived aren't listed. It's
removed when the try fails (backup_beside.Destination.close), and if the engine stopped before it
could, by the next backup (Destination.prepare). One that got as far as the new list is kept, as a
full backup's try is: on an iPhone that's dying it may be the newest copy there is. SEED_MARKER
says which tries were seeded, and which Manifest.db they started with; it goes once the try has
finished or is kept.
"""

from __future__ import annotations

import json
import os
import plistlib
import re
import shutil
import stat
import time
from typing import Callable, Optional

import backup_status

SEED_MARKER = "openextract-seeded.json"
_STORED_DIR_RE = re.compile(r"[0-9a-f]{2}", re.IGNORECASE)
_STORED_RE = re.compile(r"[0-9a-f]{40}", re.IGNORECASE)
_DATED_RE = r"(?:-\d{8}-\d{6}(?:-\d+)?)?"
# Not carried into the try: each try writes its own marker, and Snapshot is a try's working folder.
_NOT_COPIED = frozenset({backup_status.MARKER_FILE, backup_status.MARKER_FILE + ".tmp", SEED_MARKER,
                         backup_status.SNAPSHOT_DIR})
# Room to leave on the drive when stored files have to be copied rather than linked.
_COPY_MARGIN = 1.1
# How often seeding reports how far along it is.
_PROGRESS_EVERY_S = 0.5


def _quiet(_msg: str) -> None:
    pass


def is_encrypted(backup_dir: str) -> Optional[bool]:
    """What the backup's Manifest.plist says, or None if it can't be read."""
    try:
        with open(os.path.join(backup_dir, "Manifest.plist"), "rb") as f:
            manifest = plistlib.load(f)
    except Exception:
        return None
    value = manifest.get("IsEncrypted") if isinstance(manifest, dict) else None
    return value if isinstance(value, bool) else None


def last_backup(output_dir: str, udid: str) -> str:
    """
    The newest backup of this iPhone in output_dir that finished and can be opened, under any name
    backups get there (<udid>, <udid>-<date>-<time>). "" if there's none. One still in a work
    folder isn't used: it may be a try another program is writing.
    """
    named = re.compile(re.escape(udid) + _DATED_RE)
    found: list[tuple[float, str]] = []
    try:
        with os.scandir(output_dir) as entries:
            candidates = [e.path for e in entries if named.fullmatch(e.name) and e.is_dir(follow_symlinks=False)]
    except OSError:
        return ""
    for folder in candidates:
        manifest_db = os.path.join(folder, "Manifest.db")
        try:
            when = os.stat(manifest_db).st_mtime
        except OSError:
            continue  # iOS 9 and earlier (Manifest.mbdb) are too old for the iPhone to build on
        status = backup_status.check(folder)
        if status.finished and status.openable and status.is_backup:
            found.append((when, folder))
    return max(found)[1] if found else ""


def _size_of_stored(folder: str) -> int:
    total = 0
    for entry in os.scandir(folder):
        if _STORED_DIR_RE.fullmatch(entry.name) and entry.is_dir(follow_symlinks=False):
            for item in os.scandir(entry.path):
                if item.is_file(follow_symlinks=False):
                    total += item.stat(follow_symlinks=False).st_size
    return total


class Seeded:
    """What seed() did: how the stored files got there, and from which backup."""

    def __init__(self, source: str, target: str, linked: int, copied: int):
        self.source = source
        self.linked = linked
        self.copied = copied
        self._index = _identity(os.path.join(target, "Manifest.db"))

    def index_unchanged(self, folder: str) -> bool:
        """
        folder's Manifest.db is still the one copied from the last backup: the iPhone never put its
        own in place, so the try didn't finish, however recent the copy's time.
        """
        return self._index is not None and _identity(os.path.join(folder, "Manifest.db")) == self._index


def _identity(path: str) -> Optional[list]:
    try:
        st = os.stat(path)
    except OSError:
        return None
    return [st.st_ino, st.st_size, st.st_mtime_ns]


def seed(source: str, target: str, log: Callable[[str], None] = _quiet,
         on_progress: Callable[[int, int], None] = lambda done, total: None) -> Optional[Seeded]:
    """
    Fills target (the try's <root>/<udid>, empty or missing) with the backup in source, as the
    module's docstring says. Returns None, with target emptied, if it couldn't: the backup is then
    a full one. Never writes to source.
    """
    try:
        os.makedirs(target, exist_ok=True)
        _write_seed_marker(target, source)
        stored_dirs: list[tuple[str, list[str]]] = []
        for entry in os.scandir(source):
            if entry.name in _NOT_COPIED:
                continue
            st = entry.stat(follow_symlinks=False)
            if stat.S_ISREG(st.st_mode):
                shutil.copy2(entry.path, os.path.join(target, entry.name))
            elif stat.S_ISDIR(st.st_mode) and _STORED_DIR_RE.fullmatch(entry.name):
                names = [i.name for i in os.scandir(entry.path)
                         if _STORED_RE.fullmatch(i.name) and i.is_file(follow_symlinks=False)]
                stored_dirs.append((entry.name, names))
            # Anything else isn't part of a backup the iPhone reads, and stays behind.
        total = sum(len(names) for _, names in stored_dirs)
        linking = True
        linked = copied = done = 0
        last_report = 0.0
        for xx, names in stored_dirs:
            os.makedirs(os.path.join(target, xx), exist_ok=True)
            for name in names:
                src, dst = os.path.join(source, xx, name), os.path.join(target, xx, name)
                if linking:
                    try:
                        os.link(src, dst, follow_symlinks=False)
                        linked += 1
                    except OSError as e:
                        # The drive can't hold links (FAT, exFAT, some network drives): copy the rest,
                        # if there's room for them.
                        log(f"can't link the last backup's files here ({e!r}): copying them instead")
                        linking = False
                        needed = int(_size_of_stored(source) * _COPY_MARGIN)
                        free = shutil.disk_usage(target).free
                        if free < needed:
                            log(f"not enough room to copy the last backup ({free} free, {needed} needed): "
                                f"making a full backup")
                            discard(target, log)
                            return None
                if not linking:
                    shutil.copy2(src, dst)
                    copied += 1
                done += 1
                now = time.monotonic()
                if now - last_report >= _PROGRESS_EVERY_S:
                    last_report = now
                    on_progress(done, total)
        on_progress(total, total)
        _write_seed_marker(target, source, _identity(os.path.join(target, "Manifest.db")))
    except OSError as e:
        log(f"couldn't start from the last backup ({e!r}): making a full backup")
        discard(target, log)
        return None
    log(f"started from the last backup, {source!r}: {linked} files linked, {copied} copied")
    return Seeded(source, target, linked, copied)


def _write_seed_marker(target: str, source: str, index: Optional[list] = None) -> None:
    with open(os.path.join(target, SEED_MARKER), "w", encoding="utf-8") as f:
        json.dump({"app": "OpenExtract", "seeded_from": source, "at": time.time(), "manifest_db": index},
                  f, indent=2)
        f.write("\n")


def is_seeded(folder: str) -> bool:
    """A try seeded from the last backup that hasn't finished, or been kept."""
    return os.path.isfile(os.path.join(folder, SEED_MARKER))


def _new_index_arrived(folder: str) -> bool:
    """The iPhone has sent its own Manifest.db to the seeded try in folder. True if it can't tell."""
    if os.path.lexists(os.path.join(folder, backup_status.SNAPSHOT_DIR, "Manifest.db")):
        return True
    try:
        with open(os.path.join(folder, SEED_MARKER), encoding="utf-8") as f:
            seeded_with = json.load(f).get("manifest_db")
    except (OSError, ValueError, AttributeError):
        return True
    if seeded_with is None:
        return False  # seeding hadn't finished: the iPhone hadn't been asked for anything yet
    if not isinstance(seeded_with, list):
        return True
    return _identity(os.path.join(folder, "Manifest.db")) != seeded_with


def is_disposable(folder: str) -> bool:
    """A seeded try that stopped before the iPhone sent its new list of files: removed, never offered."""
    return is_seeded(folder) and not _new_index_arrived(folder)


def settle(folder: str, log: Callable[[str], None] = _quiet) -> None:
    """For a seeded try that didn't finish: removes it if it's no use, or keeps it as a backup."""
    if not is_seeded(folder):
        return
    if is_disposable(folder):
        discard(folder, log)
    else:
        log(f"the try that started from the last backup got the iPhone's new list of files: kept, {folder!r}")
        finished(folder)


def finished(folder: str) -> None:
    """The try has finished, or is kept: it's a backup of its own now."""
    try:
        os.remove(os.path.join(folder, SEED_MARKER))
    except FileNotFoundError:
        pass


def discard(folder: str, log: Callable[[str], None] = _quiet) -> None:
    """
    Removes a seeded try. Its stored files are links to (or copies of) the last backup's, or files
    the iPhone sent this time, so removing them leaves the last backup as it was.
    """
    try:
        shutil.rmtree(folder)
    except FileNotFoundError:
        pass
    except OSError as e:
        log(f"couldn't remove the try that started from the last backup, {folder!r}: {e!r}")


# ── Keeping the last backup's files out of the try's writes ──────────────────

def _clear(path) -> None:
    """Removes the file at path, if there is one, so what's written there is a new file."""
    try:
        st = os.lstat(path)
    except OSError:
        return
    if not stat.S_ISDIR(st.st_mode):
        os.unlink(path)


def guard(dl) -> bool:
    """
    Has a pymobiledevice3 DeviceLink write each file it receives, moves or copies as a new file,
    never into one already at that name (see the module's docstring). False if this
    pymobiledevice3 doesn't work as expected, and the backup mustn't start from the last one.
    """
    from pymobiledevice3.safe_paths import resolve_device_path

    handlers = getattr(dl, "_dl_handlers", None)
    preserve_file = getattr(dl, "preserve_file", None)
    if not isinstance(handlers, dict) or preserve_file is None:
        return False
    move_items = handlers.get("DLMessageMoveItems")
    copy_item = handlers.get("DLMessageCopyItem")
    if move_items is None or copy_item is None:
        return False
    root = dl.root_path

    def preserving(file_name, device_name):
        keep = preserve_file(file_name, device_name)
        # Written either way: the file, or an empty placeholder for one that's left out.
        _clear(resolve_device_path(root, file_name))
        return keep

    async def moving(message):
        for src, dst in dict(message[1]).items():
            # pymobiledevice3 skips a move whose file isn't there, and then what's at dst stays.
            if src != dst and os.path.lexists(resolve_device_path(root, src)):
                _clear(resolve_device_path(root, dst))
        return await move_items(message)

    async def copying(message):
        if message[1] != message[2] and os.path.lexists(resolve_device_path(root, message[1])):
            _clear(resolve_device_path(root, message[2]))
        return await copy_item(message)

    dl.preserve_file = preserving
    handlers["DLMessageMoveItems"] = moving
    handlers["DLMessageCopyItem"] = copying
    return True
