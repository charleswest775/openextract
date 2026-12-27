"""
Making a backup, end to end, against a scripted fake iPhone (python/tests/fake_iphone).

Unlike test_backup.py, nothing in pymobiledevice3 is mocked here: the engine's start_backup(),
Mobilebackup2Service.backup(), DeviceLink and ServiceConnection all run, and write real files.
The fake iPhone plays the phone's side over a socket pair and can misbehave on cue. Each test
asserts what the app would get: the result or the error text it shows, the backup.progress
notifications, and what's left in the backup folder. See fake_iphone/README.md to add one.
"""

import asyncio
import errno
import os
import sqlite3
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
for _path in (HERE, HERE.parent):
    if str(_path) not in sys.path:
        sys.path.insert(0, str(_path))

from fake_iphone import FakeIPhone, InUse, failing_disk, run_backup, slow_disk  # noqa: E402
from fake_iphone import plan as plans  # noqa: E402
from fake_iphone.harness import failing_open, is_root, stalling_disk  # noqa: E402
from fake_iphone.real_modules import module  # noqa: E402

import backup_status  # noqa: E402
import device_backup  # noqa: E402

pytestmark = pytest.mark.fake_iphone

MiB = plans.MiB
TERMINATED = "The connection to your iPhone was terminated unexpectedly."
# Once files have started to arrive, Trust and the passcode are settled (PR #229).
DROPPED = "The connection to your iPhone dropped partway through the backup"


@pytest.fixture(autouse=True)
def quick_engine(monkeypatch):
    # The engine's own timings, shortened so each scenario takes a second or two.
    monkeypatch.setattr(device_backup, "_BYTES_REPORT_INTERVAL_S", 0.05)
    monkeypatch.setattr(device_backup, "_BACKUP_LOCK_RETRY_DELAY_S", 0.05)
    monkeypatch.setattr(device_backup, "_SNAPSHOT_REMOVE_WAIT_S", 0.3)
    monkeypatch.setattr(device_backup, "_SNAPSHOT_REMOVE_RETRY_S", 0.05)


@pytest.fixture
def out(tmp_path):
    return tmp_path / "Backups"


def _before_final_answer(ops, *extra):
    """The plan with extra ops just before the iPhone's final answer."""
    return ops[:-1] + list(extra) + ops[-1:]


def _expected_files(ops):
    """{path in the backup folder: size} for every file the plan sends, after its moves."""
    where = plans.final_locations(ops)
    return {where[f["path"]].split("/", 1)[1]: f["size"] for f in plans.uploaded_files(ops)
            if not f.get("error") and not f.get("generate")}


def _first_file_batch(ops):
    """The first UploadFiles that sends the iPhone's files (not Status.plist)."""
    return next(op for op in ops if op["op"] == "UploadFiles" and any("relative_path" in f for f in op["files"]))


def _through_first_file_batch(ops):
    """The plan up to and including the first batch of the iPhone's files."""
    return ops[:ops.index(_first_file_batch(ops)) + 1]


# ── A backup that works ──────────────────────────────────────────────────────

def test_full_backup(out):
    phone = FakeIPhone()
    run = run_backup(phone, out)

    assert run.error is None
    assert run.result == {"success": True, "backup_path": str(run.backup_dir), "existing_password": False}

    # Every file where the iPhone put it, at its full size; Snapshot gone.
    expected = _expected_files(phone.plan)
    files = run.files()
    assert set(expected) <= files
    assert {"Info.plist", "Manifest.db", "Manifest.plist", "Status.plist"} <= files
    assert not (run.backup_dir / "Snapshot").exists()
    for name, size in expected.items():
        assert (run.backup_dir / name).stat().st_size == size, name
    some = next(iter(expected))
    assert (run.backup_dir / some).read_bytes()[:32] == plans.expected_prefix(
        plans.with_udid(next(f["path"] for f in plans.uploaded_files(phone.plan) if f["path"].endswith(some)), phone.udid))

    # Manifest.db lists them all.
    with sqlite3.connect(run.backup_dir / "Manifest.db") as con:
        listed = {row[0] for row in con.execute("SELECT fileID FROM Files")}
    assert listed == {name.split("/")[-1] for name in expected}

    # What the screen showed: in order, never backwards, ending at 100% with every byte counted.
    assert run.phases == ["negotiating", "waiting", "backing_up", "finalizing"]
    run.assert_progress_never_goes_back()
    assert run.progress[-1]["phase"] == "finalizing" and run.progress[-1]["percent"] == 100
    assert run.progress[-1]["bytes_done"] == plans.payload_bytes(phone.plan)


def _unreadable_files(run):
    """Files the plan sent that OpenExtract's reader can't find in the finished backup."""
    import backup

    manager = backup.BackupManager()
    opened = manager.open_backup(run.phone.udid, backup_dir=run.result["backup_path"])
    assert opened["status"] == "open" and opened["info"]["encrypted"] is False
    try:
        reader = manager.get_open_backup(run.phone.udid)
        missing = []
        for f in plans.uploaded_files(run.phone.plan):
            if f.get("generate") or f.get("error"):
                continue
            found = reader.get_file(f["relative_path"], f["domain"])
            if found is None or os.path.getsize(found) != f["size"]:
                missing.append(f"{f['domain']}/{f['relative_path']}")
        return missing
    finally:
        manager.close_backup(run.phone.udid)


def test_the_app_can_open_the_backup(out):
    run = run_backup(FakeIPhone(), out)
    assert run.error is None
    assert _unreadable_files(run) == []


def test_backup_into_a_folder_with_an_unfinished_one(out):
    # The first try loses the connection partway; Retry uses the same folder.
    first = run_backup(FakeIPhone(drop_after_bytes=6 * MiB), out)
    assert first.error is not None
    run = run_backup(FakeIPhone(), out)
    assert run.error is None
    assert set(_expected_files(run.phone.plan)) <= run.files()
    assert not (run.backup_dir / "Snapshot").exists()


# ── The connection drops ─────────────────────────────────────────────────────

