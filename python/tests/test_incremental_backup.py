"""
A second backup sends only what changed since the first (python/backup_incremental.py).

The new backup starts as hard links to the last one's files, so the one rule that matters is that
nothing the iPhone does to the new backup reaches the last one: not a changed file sent over the
old one, not a move or a copy onto it (on Windows a move onto a file copies into it), not a file
removed. Each test here ends by checking the last backup is exactly what it was, file for file.
"""

import errno
import os
import re
import shutil
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
for _path in (HERE, HERE.parent):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from fake_iphone import FakeIPhone, run_backup  # noqa: E402
from fake_iphone import plan as plans  # noqa: E402
from fake_iphone.device import DEFAULT_UDID as UDID  # noqa: E402
from fake_iphone.real_modules import real_pymobiledevice3  # noqa: E402

import backup  # noqa: E402
import backup_beside  # noqa: E402
import backup_incremental  # noqa: E402
import backup_status  # noqa: E402
import device_backup  # noqa: E402

pytestmark = pytest.mark.fake_iphone

U, SNAP = plans.UDID_PLACEHOLDER, f"{plans.UDID_PLACEHOLDER}/Snapshot"
CHANGED = b"sms.db a week later" * 1000
DIRECT = b"written straight over the old one" * 100
NEW = b"a note made since" * 50


@pytest.fixture(autouse=True)
def quick_engine(monkeypatch):
    monkeypatch.setattr(device_backup, "_BYTES_REPORT_INTERVAL_S", 0.05)
    monkeypatch.setattr(device_backup, "_BACKUP_LOCK_RETRY_DELAY_S", 0.05)
    monkeypatch.setattr(backup_beside, "RENAME_WAIT_S", 0.2)
    monkeypatch.setattr(backup_beside, "_RENAME_RETRY_S", 0.05)


@pytest.fixture
def out(tmp_path):
    return tmp_path / "Backups"


FIRST = plans.synthetic_backup(file_count=40, large_files=(2 * plans.MiB,))
STORED = [plans.with_udid(f, UDID) for f in plans.uploaded_files(FIRST) if f.get("relative_path")]


@pytest.fixture
def first(out):
    """The first backup, a full one, as the app makes it."""
    run = run_backup(FakeIPhone(FIRST), out)
    assert run.error is None, run.error
    assert "incremental_from" not in run.result
    return Path(run.result["backup_path"]), run


def place(f: dict) -> str:
    """Where a stored file ends up: <udid>/<xx>/<fileID>, as a plan path."""
    return f["path"].replace(f"{UDID}/Snapshot/", f"{U}/").replace(f"{SNAP}/", f"{U}/")


def to_snapshot(f: dict) -> str:
    return place(f).replace(f"{U}/", f"{SNAP}/", 1)


def everything_in(folder: Path) -> dict:
    """Every path under folder with which file it is, when it was written and its bytes."""
    found = {}
    for p in [folder, *folder.rglob("*")]:
        st = p.stat()
        found[p.relative_to(folder).as_posix()] = (st.st_ino, st.st_mtime_ns, p.read_bytes() if p.is_file() else None)
    return found


def stored_path(backup_dir: Path, f: dict) -> Path:
    return backup_dir / place(f).split("/", 1)[1]


