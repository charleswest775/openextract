"""A copy of a generated backup with most of its databases damaged, for the end-to-end suite "damaged".

Each in a way backups get damaged: emptied or cut off by a copy that stopped, missing from the folder,
or overwritten. Voicemail is left whole, so the calls known from their voicemails are there without the
call history, and the photos are in their folder without the library.
"""

import hashlib
import os
import shutil
from pathlib import Path

JUNK = bytes(range(256)) * 64

DAMAGED = {
    ("HomeDomain", "Library/SMS/sms.db"): "emptied",
    ("HomeDomain", "Library/AddressBook/AddressBook.sqlitedb"): "cut",
    ("AppDomainGroup-group.com.apple.notes", "NoteStore.sqlite"): "missing",
    ("HomeDomain", "Library/CallHistoryDB/CallHistory.storedata"): "junk",
    ("HomeDomain", "Library/Safari/History.db"): "junk",
    ("CameraRollDomain", "Media/PhotoData/Photos.sqlite"): "junk",
}


def make_damaged_copy(source: Path, target: Path) -> Path:
    """``target``: ``source`` with its files hard-linked, and DAMAGED's replaced. ``source`` stays as it is."""
    def link(file, to):
        try:
            os.link(file, to)
        except OSError:  # another drive, or one without hard links
            shutil.copyfile(file, to)
        return to
    shutil.copytree(source, target, copy_function=link)
    for (domain, path), how in DAMAGED.items():
        file_id = hashlib.sha1(f"{domain}-{path}".encode()).hexdigest()
        stored = target / file_id[:2] / file_id
        data = stored.read_bytes()
        stored.unlink()  # the link, before anything is written: the source has the same file
        if how != "missing":
            stored.write_bytes({"emptied": b"", "cut": data[:len(data) // 2 // 16 * 16], "junk": JUNK}[how])
    return target