def test_connection_drops_partway(out):
    phone = FakeIPhone(drop_after_bytes=12 * MiB)
    run = run_backup(phone, out)

    assert run.result is None
    assert run.error.startswith(DROPPED), run.error
    assert "Trust" not in run.error
    assert phone.drops == 1
    assert "backing_up" in run.phases and run.progress[-1]["percent"] < 100
    assert run.progress[-1]["bytes_done"] <= 12 * MiB
    run.assert_progress_never_goes_back()
    # Nothing was moved into place: no Manifest.db, what arrived is still in Snapshot.
    assert not (run.backup_dir / "Manifest.db").exists()
    arrived = sum((run.backup_dir / name).stat().st_size for name in run.files() if name.startswith("Snapshot/"))
    assert 0 < arrived <= 12 * MiB


@pytest.mark.parametrize("unplugged", [False, True])
def test_a_connection_that_was_given_up_on_is_an_error_in_plain_words(out, monkeypatch, unplugged):
    # pymobiledevice3 can raise CancelledError for one (_close_connection), which no
    # "except Exception" catches: it would end the engine, and the app would lose it mid-backup.
    phone = FakeIPhone()

    async def given_up_on(self, *args, **kwargs):
        if unplugged:
            phone.unplug()
        raise asyncio.CancelledError()

    monkeypatch.setattr(module("pymobiledevice3.services.mobilebackup2").Mobilebackup2Service, "backup", given_up_on)
    run = run_backup(phone, out)

    assert run.result is None
    assert run.error.startswith("DEVICE_DISCONNECTED:" if unplugged else TERMINATED), run.error


def test_unplugged_partway(out):
    phone = FakeIPhone(drop_after_bytes=12 * MiB, unplug_on_drop=True)
    run = run_backup(phone, out)

    assert run.error.startswith("DEVICE_DISCONNECTED:")
    assert not phone.connected


def test_unplugged_while_moving_files_into_place(out):
    phone = FakeIPhone()
    phone.before("MoveItems", lambda op: phone.unplug())
    run = run_backup(phone, out)

    assert run.error.startswith("DEVICE_DISCONNECTED:")


def test_iphone_closes_the_connection_after_the_last_file(out):
    # Everything arrived and was moved into place; the iPhone hangs up instead of answering.
    phone = FakeIPhone(plans.synthetic_backup()[:-1] + [{"op": "Drop"}])
    run = run_backup(phone, out)

    assert run.error is None, run.error
    assert run.result["success"] is True
    assert run.progress[-1]["percent"] == 100


def test_drop_in_a_folder_with_an_older_backup_is_not_a_success(out):
    # A Manifest.db from an earlier backup mustn't make a failed one look finished.
    old = out / FakeIPhone().udid
    old.mkdir(parents=True)
    (old / "Manifest.db").write_bytes(b"old")
    os.utime(old / "Manifest.db", (1_600_000_000, 1_600_000_000))

    run = run_backup(FakeIPhone(drop_after_bytes=6 * MiB), out)
    assert run.error is not None and run.error.startswith(DROPPED)


def test_every_connection_drops_but_the_iphone_stays_plugged_in(out):
    # The backup connection and the backup lock's (AFC) drop together, as when usbmuxd resets the
    # device's links. Six of the seven Windows reports end like this.
    phone = FakeIPhone(drop_after_bytes=12 * MiB, drop_everything=True)
    run = run_backup(phone, out)

    assert phone.connected
    assert run.error.startswith(DROPPED)


def _raised_in(exc, function):
    import traceback
    return any(frame.name == function for frame in traceback.extract_tb(exc.__traceback__))


@pytest.mark.xfail(strict=True, reason=(
    "pymobiledevice3 Mobilebackup2Service._backup_lock() releases the iPhone's sync lock in a "
    "finally block; on a dead AFC link that raises ConnectionTerminatedError, which replaces the "
    "error that ended the backup (draft upstream issue in the PR that added this test)."))
def test_the_error_that_ended_the_backup_is_the_one_reported(out):
    phone = FakeIPhone(drop_after_bytes=12 * MiB, drop_everything=True)
    run = run_backup(phone, out)

    assert not _raised_in(run.exception.__cause__, "_backup_lock")


def test_connection_reset_partway(out):
    # Windows reports a connection usbmuxd tore down as "forcibly closed" (WinError 10054).
    phone = FakeIPhone(_through_first_file_batch(plans.synthetic_backup()) + [{"op": "Drop"}], reset_on_drop=True)
    run = run_backup(phone, out)
    assert run.error.startswith(DROPPED)


def test_drop_before_any_progress_keeps_the_trust_advice(out):
    # While the iPhone is still making folders it hasn't reported any progress (the plan's first
    # figure comes with Status.plist, just before its files), so the app can't say "partway
    # through" and keeps the Trust and cable advice.
    ops = plans.synthetic_backup()
    plan = ops[:next(i for i, op in enumerate(ops) if op["op"] == "UploadFiles")] + [{"op": "Drop"}]
    run = run_backup(FakeIPhone(plan), out)
    assert run.error is not None and run.error.startswith(TERMINATED), run.error


# ── Cable only ───────────────────────────────────────────────────────────────
# Backups don't go over Wi-Fi (_on_wifi in device_backup.py): on battery an iPhone sleeps about
# 10 minutes after its screen turns off, which takes Wi-Fi, and the backup, with it.

def test_iphone_on_cable_and_wifi_backs_up_over_the_cable(out):
    run = run_backup(FakeIPhone(connection="both"), out)

    assert run.error is None, run.error


def test_iphone_only_on_wifi_isnt_backed_up(out):
    phone = FakeIPhone(connection="wifi")
    run = run_backup(phone, out)

    assert run.error == device_backup._DEVICE_DISCONNECTED, run.error
    assert phone.sent_files == []


def test_iphone_unplugged_before_the_backup_started_says_disconnected(out):
    phone = FakeIPhone()

    def search_then_unplug(manager):
        assert [d["connection_type"] for d in manager.list_devices()["devices"]] == ["usb"]
        phone.unplug()

    run = run_backup(phone, out, before_start=search_then_unplug)

    assert run.error == device_backup._DEVICE_DISCONNECTED, run.error