def second_backup(*, drop_before: str = "", tell_success_early: bool = False) -> list:
    """
    An incremental backup as an iPhone does one: it reads the last backup's files, sends a changed
    file and a new one to Snapshot, one more straight over its old copy, then its new lists of
    files; moves them over the old ones, copies one file onto another, removes a deleted one.
    """
    changed, removed, direct, copied_onto = STORED[0], STORED[1], STORED[2], STORED[3]
    new = {"domain": "HomeDomain", "relative_path": "Library/Notes/new.txt", "device_name": "new.txt", "size": len(NEW)}
    fid = plans.file_id(new["domain"], new["relative_path"])
    new["path"] = f"{SNAP}/{fid[:2]}/{fid}"

    listed = [f for f in STORED if f is not removed] + [new]
    sizes = {changed["path"]: len(CHANGED), direct["path"]: len(DIRECT), new["path"]: len(NEW)}
    manifest_db = plans.manifest_db(
        [{**f, "size": sizes.get(f["path"], f["size"])} for f in listed], UDID)
    status = {"op": "UploadFiles", "progress": 1, "files": [
        {"path": f"{U}/Status.plist", "device_name": "Status.plist", "size": 0, "generate": "status_plist"}]}

    def sending(path: str, data: bytes, device_name: str) -> dict:
        return {"path": path, "device_name": device_name, "size": len(data), "data": data}

    ops = [
        {"op": "DownloadFiles", "paths": [f"{U}/Status.plist"], "progress": 0},
        {"op": "DownloadFiles", "paths": [f"{U}/Manifest.plist", f"{U}/Manifest.db"], "progress": 0},
        {"op": "GetFreeDiskSpace"},
        {"op": "CreateDirectory", "path": SNAP},
        *({"op": "CreateDirectory", "path": to_snapshot(f).rsplit("/", 1)[0]} for f in (changed, new)),
        status,
        {"op": "UploadFiles", "progress": 40, "files": [
            sending(to_snapshot(changed), CHANGED, changed["device_name"]),
            sending(to_snapshot(new), NEW, new["device_name"]),
            sending(place(direct), DIRECT, direct["device_name"]),
        ]},
        {"op": "UploadFiles", "progress": 80, "files": [
            {"path": f"{SNAP}/Manifest.plist", "device_name": "Manifest.plist", "size": 0, "generate": "manifest_plist"},
            sending(f"{SNAP}/Manifest.db", manifest_db, "Manifest.db"),
        ]},
        {"op": "MoveItems", "progress": 90, "items": {
            to_snapshot(changed): place(changed),
            to_snapshot(new): place(new),
            f"{SNAP}/Manifest.plist": f"{U}/Manifest.plist",
            f"{SNAP}/Manifest.db": f"{U}/Manifest.db",
        }},
        {"op": "CopyItem", "src": place(changed), "dst": place(copied_onto)},
        {"op": "RemoveItems", "paths": [place(removed)], "progress": 95},
        {"op": "RemoveItems", "paths": [SNAP], "progress": 98},
        status,
        {"op": "ProcessMessage", "content": {"ErrorCode": 0, "MessageName": "Response"}},
    ]
    if tell_success_early:
        ops = ops[:5] + ops[-1:]
    if drop_before:
        ops.insert(next(i for i, op in enumerate(ops) if op["op"] == drop_before), {"op": "Drop"})
    return ops


def assert_second_backup_is_right(new: Path, earlier: Path) -> None:
    changed, removed, direct, copied_onto = STORED[0], STORED[1], STORED[2], STORED[3]
    assert stored_path(new, changed).read_bytes() == CHANGED
    assert stored_path(new, direct).read_bytes() == DIRECT
    assert stored_path(new, copied_onto).read_bytes() == CHANGED
    assert not stored_path(new, removed).exists()
    assert backup_status.check(str(new)).finished
    assert not (new / backup_incremental.SEED_MARKER).exists()
    # Opens, and lists the new file.
    manager = backup.BackupManager()
    opened = manager.open_backup(UDID, backup_dir=str(new))
    assert opened["status"] == "open"
    try:
        assert manager.get_open_backup(UDID).get_file("Library/Notes/new.txt", "HomeDomain")
    finally:
        manager.close_backup(UDID)


# ── A second backup ──────────────────────────────────────────────────────────

