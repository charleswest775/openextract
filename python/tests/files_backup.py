"""A backup with files in the iPhone's Files app (On My iPhone), for the engine's tests and the
end-to-end suite. Everything in it is made up.

The files hold the cases that matter: folders in folders, a name with characters LIKE and
Windows treat specially, two names that differ only by case, one with no extension, an empty
one, a program (never opened from the app), and one in Recently Deleted.

    python python/tests/files_backup.py EINSTEIN_BACKUP DEST_DIR

writes a copy of a generated Einstein backup with them added, and prints its folder.
"""

from __future__ import annotations

import sqlite3
import sys
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import whatsapp_backup as wb  # noqa: E402

DOMAIN = "AppDomainGroup-group.com.apple.FileProvider.LocalStorage"
STORAGE = "File Provider Storage"
PLAIN_UDID = "00008120-00000000000F11E5"
ENCRYPTED_UDID = "00008030-00000000000F11E6"
PASSWORD = "test"
DEVICE_NAME = "Files test iPhone"
MODIFIED = datetime(2025, 6, 20, 16, 45, tzinfo=timezone.utc)

_PDF = b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"
# Path under File Provider Storage -> bytes
CONTENTS = {
    "Lease agreement.pdf": _PDF * 40,
    "empty.txt": b"",
    "Downloads/Parking permit.pdf": _PDF * 9,
    "Downloads/50%_off: June? (1).txt": b"Half off in June\n",
    "Downloads/setup.exe": b"MZ not really a program",
    "Trips/Budget.csv": b"Item,Cost\nTrain,48\nHotel,310\n",
    "Trips/Lisbon/Itinerary.txt": "Dia 1: Belém\n".encode(),
    "Trips/Lisbon/itinerary.txt": b"Day 2: Sintra\n",
    "Trips/Lisbon/README": b"Tickets are in Wallet\n",
    ".Trash/Old drafts/Draft 1.txt": b"Never mind\n",
}
# Folder, name, deleted: as listed, in order
LISTED = [
    ("", "empty.txt", False), ("", "Lease agreement.pdf", False),
    ("Downloads", "50%_off: June? (1).txt", False), ("Downloads", "Parking permit.pdf", False),
    ("Downloads", "setup.exe", False),
    ("Trips", "Budget.csv", False),
    ("Trips/Lisbon", "Itinerary.txt", False), ("Trips/Lisbon", "itinerary.txt", False), ("Trips/Lisbon", "README", False),
    ("Old drafts", "Draft 1.txt", True),
]


@dataclass
class Scenario:
    files: dict = field(default_factory=dict)  # (domain, relative path) -> bytes

    @staticmethod
    def contents(folder: str, name: str, deleted: bool) -> bytes:
        return CONTENTS["/".join(p for p in (".Trash" if deleted else "", folder, name) if p)]


def file_id(path: str) -> str:
    """The id list_files gives the file at ``path`` under File Provider Storage."""
    return wb.file_id(DOMAIN, f"{STORAGE}/{path}")


def build(_workdir=None) -> Scenario:
    files = {(DOMAIN, f"{STORAGE}/{path}"): data for path, data in CONTENTS.items()}
    files[(DOMAIN, f"{STORAGE}/.DS_Store")] = b"a Mac's folder settings"
    # Another app's own documents: not listed
    files[("AppDomain-com.example.player", "Documents/Movie.txt")] = b"private to that app"
    return Scenario(files)


def library_problem() -> Optional[str]:
    """Why these backups can't be built or read here, or None when they can."""
    try:
        from ios_backup_core.extractors.files import FilesExtractor  # noqa: F401
    except ImportError:
        return "this ios-backup-core has no Files extractor; set PYTHONPATH to a checkout that has it"
    return wb.backupgen_problem()


def make_einstein_copy(source: Path, dest: Path, scenario: Scenario, udid: str = PLAIN_UDID,
                       device_name: str = DEVICE_NAME) -> Path:
    """A copy of an unencrypted backup (Einstein's) with the files added, each with its size and dates."""
    folder = wb.make_plain_copy(source, dest, scenario, udid=udid, device_name=device_name)
    container, _ = wb._backupgen()
    conn = sqlite3.connect(folder / "Manifest.db")
    stamp = int(MODIFIED.timestamp())
    for n, ((domain, path), data) in enumerate(scenario.files.items()):
        record = container.mbfile_record(path, mode=0o100644, size=len(data), protection_class=3, inode=900_000 + n,
                                         stamp=stamp)
        conn.execute("UPDATE Files SET file = ? WHERE fileID = ?", (record, wb.file_id(domain, path)))
    conn.commit()
    conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    conn.close()
    for suffix in ("-wal", "-shm"):
        (folder / f"Manifest.db{suffix}").unlink(missing_ok=True)
    return folder


def make_encrypted(out_parent: Path, scenario: Scenario, password: str = PASSWORD, udid: str = ENCRYPTED_UDID) -> Path:
    """A new encrypted backup holding only these files; returns its folder."""
    container, _ = wb._backupgen()
    device = container.Device(name=DEVICE_NAME, product_type="iPhone15,2", product_name="iPhone 14 Pro",
                              ios="26.5", build="23F77", phone_number="+1 202 555 0100", udid=udid)
    writer = container.BackupWriter(Path(out_parent), device, MODIFIED, wb.SCHEMA_VERSION, password=password, seed=17)
    for (domain, path), data in scenario.files.items():
        writer.add_file(domain, path, data)
    return writer.finalize()


if __name__ == "__main__":
    print(make_einstein_copy(Path(sys.argv[1]), Path(sys.argv[2]) / PLAIN_UDID, build()))