def test_iphone_unplugged_partway_says_disconnected_while_still_listed_on_wifi(out):
    # Pulling the cable of an iPhone with Wi-Fi syncing on leaves it listed over Wi-Fi, and the
    # backup said the connection had dropped partway instead of that it was disconnected.
    phone = FakeIPhone(connection="both", drop_after_bytes=12 * MiB, unplug_on_drop=True)
    run = run_backup(phone, out)

    assert phone.connection == "wifi"
    assert run.error == device_backup._DEVICE_DISCONNECTED, run.error


def test_usb_messages_are_unchanged(out):
    run = run_backup(FakeIPhone(drop_after_bytes=12 * MiB, unplug_on_drop=True), out)
    assert run.error == device_backup._DEVICE_DISCONNECTED


# ── A slow computer ──────────────────────────────────────────────────────────

def test_slow_disk_keeps_reporting_bytes(out, monkeypatch):
    # While one big file trickles in, the device's percentage stands still; the bytes copied
    # must keep moving, both for the screen and for the app's time limit (PR #222).
    plan = plans.synthetic_backup(file_count=20, large_files=(6 * MiB,))
    slow_disk(monkeypatch, bytes_per_second=12 * MiB)
    run = run_backup(FakeIPhone(plan), out)

    assert run.error is None
    big_file_reports = [p for p in run.progress if p["phase"] == "backing_up"]
    longest = _longest_run_at_one_percent(big_file_reports)
    sizes = [p["bytes_done"] for p in longest]
    assert sizes == sorted(sizes) and len(set(sizes)) >= 4, run.progress


def _longest_run_at_one_percent(reports):
    best, current = [], []
    for p in reports:
        if current and p["percent"] == current[-1]["percent"]:
            current.append(p)
        else:
            current = [p]
        best = max(best, current, key=len)
    return best


def test_iphone_gives_up_when_the_computer_stalls(out, monkeypatch):
    # The computer stops reading for longer than the iPhone waits (a drive spinning up, antivirus
    # holding a new file): the iPhone closes the connection. The fake's wait is made up; this
    # checks what the user is told when it happens.
    stalling_disk(monkeypatch, after_bytes=4 * MiB, seconds=2.0)
    phone = FakeIPhone(stall_timeout=0.5)
    run = run_backup(phone, out)

    assert phone.stalled
    assert run.error is not None and run.error.startswith(DROPPED)


# ── The computer's disk ──────────────────────────────────────────────────────

def test_disk_fills_up_while_writing(out, monkeypatch):
    failing_disk(monkeypatch, after_bytes=5 * MiB, error=errno.ENOSPC)
    run = run_backup(FakeIPhone(), out)

    assert run.error is not None
    assert run.error.startswith("Not enough free space for this backup."), run.error


def test_drive_fails_to_write_partway(out, monkeypatch):
    # "[Errno 5] Input/output error" from write(): the computer's drive (often an external one
    # on a hub, or one going to sleep) failed partway. Say so and what to do, not the raw text.
    failing_disk(monkeypatch, after_bytes=5 * MiB, error=errno.EIO)
    run = run_backup(FakeIPhone(), out)

    assert run.error == device_backup._DRIVE_IO_ERROR, run.error
    assert isinstance(run.exception.__cause__, OSError)
    assert run.exception.__cause__.errno == errno.EIO


def test_drive_fails_to_create_a_file_partway(out, monkeypatch):
    # The same error from open(), naming a file in the backup folder, as pymobiledevice3's
    # upload_files raised it on a Mac after three hours of a backup.
    failing_open(monkeypatch, after_files=5, error=errno.EIO)
    run = run_backup(FakeIPhone(), out)

    assert run.error == device_backup._DRIVE_IO_ERROR, run.error
    assert "Errno" not in run.error


def test_drive_goes_away_partway(out, monkeypatch):
    # "[Errno 6] Device not configured" from write(), as pymobiledevice3's upload_files raised it on a
    # Mac 38 minutes into a backup: the backup folder's drive was gone. Say so, not the raw text.
    failing_disk(monkeypatch, after_bytes=5 * MiB, error=errno.ENXIO)
    run = run_backup(FakeIPhone(), out)

    assert run.error == device_backup._DRIVE_GONE, run.error
    assert "Errno" not in run.error
    assert run.exception.__cause__.errno == errno.ENXIO


def test_drive_goes_away_while_creating_a_file(out, monkeypatch):
    failing_open(monkeypatch, after_files=5, error=errno.ENXIO)
    run = run_backup(FakeIPhone(), out)

    assert run.error == device_backup._DRIVE_GONE, run.error


def _windows_drive_error(winerror: int, filename: str) -> OSError:
    # As Windows raises it: Python maps these codes to no particular errno (EINVAL), so only
    # winerror says what happened. Set by hand because OSError ignores winerror elsewhere.
    error = OSError(errno.EINVAL, "A device which does not exist was specified", filename)
    error.winerror = winerror
    return error


# ERROR_NOT_READY (21), ERROR_NO_SUCH_DEVICE (433), ERROR_DEVICE_NOT_CONNECTED (1167)
@pytest.mark.parametrize("winerror", [21, 433, 1167])
def test_windows_cant_find_the_backup_folders_drive(out, monkeypatch, winerror):
    # "[WinError 433] A device which does not exist was specified" from pymobiledevice3's mkdir
    # in the backup folder (OE-336): the drive the folder is on wasn't there. Say so, not the raw text.
    real_mkdir = Path.mkdir

    def mkdir(self, *args, **kwargs):
        if self != Path(out) and device_backup._is_inside(self, str(out)):
            raise _windows_drive_error(winerror, str(self))
        return real_mkdir(self, *args, **kwargs)

    monkeypatch.setattr(Path, "mkdir", mkdir)
    run = run_backup(FakeIPhone(), out)

    assert run.error == device_backup._DRIVE_NOT_FOUND, run.error
    assert "WinError" not in run.error
    assert run.exception.__cause__.winerror == winerror