def test_a_second_backup_sends_only_what_changed_and_the_first_stays_exactly_as_it_was(out, first, monkeypatch):
    earlier, first_run = first
    before = everything_in(earlier)
    shown = {}
    from fake_iphone import services
    download = services.MobileBackup2.op_DownloadFiles

    def watching(self, op):
        received = download(self, op)
        shown.update(received)
        return received

    monkeypatch.setattr(services.MobileBackup2, "op_DownloadFiles", watching)
    run = run_backup(FakeIPhone(second_backup()), out)

    assert run.error is None, run.error
    new = Path(run.result["backup_path"])
    assert re.fullmatch(rf"{UDID}-\d{{8}}-\d{{6}}", new.name) and new.parent == out
    assert run.result["incremental_from"] == str(earlier)
    assert run.result["earlier_backup"] == str(earlier)
    assert run.result["shares_files"] is True
    assert everything_in(earlier) == before
    assert_second_backup_is_right(new, earlier)
    # The iPhone was shown the last backup, so it could tell what changed.
    assert shown[f"{UDID}/Manifest.db"] == (earlier / "Manifest.db").read_bytes()
    assert shown[f"{UDID}/Manifest.plist"] == (earlier / "Manifest.plist").read_bytes()
    # The files that didn't change are the same files: they take no more room.
    unchanged = STORED[5]
    assert stored_path(new, unchanged).stat().st_ino == stored_path(earlier, unchanged).stat().st_ino
    assert stored_path(new, STORED[0]).stat().st_ino != stored_path(earlier, STORED[0]).stat().st_ino
    # Far less came over the cable than the first time.
    assert run.progress[-1]["bytes_done"] < first_run.progress[-1]["bytes_done"] / 5
    assert "reusing" in run.phases
    assert sorted(p.name for p in out.iterdir()) == sorted([earlier.name, new.name])


def test_moving_onto_a_file_as_windows_does_never_writes_into_the_last_backup(out, first, monkeypatch):
    # On Windows os.rename won't replace a file, so shutil.move copies into the one that's there,
    # which, linked, is the last backup's.
    earlier, _ = first
    before = everything_in(earlier)
    rename = os.rename

    def windows_rename(src, dst, *args, **kwargs):
        if os.path.isfile(dst):
            raise FileExistsError(errno.EEXIST, "Cannot create a file when that file already exists", str(dst))
        return rename(src, dst, *args, **kwargs)

    monkeypatch.setattr(os, "rename", windows_rename)
    run = run_backup(FakeIPhone(second_backup()), out)

    assert run.error is None, run.error
    assert everything_in(earlier) == before
    assert_second_backup_is_right(Path(run.result["backup_path"]), earlier)


def test_without_the_guard_the_last_backup_would_be_written_into(out, first, monkeypatch):
    # What backup_incremental.guard() is for: with it switched off, this plan changes the last backup.
    earlier, _ = first
    before = everything_in(earlier)
    monkeypatch.setattr(backup_incremental, "guard", lambda dl: True)
    run_backup(FakeIPhone(second_backup()), out)
    assert everything_in(earlier) != before


def test_a_drive_without_hard_links_gets_copies(out, first, monkeypatch):
    earlier, _ = first
    before = everything_in(earlier)

    def no_links(*args, **kwargs):
        raise OSError(errno.EPERM, "Operation not permitted")

    monkeypatch.setattr(os, "link", no_links)
    run = run_backup(FakeIPhone(second_backup()), out)

    assert run.error is None, run.error
    new = Path(run.result["backup_path"])
    assert run.result["incremental_from"] == str(earlier) and run.result["shares_files"] is False
    assert everything_in(earlier) == before
    assert_second_backup_is_right(new, earlier)
    unchanged = STORED[5]
    assert stored_path(new, unchanged).stat().st_ino != stored_path(earlier, unchanged).stat().st_ino
    assert stored_path(new, unchanged).read_bytes() == stored_path(earlier, unchanged).read_bytes()


def test_no_room_to_copy_makes_a_full_backup(out, first, monkeypatch):
    earlier, _ = first
    monkeypatch.setattr(os, "link", lambda *a, **k: (_ for _ in ()).throw(OSError(errno.EPERM, "no links")))
    # Copying the last backup would need more room than the drive has.
    monkeypatch.setattr(backup_incremental, "_size_of_stored", lambda folder: shutil.disk_usage(folder).free * 2)
    run = run_backup(FakeIPhone(FIRST), out)
    assert run.error is None, run.error
    assert "incremental_from" not in run.result
    assert sorted(p.name for p in out.iterdir()) == sorted([earlier.name, Path(run.result["backup_path"]).name])


# ── Tries that fail ──────────────────────────────────────────────────────────