@pytest.mark.parametrize("winerror", [21, 433, 1167])
def test_windows_cant_find_the_drive_even_to_resolve_the_folder(monkeypatch, winerror):
    # On Windows, os.path.realpath raises these codes itself for a path on a drive that isn't
    # there: its non-strict mode lets only a few other codes through. Checking whether the error
    # is about the backup folder must not raise the raw WinError again (OE-336).
    out = os.path.abspath("Backups")
    inside = os.path.join(out, "00008030-001A2B3C4D5E", "Snapshot")

    def realpath(path, *args, **kwargs):
        raise _windows_drive_error(winerror, os.fspath(path))

    monkeypatch.setattr(device_backup.os.path, "realpath", realpath)
    error = _windows_drive_error(winerror, inside)

    assert device_backup._backup_error_message(error, out) == device_backup._DRIVE_NOT_FOUND
    elsewhere = _windows_drive_error(winerror, os.path.abspath(os.sep + "elsewhere"))
    assert device_backup._backup_error_message(elsewhere, out) is None


def test_drive_errors_outside_the_backup_folder_are_passed_on():
    # Only the backup folder's drive is ours to explain.
    for code in (errno.EIO, errno.ENXIO):
        elsewhere = OSError(code, os.strerror(code), os.path.abspath(os.sep + "elsewhere"))
        assert device_backup._backup_error_message(elsewhere, os.path.abspath("Backups")) is None
    elsewhere = _windows_drive_error(433, os.path.abspath(os.sep + "elsewhere"))
    assert device_backup._backup_error_message(elsewhere, os.path.abspath("Backups")) is None


def test_iphone_needs_more_space_than_the_drive_has(out):
    # BackupAgent2 asks for more space (DLMessagePurgeDiskSpace), then refuses (MBErrorDomain/105).
    plan = [dict(op, needs_more_than_reported=5 * 10**9) if op["op"] == "GetFreeDiskSpace" else op
            for op in plans.synthetic_backup()]
    run = run_backup(FakeIPhone(plan), out)

    assert run.error.startswith("Not enough free space for this backup. It needs more than ")
    assert "GB free, but the drive you chose has" in run.error


def test_iphone_itself_is_full(out):
    phone = FakeIPhone(refuse_attempts={0: {
        "ErrorCode": 105,
        "ErrorDescription": 'Failed to create snapshot: No space left on device (28) at path "/private/var"',
    }})
    run = run_backup(phone, out)
    assert run.error == device_backup._IPHONE_FULL


def test_iphone_fills_up_during_the_backup(out):
    # OE-377: after 3.5 hours, onto a drive with 3 TB free. It showed pymobiledevice3's raw
    # words, with "Please report it at ..." a page of someone else's.
    phone = FakeIPhone(refuse_attempts={0: {
        "ErrorCode": 1,
        "ErrorDescription": "The operation couldn\u2019t be completed. (SqliteErrorDomain error 13 - database or disk "
                            "is full) (SqliteErrorDomain/13). Underlying error: The operation couldn\u2019t be "
                            "completed. No space left on device (NSPOSIXErrorDomain/28).",
    }})
    run = run_backup(phone, out)
    assert run.error == device_backup._IPHONE_FILLED_UP


def test_only_the_iphones_own_words_mean_the_iphone_filled_up(out):
    # Not another device error, nor the same words from anywhere but the iPhone's answer.
    other = Exception("The device reported an error: {'ErrorCode': 1, 'ErrorDescription': "
                      "'(SqliteErrorDomain/130) (NSPOSIXErrorDomain/2)'}")
    assert device_backup._backup_error_message(other, out) is None
    assert device_backup._backup_error_message(Exception("NSPOSIXErrorDomain/28"), out) is None


# ── Files in use by another program ──────────────────────────────────────────

skip_if_root = pytest.mark.skipif(is_root(), reason="root ignores the read-only folder that stands in for a lock")


@skip_if_root
def test_file_in_use_while_moving_files_into_place(out):
    # The iPhone moves each file from Snapshot/<xx>/ to <xx>/; Defender, OneDrive or the indexer
    # has one of them open.
    phone = FakeIPhone()
    lock = InUse()
    first = next(src for op in phone.plan if op["op"] == "MoveItems" for src in op["items"])
    phone.before("MoveItems", lambda op: lock.lock(out / plans.with_udid(first, phone.udid)))
    try:
        run = run_backup(phone, out)
    finally:
        lock.release()

    assert run.error == device_backup._FOLDER_IN_USE
    assert isinstance(run.exception.__cause__, PermissionError)
    assert (run.backup_dir / "Snapshot").exists()


def _engine_log(monkeypatch) -> list[str]:
    lines: list[str] = []
    monkeypatch.setattr(device_backup, "_dev_log", lines.append)
    return lines


@skip_if_root
def test_folder_in_use_while_removing_snapshot(out, monkeypatch):
    # OE-11: "[WinError 5] Access is denied: '...\\Snapshot\\00'". At the end the iPhone removes
    # Snapshot, now 256 empty folders; another program has one of them open, and keeps it open.
    # Every file is in place, so the backup finishes, leaving the empty folders.
    log = _engine_log(monkeypatch)
    phone = FakeIPhone()
    lock = InUse()
    phone.before("RemoveItems", lambda op: lock.lock(run_dir(phone, out) / "Snapshot" / "00"))
    try:
        run = run_backup(phone, out)
        assert run.error is None
        assert run.result == {"success": True, "backup_path": str(run.backup_dir), "existing_password": False}
        assert (run.backup_dir / "Snapshot" / "00").is_dir()
        assert any("holds only empty folders" in line for line in log)
        # The iPhone carried on to its last steps (the last two read Manifest.db back, then list
        # every folder) and reported success.
        assert run.phases[-1] == "finalizing" and run.progress[-1]["percent"] == 100
    finally:
        lock.release()

    assert set(_expected_files(phone.plan)) <= run.files()
    status = backup_status.check(str(run.backup_dir))
    assert status.finished and status.confirmed and status.signs == []
    assert _unreadable_files(run) == []


@skip_if_root
def test_folder_in_use_for_a_moment_while_removing_snapshot(out, monkeypatch):
    # The other program lets go while the engine tries again: Snapshot is removed after all.
    log = _engine_log(monkeypatch)
    phone = FakeIPhone()
    lock = InUse()
    phone.before("RemoveItems", lambda op: lock.lock(run_dir(phone, out) / "Snapshot" / "00"))
    retry = device_backup._retry_removing_snapshot

    async def let_go_then_retry(folder, error):
        lock.release()
        return await retry(folder, error)

    monkeypatch.setattr(device_backup, "_retry_removing_snapshot", let_go_then_retry)
    try:
        run = run_backup(phone, out)
    finally:
        lock.release()

    assert run.error is None
    assert not (run.backup_dir / "Snapshot").exists()
    assert any("removed the backup's Snapshot folder on try 2" in line for line in log)
    assert "left_empty_snapshot" not in backup_status.read_marker(str(run.backup_dir))
    assert backup_status.check(str(run.backup_dir)).confirmed


@skip_if_root
def test_file_still_in_snapshot_in_use_while_removing_it(out):
    # A file the iPhone didn't move out of Snapshot is still there and in use: that isn't a tidy-up
    # the backup can skip, so it fails as before.
    phone = FakeIPhone()
    lock = InUse()

    def stray_file_in_use(op):
        stray = run_dir(phone, out) / "Snapshot" / "00" / "00stray"
        stray.write_bytes(b"left behind")
        lock.lock(stray)

    phone.before("RemoveItems", stray_file_in_use)
    try:
        run = run_backup(phone, out)
    finally:
        lock.release()

    assert run.error == device_backup._FOLDER_IN_USE
    assert isinstance(run.exception.__cause__, PermissionError)
    assert (run.backup_dir / "Snapshot" / "00" / "00stray").exists()
    status = backup_status.check(str(run.backup_dir))
    assert not status.finished and "snapshot" in status.signs


def _mac_on_a_windows_formatted_drive(monkeypatch, folder: Path) -> None:
    """On a drive formatted exFAT, FAT or NTFS, macOS keeps a "._<name>" (AppleDouble) file beside
    each item in `folder`, and deletes it along with the item. Removing "<name>" here does the
    same, so a later try to remove "._<name>" finds it gone."""
    real_rmdir, real_unlink = os.rmdir, os.unlink
    for entry in os.scandir(folder):
        if entry.is_dir():
            (folder / f"._{entry.name}").write_bytes(b"\x00\x05\x16\x07")

    def rmdir(path, *, dir_fd=None):
        real_rmdir(path, dir_fd=dir_fd)
        head, name = os.path.split(os.fsdecode(path))
        if not name.startswith("._"):
            try:
                real_unlink(os.path.join(head, f"._{name}"), dir_fd=dir_fd)
            except FileNotFoundError:
                pass

    monkeypatch.setattr(os, "rmdir", rmdir)


def test_mac_removing_snapshot_on_an_exfat_drive(out, monkeypatch):
    # OE-301/303: at the end the iPhone removes Snapshot, where macOS on an exFAT drive keeps
    # "._28" beside "28". Removing "28" took "._28" with it, rmtree then failed with
    # "[Errno 2] No such file or directory: '._28'", and a backup whose files were all in place
    # failed as "an unfinished backup", whichever folder was chosen on that drive. (The engine
    # ships Python 3.11, whose rmtree removes items in folder order; 3.12+ unlinks files first.)
    phone = FakeIPhone()
    phone.before("RemoveItems",
                 lambda op: _mac_on_a_windows_formatted_drive(monkeypatch, run_dir(phone, out) / "Snapshot"))
    run = run_backup(phone, out)

    assert run.error is None
    assert run.result == {"success": True, "backup_path": str(run.backup_dir), "existing_password": False}
    assert not (run.backup_dir / "Snapshot").exists()
    assert set(_expected_files(phone.plan)) <= run.files()
    assert backup_status.check(str(run.backup_dir)).confirmed


def test_appledouble_files_left_in_snapshot_dont_count_as_files(tmp_path):
    # What macOS leaves behind on such a drive is metadata, not a file of the backup.
    snapshot = tmp_path / "Snapshot"
    (snapshot / "28").mkdir(parents=True)
    (snapshot / "._28").write_bytes(b"\x00\x05\x16\x07")
    (snapshot / "28" / "._.").write_bytes(b"\x00\x05\x16\x07")
    assert backup_status.holds_only_empty_folders(str(snapshot))
    (snapshot / "28" / "28stray").write_bytes(b"left behind")
    assert not backup_status.holds_only_empty_folders(str(snapshot))


def run_dir(phone, out):
    return out / phone.udid


@skip_if_root
def test_folder_in_use_in_a_folder_reached_through_a_link(tmp_path):
    # pymobiledevice3 names files from the folder's resolved path. A folder chosen through a link
    # (on Windows also a mapped drive or a short 8.3 name) must still get the "in use" message,
    # not "[Errno 13] Permission denied: ..." as it is.
    real = tmp_path / "real"
    real.mkdir()
    link = tmp_path / "link"
    try:
        link.symlink_to(real, target_is_directory=True)
    except OSError as e:
        pytest.skip(f"can't make a link here: {e}")
    phone = FakeIPhone()
    lock = InUse()
    first = next(src for op in phone.plan if op["op"] == "MoveItems" for src in op["items"])
    phone.before("MoveItems", lambda op: lock.lock(real / plans.with_udid(first, phone.udid)))
    try:
        run = run_backup(phone, link)
    finally:
        lock.release()

    assert run.error == device_backup._FOLDER_IN_USE


def _a_week_later():
    """The same iPhone a week later: more messages in sms.db, and new photos."""
    later = plans.synthetic_backup(file_count=160)
    next(f for f in plans.uploaded_files(later) if f.get("relative_path") == "Library/SMS/sms.db")["size"] += 64 * 1024
    return later


def test_a_second_backup_into_the_same_folder(out):
    # Backing up the same iPhone again into the same folder (or Retry after a backup that got as
    # far as moving files). It goes beside the last backup, which stays
    # (backup_beside.py), so to the iPhone it's a first backup, the kind synthetic_backup() plays.
    first = run_backup(FakeIPhone(), out)
    assert first.error is None
    run = run_backup(FakeIPhone(_a_week_later()), out)

    assert run.error is None
    assert _unreadable_files(run) == []