@pytest.mark.parametrize("drop_before", ["UploadFiles", "GetFreeDiskSpace"])
def test_a_try_that_stops_before_the_new_list_of_files_is_removed(out, first, drop_before):
    earlier, _ = first
    before = everything_in(earlier)
    run = run_backup(FakeIPhone(second_backup(drop_before=drop_before)), out)

    assert run.error is not None and device_backup.EARLIER_UNCHANGED in run.error
    assert everything_in(earlier) == before
    assert sorted(p.name for p in out.iterdir()) == [earlier.name]  # no work folder left
    assert [b["backup_dir"] for b in backup.BackupManager().list_backups(custom_path=str(out))["backups"]] == [str(earlier)]


def test_a_try_that_got_the_new_list_of_files_is_kept(out, first):
    # Everything had arrived: on an iPhone that's dying, that's the newest copy there is.
    earlier, _ = first
    before = everything_in(earlier)
    run = run_backup(FakeIPhone(second_backup(drop_before="MoveItems")), out)

    assert run.error is not None
    assert everything_in(earlier) == before
    kept = out / backup_beside.WORK_DIR / UDID
    assert (kept / "Snapshot" / "Manifest.db").exists()
    assert not backup_incremental.is_seeded(str(kept))
    assert str(kept) in backup_beside.unplaced(str(out))


def test_success_without_the_new_list_of_files_is_an_error(out, first):
    earlier, _ = first
    before = everything_in(earlier)
    run = run_backup(FakeIPhone(second_backup(tell_success_early=True)), out)

    assert run.error == f"{backup_beside.NOT_WHOLE} {device_backup.EARLIER_UNCHANGED}"
    assert everything_in(earlier) == before
    assert sorted(p.name for p in out.iterdir()) == [earlier.name]


def test_a_try_the_engine_left_seeded_is_cleared_by_the_next(out, first):
    earlier, _ = first
    stale = out / backup_beside.WORK_DIR / UDID
    assert backup_incremental.seed(str(earlier), str(stale)) is not None
    assert backup_incremental.is_disposable(str(stale))
    assert str(stale) not in backup_beside.unplaced(str(out))  # never offered

    run = run_backup(FakeIPhone(second_backup()), out)
    assert run.error is None, run.error
    assert not (out / backup_beside.WORK_DIR).exists()
    assert not (out / f"{backup_beside.WORK_DIR}-2").exists()


# ── When it doesn't start from the last backup ───────────────────────────────

def test_encryption_that_differs_from_the_last_backup_makes_a_full_backup(out, first):
    run = run_backup(FakeIPhone(FIRST, will_encrypt=True), out)
    assert run.error is None, run.error
    assert "incremental_from" not in run.result
    assert "reusing" not in run.phases


def test_an_unfinished_last_backup_isnt_built_on(out, first):
    earlier, _ = first
    (earlier / "Snapshot").mkdir()
    assert backup_incremental.last_backup(str(out), UDID) == ""


def test_the_newest_finished_backup_is_built_on(out, first):
    earlier, _ = first
    second = run_backup(FakeIPhone(second_backup()), out)
    newer = Path(second.result["backup_path"])
    assert backup_incremental.last_backup(str(out), UDID) == str(newer)
    third = run_backup(FakeIPhone(FIRST), out)
    assert third.result["incremental_from"] == str(newer)


def test_this_pymobiledevice3_can_be_guarded():
    # A newer pymobiledevice3 that writes files some other way must be looked at before it's used:
    # guard() covers exactly these steps (backup_incremental.py).
    with real_pymobiledevice3():
        from pathlib import Path as P

        from pymobiledevice3.services.device_link import DeviceLink

        dl = DeviceLink(None, P("."), preserve_file=lambda f, d: True)
        assert set(dl._dl_handlers) == {
            "DLMessageCreateDirectory", "DLMessageUploadFiles", "DLMessageGetFreeDiskSpace",
            "DLMessageMoveItems", "DLMessageRemoveItems", "DLMessageDownloadFiles",
            "DLContentsOfDirectory", "DLMessageCopyItem", "DLMessagePurgeDiskSpace",
        }
        assert device_backup._can_start_from_last_backup()