def test_a_second_backup_moves_files_without_copying_them(out, monkeypatch):
    # DeviceLink.move_items() uses shutil.move(), which on Windows copies rather than renames onto
    # an existing file. A second backup used to copy every file again during the moves. In a folder
    # of its own there's nothing to land on (backup_beside.py).
    run_backup(FakeIPhone(), out)
    failed_renames = []
    rename = os.rename

    def watching(src, dst, *args, **kwargs):
        try:
            return rename(src, dst, *args, **kwargs)
        except OSError:
            failed_renames.append(str(dst))
            raise

    monkeypatch.setattr(os, "rename", watching)
    run = run_backup(FakeIPhone(_a_week_later()), out)

    assert run.error is None
    # Manifest.plist always lands on the empty one pymobiledevice3 writes at the start.
    assert [p for p in failed_renames if not p.endswith("Manifest.plist")] == []


@pytest.mark.xfail(strict=True, reason=(
    "Latent: pymobiledevice3 DeviceLink.move_items() uses shutil.move(), which moves a folder "
    "INTO an existing one instead of replacing it. synthetic_backup() moves files, not folders "
    "(draft upstream issue in the PR that added this test)."))
def test_moving_a_folder_onto_an_existing_one_replaces_it(out):
    # A plan that moves whole folders, as an iPhone might: Snapshot/<xx> onto an existing <xx>.
    ops = plans.synthetic_backup()
    moves = [op for op in ops if op["op"] == "MoveItems" and not any(k.endswith(".plist") or k.endswith(".db") for k in op["items"])]
    first = ops.index(moves[0])
    for op in moves:
        ops.remove(op)
    ops.insert(first, {"op": "MoveItems", "progress": 91.5,
                       "items": {f"{{udid}}/Snapshot/{xx}": f"{{udid}}/{xx}" for xx in plans.ALL_PREFIXES}})
    run = run_backup(FakeIPhone(ops), out)  # the <xx> folders exist: the iPhone made them first

    assert run.error is None
    assert _unreadable_files(run) == []


# ── The iPhone's own errors ──────────────────────────────────────────────────

def test_iphone_cannot_read_some_files(out, tmp_path, monkeypatch):
    # OE-6, OE-8: MBErrorDomain/104 "Multiple errors uploading files".
    ops = plans.synthetic_backup()
    batch = _first_file_batch(ops)
    for f in batch["files"][:3]:
        f["error"] = "Operation not permitted"
    phone = FakeIPhone(ops)
    log = tmp_path / "python_log.txt"
    monkeypatch.setattr(device_backup, "_LOG_PATH", str(log))
    run = run_backup(phone, out)

    assert phone.final_answers[-1]["ErrorCode"] == 104
    assert run.error == ("Your iPhone couldn't send 3 of its files (1 in Messages, 1 in Contacts, "
                         "1 in Calls). Restart your iPhone, plug it back in, then try again.")
    # Which files, and why, reach the engine's log on this computer. (Feedback reports keep only
    # error entries from it, and no file paths from inside a backup.)
    logged = log.read_text(encoding="utf-8")
    for f in batch["files"][:3]:
        assert f["device_name"] in logged and "Operation not permitted" in logged


def test_iphone_cannot_send_some_files_says_where_they_are(out):
    # OE-239: the same 104 twice, 90 minutes each, and nothing said which files. The error (which
    # a problem report keeps) now says how many and where on the iPhone, never their names.
    ops = plans.synthetic_backup()
    batch = _first_file_batch(ops)
    failing = [f for f in batch["files"] if f["device_name"].startswith("/var/mobile/Media/DCIM/")][:2]
    failing.append(next(f for f in batch["files"] if f["device_name"] == "/var/mobile/Library/SMS/sms.db"))
    for f in failing:
        f["error"] = "Operation not permitted"
    run = run_backup(FakeIPhone(ops), out)

    assert run.error.startswith("Your iPhone couldn't send 3 of its files (2 in Photos, 1 in Messages).")
    assert "Restart your iPhone" in run.error
    for f in failing:
        assert f["device_name"] not in run.error and f["device_name"].rsplit("/", 1)[1] not in run.error


def test_iphone_sends_a_file_into_a_folder_it_did_not_create(out):
    # OE-6: "[Errno 2] No such file or directory: '...\\Snapshot\\51\\...'": the iPhone counts on a
    # folder from an earlier try that isn't there.
    ops = plans.synthetic_backup()
    folder = _first_file_batch(ops)["files"][0]["path"].rsplit("/", 1)[0]  # {udid}/Snapshot/<xx>
    ops.remove({"op": "CreateDirectory", "path": folder})
    run = run_backup(FakeIPhone(ops), out)

    assert isinstance(run.exception.__cause__, FileNotFoundError)
    assert run.error == device_backup._UNFINISHED_BACKUP


def test_encrypted_backup_after_a_failed_try(out):
    # OE-6: every backup try leaves an empty Manifest.plist until it finishes. Turning on
    # encryption makes the iPhone read it, and an empty one fails with MBErrorDomain/205.
    first = run_backup(FakeIPhone(drop_after_bytes=6 * MiB), out)
    assert first.error is not None
    assert (first.backup_dir / "Manifest.plist").stat().st_size == 0

    phone = FakeIPhone(will_encrypt=False)
    run = run_backup(phone, out, encrypted=True, password="correct horse")

    assert run.error is None, run.error
    assert phone.will_encrypt
    assert [c["NewPassword"] for c in phone.password_changes] == ["correct horse"]
    assert run.result["existing_password"] is False


def test_a_retry_with_a_different_password_keeps_the_first(out):
    # OE-68: the first try set a backup password on the iPhone and then failed. A second try
    # with another password can't change it, so the backup is encrypted with the first one,
    # and the app is told so it asks for that one.
    first_phone = FakeIPhone(drop_after_bytes=6 * MiB)
    first = run_backup(first_phone, out, encrypted=True, password="first password")
    assert first.error is not None
    assert first_phone.will_encrypt

    phone = FakeIPhone(will_encrypt=True)
    run = run_backup(phone, out, encrypted=True, password="second password")

    assert run.error is None, run.error
    assert phone.password_changes == []
    assert run.result["existing_password"] is True


def test_unencrypted_backup_of_an_iphone_with_a_backup_password(out):
    phone = FakeIPhone(will_encrypt=True)
    run = run_backup(phone, out)

    assert run.error is None, run.error
    assert phone.password_changes == []
    assert run.result["existing_password"] is True


def test_a_managed_iphone_that_allows_only_encrypted_backups(out):
    # OE-242: a work or school profile (MDM) makes the iPhone refuse an unencrypted backup with
    # MBErrorDomain/207 "No backup password set when required by device management". The user
    # got pymobiledevice3's raw text, asking them to report it to pymobiledevice3.
    phone = FakeIPhone(requires_password=True)
    run = run_backup(phone, out)

    assert phone.final_answers[-1]["ErrorCode"] == 207
    assert run.error == device_backup._MANAGED_NEEDS_PASSWORD
    assert "pymobiledevice3" not in run.error


def test_a_managed_iphone_backs_up_once_encrypt_backup_is_ticked(out):
    # What _MANAGED_NEEDS_PASSWORD tells them to do works: the password is set first.
    phone = FakeIPhone(requires_password=True)
    run = run_backup(phone, out, encrypted=True, password="correct horse")

    assert run.error is None, run.error
    assert phone.will_encrypt
    assert [c["NewPassword"] for c in phone.password_changes] == ["correct horse"]


def test_a_failed_try_keeps_the_last_backups_manifest(out):
    # pymobiledevice3 Mobilebackup2Service.backup(full=True) deletes the folder's Manifest.plist
    # and rewrites Status.plist and Info.plist before the iPhone sends anything. So it's never
    # given a folder with a backup in it (backup_beside.py; test_backup_beside.py has the rest).
    first = run_backup(FakeIPhone(), out)
    assert first.error is None
    manifest = (first.backup_dir / "Manifest.plist").read_bytes()
    failed = run_backup(FakeIPhone(drop_after_bytes=1 * MiB), out)
    assert failed.error is not None

    assert (first.backup_dir / "Manifest.plist").read_bytes() == manifest


def test_backup_lock_busy_once(out):
    # MBErrorDomain/208 right after the passcode: the engine waits and tries once more.
    phone = FakeIPhone(refuse_attempts={0: {"ErrorCode": 208, "ErrorDescription": "Device locked (MBErrorDomain/208)"}})
    run = run_backup(phone, out)

    assert run.error is None
    assert phone.attempts == 2
    run.assert_progress_never_goes_back()


def test_backup_lock_busy_twice(out):
    phone = FakeIPhone(refuse_attempts={n: {"ErrorCode": 208, "ErrorDescription": "Device locked (MBErrorDomain/208)"} for n in (0, 1)})
    run = run_backup(phone, out)
    assert run.error.startswith("PASSCODE_REQUIRED: Your iPhone was locked when the backup started.")


def test_iphone_is_locked(out):
    run = run_backup(FakeIPhone(locked=True), out)
    assert run.error.startswith("PASSCODE_REQUIRED: Your iPhone is locked.")


def test_another_app_holds_the_sync_lock_briefly(out):
    # Apple Devices, iTunes or Finder syncing: pymobiledevice3 retries the iPhone's sync lock.
    phone = FakeIPhone(sync_lock_busy=3)
    run = run_backup(phone, out)
    assert run.error is None


def test_another_app_holds_the_sync_lock(out, monkeypatch):
    _no_waiting_in_mobilebackup2(monkeypatch)
    run = run_backup(FakeIPhone(sync_lock_busy=10_000), out)
    assert run.error == device_backup._SYNC_IN_PROGRESS


def _no_waiting_in_mobilebackup2(monkeypatch):
    """pymobiledevice3 retries the sync lock 50 times, 0.2 s apart; skip the waits."""
    import asyncio
    from types import SimpleNamespace

    mobilebackup2 = module("pymobiledevice3.services.mobilebackup2")
    quick = SimpleNamespace(**{name: getattr(asyncio, name) for name in dir(asyncio) if not name.startswith("__")})

    async def sleep(_delay, result=None):
        return await asyncio.sleep(0, result)

    quick.sleep = sleep
    monkeypatch.setattr(mobilebackup2, "asyncio", quick)


# ── The passcode ─────────────────────────────────────────────────────────────

def test_long_wait_for_the_passcode(out):
    wait = 1.5
    plan = [{"op": "Notify", "name": plans.LOCAL_AUTH_PRESENTED}, {"op": "Sleep", "seconds": wait},
            {"op": "Notify", "name": plans.LOCAL_AUTH_DISMISSED}] + plans.synthetic_backup()
    run = run_backup(FakeIPhone(plan), out)

    assert run.error is None
    assert run.phases == ["negotiating", "waiting", "passcode", "preparing", "backing_up", "finalizing"]
    asked = next(p["t"] for p in run.progress if p["phase"] == "passcode")
    copying = next(p["t"] for p in run.progress if p["phase"] == "backing_up")
    assert copying - asked >= wait * 0.9
    # Nothing to report while it waits: the bar stays at 0 and no bytes move.
    waiting = [p for p in run.progress if asked <= p["t"] < copying]
    assert all(p["percent"] == 0 and p["bytes_done"] == 0 for p in waiting)


def test_iphone_gets_ready_after_the_passcode(out):
    # After the passcode the iPhone can take 10 to 30 seconds before the first file. The screen
    # says it's getting ready from the moment the prompt closes, not "enter your passcode".
    ready = 1.0
    plan = [{"op": "Notify", "name": plans.LOCAL_AUTH_PRESENTED}, {"op": "Sleep", "seconds": 0.2},
            {"op": "Notify", "name": plans.LOCAL_AUTH_DISMISSED}, {"op": "Sleep", "seconds": ready}] + plans.synthetic_backup()
    run = run_backup(FakeIPhone(plan), out)

    assert run.error is None
    assert run.phases == ["negotiating", "waiting", "passcode", "preparing", "backing_up", "finalizing"]
    entered = next(p["t"] for p in run.progress if p["phase"] == "preparing")
    copying = next(p["t"] for p in run.progress if p["phase"] == "backing_up")
    assert copying - entered >= ready * 0.9
    run.assert_progress_never_goes_back()


def test_getting_ready_ticks_off_what_the_iphone_asks_for(out):
    # While it gets ready the iPhone asks for the last backup's status, the free space and the
    # backup's folders; the checklist on the screen ticks each off, in order, then stops.
    plan = [{"op": "Notify", "name": plans.LOCAL_AUTH_PRESENTED}, {"op": "Sleep", "seconds": 0.1},
            {"op": "Notify", "name": plans.LOCAL_AUTH_DISMISSED}, {"op": "Sleep", "seconds": 0.1}] + plans.synthetic_backup()
    run = run_backup(FakeIPhone(plan), out)

    assert run.error is None
    preparing = [p["steps"] for p in run.progress if p["phase"] == "preparing"]
    assert preparing[-1] == ["last_backup", "free_space", "folder"]
    # Each report adds to the one before, one step at a time.
    for before, after in zip(preparing, preparing[1:]):
        assert after[:len(before)] == before
    # Once files copy there's no checklist to show.
    assert all(not p["steps"] for p in run.progress if p["phase"] in ("backing_up", "finalizing"))


def test_steps_before_the_passcode_are_kept(out):
    # Whatever the iPhone asked for before its passcode prompt is still ticked once it's entered.
    synthetic = plans.synthetic_backup()
    first_upload = next(i for i, op in enumerate(synthetic) if op["op"] == "UploadFiles")
    plan = (synthetic[:first_upload]
            + [{"op": "Notify", "name": plans.LOCAL_AUTH_PRESENTED}, {"op": "Sleep", "seconds": 0.1},
               {"op": "Notify", "name": plans.LOCAL_AUTH_DISMISSED}, {"op": "Sleep", "seconds": 0.1}]
            + synthetic[first_upload:])
    run = run_backup(FakeIPhone(plan), out)

    assert run.error is None
    first_preparing = next(p for p in run.progress if p["phase"] == "preparing")
    assert first_preparing["steps"] == ["last_backup", "free_space", "folder"]


def test_passcode_never_entered(out):
    # The iPhone asks for its passcode, nobody enters it, and it ends the backup.
    plan = [{"op": "Notify", "name": plans.LOCAL_AUTH_PRESENTED}, {"op": "Sleep", "seconds": 0.3}, {"op": "Drop"}]
    run = run_backup(FakeIPhone(plan), out)

    assert "passcode" in run.phases
    assert run.error.startswith("PASSCODE_REQUIRED:"), run.error


def test_unplugged_while_waiting_for_the_passcode(out):
    plan = [{"op": "Notify", "name": plans.LOCAL_AUTH_PRESENTED}, {"op": "Sleep", "seconds": 0.3}, {"op": "Unplug"}]
    run = run_backup(FakeIPhone(plan), out)
    assert run.error.startswith("DEVICE_DISCONNECTED:")


# ── Recorded traces ──────────────────────────────────────────────────────────

TRACES = HERE / "fake_iphone" / "traces"


@pytest.mark.parametrize("trace", sorted(TRACES.glob("*.jsonl")), ids=lambda p: p.stem)
def test_replay_trace(out, trace):
    ops = plans.load_trace(trace)
    phone = FakeIPhone(ops)
    run = run_backup(phone, out)

    assert run.error is None, run.error
    assert set(_expected_files(ops)) <= run.files()
    run.assert_progress_never_goes_back()


def test_recorder_captures_what_the_iphone_sent(out, tmp_path):
    from fake_iphone.recorder import record_devicelink

    phone = FakeIPhone()
    trace = tmp_path / "trace.jsonl"
    with record_devicelink(trace, udid=phone.udid, raw=True):
        run = run_backup(phone, out)
    assert run.error is None

    recorded = plans.load_trace(trace)
    assert [op["op"] for op in recorded] == [op["op"] for op in phone.plan]
    sent = [(f["path"], f["size"]) for f in plans.uploaded_files(phone.plan) if not f.get("generate")]
    got = [(f["path"], f["size"]) for f in plans.uploaded_files(recorded) if f["path"].rsplit("/", 1)[-1] not in plans.METADATA_FILES]
    assert got == sent

    # ... and replaying it backs up the same files.
    replay = run_backup(FakeIPhone(recorded), tmp_path / "replay")
    assert replay.error is None
    assert replay.files() == run.files()


def test_recorded_traces_are_scrubbed(out, tmp_path):
    # File IDs are unsalted SHA-1s of domain and path, and the iPhone's own file names name apps and
    # photos: a trace keeps neither, nor exact sizes, unless recorded with raw=True.
    from fake_iphone.recorder import record_devicelink

    phone = FakeIPhone()
    trace = tmp_path / "trace.jsonl"
    with record_devicelink(trace, udid=phone.udid):
        run = run_backup(phone, out)
    assert run.error is None

    text = trace.read_text(encoding="utf-8")
    sent = [f for f in plans.uploaded_files(phone.plan) if not f.get("generate")]
    assert not any(f["path"].rsplit("/", 1)[-1] in text or f["device_name"] in text for f in sent)
    assert phone.udid not in text
    recorded = [f for f in plans.uploaded_files(plans.load_trace(trace)) if f["path"].rsplit("/", 1)[-1] not in plans.METADATA_FILES]
    assert [f["path"].split("/")[-2] for f in recorded] == [f["path"].split("/")[-2] for f in sent]  # same <xx> folders
    assert all(f["device_name"].startswith("file-") for f in recorded)
    assert [f["size"] for f in recorded] == [int(float(f"{f['size']:.2g}")) if f["size"] >= 100 else f["size"] for f in sent]

    replay = run_backup(FakeIPhone(plans.load_trace(trace)), tmp_path / "replay")
    assert replay.error is None
    assert len(replay.files()) == len(run.files())
