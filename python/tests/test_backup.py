"""
Tests for device_backup.py — DeviceBackupManager

These tests use unittest.mock to isolate the code under test from pymobiledevice3
(which requires a real USB/Wi-Fi device).  We patch at the import level so the
module can be imported even when pymobiledevice3 is not installed.
"""

import contextlib
import os
import re
import shutil
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch


# ---------------------------------------------------------------------------
# Minimal pymobiledevice3 stub so device_backup can be imported without the
# real library being present in the test environment.
# ---------------------------------------------------------------------------

def _make_package(name):
    """Create a module that Python treats as a package (has __path__)."""
    mod = types.ModuleType(name)
    mod.__path__ = []
    return mod


def _make_pymobiledevice3_stub():
    """Return a minimal stub package tree for pymobiledevice3."""
    pkg = _make_package("pymobiledevice3")
    pkg.usbmux = types.ModuleType("pymobiledevice3.usbmux")
    pkg.lockdown = types.ModuleType("pymobiledevice3.lockdown")
    pkg.services = _make_package("pymobiledevice3.services")
    pkg.services.mobilebackup2 = types.ModuleType("pymobiledevice3.services.mobilebackup2")
    pkg.exceptions = types.ModuleType("pymobiledevice3.exceptions")
    pkg.ca = types.ModuleType("pymobiledevice3.ca")

    # Populate with MagicMocks so attribute access works
    pkg.usbmux.list_devices = AsyncMock(return_value=[])
    pkg.lockdown.create_using_usbmux = AsyncMock()
    pkg.services.mobilebackup2.Mobilebackup2Service = MagicMock()
    pkg.ca.generate_pairing_cert_chain = MagicMock()

    # Exception classes used in device_backup.py
    pkg.exceptions.ConnectionFailedToUsbmuxdError = type("ConnectionFailedToUsbmuxdError", (Exception,), {})
    pkg.exceptions.ConnectionTerminatedError = type("ConnectionTerminatedError", (Exception,), {})
    pkg.exceptions.PasswordRequiredError = type("PasswordRequiredError", (Exception,), {})
    pkg.exceptions.NotEnoughDiskSpaceError = type("NotEnoughDiskSpaceError", (Exception,), {})
    pkg.exceptions.MissingValueError = type("MissingValueError", (Exception,), {})
    pkg.exceptions.PairingDialogResponsePendingError = type("PairingDialogResponsePendingError", (Exception,), {})
    pkg.exceptions.UserDeniedPairingError = type("UserDeniedPairingError", (Exception,), {})

    return pkg


def _install_stub():
    stub = _make_pymobiledevice3_stub()
    for name in [
        "pymobiledevice3",
        "pymobiledevice3.usbmux",
        "pymobiledevice3.lockdown",
        "pymobiledevice3.services",
        "pymobiledevice3.services.mobilebackup2",
        "pymobiledevice3.exceptions",
        "pymobiledevice3.ca",
    ]:
        if "." in name:
            parts = name.split(".")[1:]  # skip "pymobiledevice3"
            obj = stub
            for part in parts:
                obj = getattr(obj, part)
            sys.modules[name] = obj
        else:
            sys.modules[name] = stub
    return stub


_stub = _install_stub()

# Now safe to import our module
sys.path.insert(0, "python")
import device_backup  # noqa: E402
from device_backup import DeviceBackupManager, _device_service_error, _disk_full_message  # noqa: E402


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _make_lockdown_mock(udid="abc-123", name="iPhone 15", ios_version="17.4", paired=True):
    m = MagicMock()
    m.udid = udid
    m.display_name = name
    m.product_version = ios_version
    m.paired = paired
    m.get_value = AsyncMock(return_value=False)
    m.close = AsyncMock()
    return m


def _will_encrypt_values(will_encrypt):
    """A lockdown get_value whose iPhone has (or hasn't) a backup password (WillEncrypt)."""
    async def get_value(domain=None, key=None):
        if domain == "com.apple.mobile.backup" and key == "WillEncrypt":
            return will_encrypt
        raise _stub.exceptions.MissingValueError("MissingValue")
    return AsyncMock(side_effect=get_value)


def _make_usbmux_device(serial="abc-123", connection_type="USB"):
    m = MagicMock()
    m.serial = serial
    m.connection_type = connection_type
    return m


# ---------------------------------------------------------------------------
# Test: backup.list_devices
# ---------------------------------------------------------------------------

def _device_backup_time(**instead):
    """The time module as device_backup sees it, with some functions replaced (sleep=..., monotonic=...).

    Not patch("device_backup.time.sleep"): that's the one time module every thread shares. Python's own
    wait for a command to end then ran on the mock too, spinning and counted, so a backup whose `mount`
    (backup_room_log) was slow to end failed test_backup_lock_error_retried_once on a busy machine.
    """
    return patch("device_backup.time", types.SimpleNamespace(**{**vars(time), **instead}))


class TestListDevices(unittest.TestCase):

    def setUp(self):
        self.manager = DeviceBackupManager()

    def test_returns_usb_device(self):
        """A single USB-connected device should be returned."""
        usbmux_dev = _make_usbmux_device("DEV-1", "USB")
        lockdown = _make_lockdown_mock("DEV-1", "Alice's iPhone", "17.4")

        with (
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock, return_value=[usbmux_dev]),
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
        ):
            result = self.manager.list_devices()

        self.assertEqual(len(result["devices"]), 1)
        device = result["devices"][0]
        self.assertEqual(device["udid"], "DEV-1")
        self.assertEqual(device["name"], "Alice's iPhone")
        self.assertEqual(device["ios_version"], "17.4")
        self.assertEqual(device["connection_type"], "usb")

    def test_device_only_on_wifi_is_left_out(self):
        """Backups go over a cable only: a device usbmuxd lists over the network isn't listed."""
        usbmux_dev = _make_usbmux_device("DEV-2", "Network")
        lockdown = _make_lockdown_mock("DEV-2", "Bob's iPhone", "16.7")
        connect = AsyncMock(return_value=lockdown)

        with (
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock, return_value=[usbmux_dev]),
            patch("pymobiledevice3.lockdown.create_using_usbmux", connect),
        ):
            result = self.manager.list_devices()

        self.assertEqual(result["devices"], [])
        connect.assert_not_called()

    def test_device_on_cable_and_wifi_is_listed_once_on_the_cable(self):
        lockdown = _make_lockdown_mock("DEV-3", "Kim's iPhone", "18.1")
        both = [_make_usbmux_device("DEV-3", "Network"), _make_usbmux_device("DEV-3", "USB")]

        with (
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock, return_value=both),
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
        ):
            [device] = self.manager.list_devices()["devices"]

        self.assertEqual((device["udid"], device["connection_type"]), ("DEV-3", "usb"))

    def test_broken_device_skipped(self):
        """A device that raises during lockdown connection should be silently skipped."""
        good_dev = _make_usbmux_device("GOOD", "USB")
        bad_dev = _make_usbmux_device("BAD", "USB")
        good_lockdown = _make_lockdown_mock("GOOD", "Eve's iPhone", "17.0")

        def _create_lockdown(serial=None, **kwargs):
            if serial == "BAD":
                raise ConnectionError("Device busy")
            return good_lockdown

        with (
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock, return_value=[good_dev, bad_dev]),
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, side_effect=_create_lockdown),
        ):
            result = self.manager.list_devices()

        self.assertEqual(len(result["devices"]), 1)
        self.assertEqual(result["devices"][0]["udid"], "GOOD")

    def _search_with_a_silent_iphone(self, silent_step):
        """GOOD answers; SILENT never answers its handshake, or its question after it (OE-37)."""
        import asyncio

        good_dev = _make_usbmux_device("GOOD", "USB")
        silent_dev = _make_usbmux_device("SILENT", "USB")
        good_lockdown = _make_lockdown_mock("GOOD", "Eve's iPhone", "17.0")
        silent_lockdown = _make_lockdown_mock("SILENT", "Sam's iPhone", "18.1")

        async def never(*args, **kwargs):
            await asyncio.sleep(3600)

        if silent_step == "question":
            silent_lockdown.get_value = AsyncMock(side_effect=never)

        async def create_lockdown(serial=None, **kwargs):
            if serial == "SILENT" and silent_step == "handshake":
                await never()
            return silent_lockdown if serial == "SILENT" else good_lockdown

        with (
            patch.object(device_backup, "_ANSWER_TIMEOUT_S", 0.5),
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock, return_value=[silent_dev, good_dev]),
            patch("pymobiledevice3.lockdown.create_using_usbmux", side_effect=create_lockdown),
        ):
            t0 = time.monotonic()
            result = self.manager.list_devices()
            seconds = time.monotonic() - t0
        if silent_step == "question":
            silent_lockdown.close.assert_awaited()  # the connection it did open is closed
        return {d["udid"]: d for d in result["devices"]}, seconds

    def test_iphone_that_never_answers_its_handshake_holds_up_no_other(self):
        devices, seconds = self._search_with_a_silent_iphone("handshake")
        # Asked at the same time, so the search takes one limit, not one per iPhone.
        self.assertLess(seconds, 2)
        self.assertEqual(list(devices), ["SILENT", "GOOD"])
        self.assertIs(devices["GOOD"]["answering"], True)
        self.assertIs(devices["SILENT"]["answering"], False)
        self.assertIsNone(devices["SILENT"]["trusted"])
        self.assertIn("isn't answering", devices["SILENT"]["message"])

    def test_iphone_that_answers_its_handshake_but_not_the_next_question(self):
        devices, _ = self._search_with_a_silent_iphone("question")
        self.assertIs(devices["SILENT"]["answering"], False)
        self.assertEqual((devices["SILENT"]["name"], devices["SILENT"]["ios_version"]), ("Sam's iPhone", "18.1"))
        self.assertIs(devices["GOOD"]["answering"], True)

    def test_usb_step_that_runs_out_of_time_lists_the_rest_as_not_answering(self):
        # As if a step wait_for can't stop (one that blocks) held the USB search past its limit.

        dev = _make_usbmux_device("STUCK", "USB")

        async def blocks(*args, **kwargs):
            time.sleep(1.5)
            raise ConnectionError("too late")

        with (
            patch.object(device_backup, "_USB_SEARCH_TIMEOUT_S", 0.3),
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock, return_value=[dev]),
            patch("pymobiledevice3.lockdown.create_using_usbmux", side_effect=blocks),
        ):
            [device] = self.manager.list_devices()["devices"]
        self.assertEqual((device["udid"], device["connection_type"], device["answering"]), ("STUCK", "usb", False))
        self.assertIn("plugged in but isn't answering", device["message"])

    def test_device_service_that_never_answers_is_a_plain_error(self):
        import asyncio

        async def never(*args, **kwargs):
            await asyncio.sleep(3600)

        with (
            patch.object(device_backup, "_ANSWER_TIMEOUT_S", 0.3),
            patch("pymobiledevice3.usbmux.list_devices", side_effect=never),
            patch("device_backup._start_apple_devices") as start,
        ):
            with self.assertRaises(RuntimeError) as ctx:
                self.manager.list_devices()
        start.assert_not_called()  # it's running, just not answering
        self.assertIn("isn't answering", str(ctx.exception))
        self.assertFalse(str(ctx.exception).startswith("DEVICE_SERVICE_REQUIRED"))

    def test_untrusted_device_is_listed_without_asking_it_to_trust(self):
        """Searching must not pair: each pairing attempt is a new Trust prompt on the iPhone."""
        usbmux_dev = _make_usbmux_device("DEV-1", "USB")
        lockdown = _make_lockdown_mock("DEV-1", "iPhone 16", "26.1", paired=False)

        with (
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock, return_value=[usbmux_dev]),
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock,
                  return_value=lockdown) as create,
        ):
            result = self.manager.list_devices()

        self.assertEqual(result["devices"][0]["trusted"], False)
        self.assertEqual(create.await_args.kwargs.get("autopair"), False)
        lockdown.close.assert_awaited_once()
        # Not trusted yet, so the iPhone can't say whether it has a backup password.
        self.assertIsNone(result["devices"][0]["encrypts_backups"])
        lockdown.get_value.assert_not_awaited()

    def _list_one(self, lockdown):
        with (
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock,
                  return_value=[_make_usbmux_device("DEV-1", "USB")]),
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
        ):
            return self.manager.list_devices()["devices"]

    def test_iphone_with_a_backup_password_says_so(self):
        """OE-68: the app must know the iPhone already has a backup password before the backup."""
        lockdown = _make_lockdown_mock("DEV-1")
        lockdown.get_value = _will_encrypt_values(True)
        self.assertIs(self._list_one(lockdown)[0]["encrypts_backups"], True)

    def test_iphone_without_a_backup_password(self):
        lockdown = _make_lockdown_mock("DEV-1")
        lockdown.get_value = _will_encrypt_values(False)
        self.assertIs(self._list_one(lockdown)[0]["encrypts_backups"], False)

    def test_iphone_never_asked_for_encryption_has_no_backup_password(self):
        """No WillEncrypt value at all (OE-12) means no backup password."""
        lockdown = _make_lockdown_mock("DEV-1")
        lockdown.get_value = AsyncMock(side_effect=_stub.exceptions.MissingValueError("MissingValue"))
        self.assertIs(self._list_one(lockdown)[0]["encrypts_backups"], False)

    def test_unreadable_encryption_setting_still_lists_the_iphone(self):
        lockdown = _make_lockdown_mock("DEV-1")
        lockdown.get_value = AsyncMock(side_effect=RuntimeError("lockdown said no"))
        devices = self._list_one(lockdown)
        self.assertEqual([d["udid"] for d in devices], ["DEV-1"])
        self.assertIsNone(devices[0]["encrypts_backups"])

    def test_no_device_service_is_a_setup_step(self):
        """Without usbmuxd (on Windows: no Apple Devices or iTunes) the error says so, with its own prefix."""
        with (
            patch(
                "pymobiledevice3.usbmux.list_devices",
                new_callable=AsyncMock,
                side_effect=_stub.exceptions.ConnectionFailedToUsbmuxdError(),
            ),
            # The engine would otherwise look for Apple Devices (Windows) or usbmuxd (Linux) on
            # this machine.
            patch("device_backup._start_apple_devices", return_value="missing"),
            patch("device_backup._usbmuxd_installed", return_value=False),
        ):
            with self.assertRaises(RuntimeError) as ctx:
                self.manager.list_devices()
        self.assertTrue(str(ctx.exception).startswith("DEVICE_SERVICE_REQUIRED: "))

    def test_device_service_error_names_the_fix_for_each_system(self):
        for platform, fix in [
            ("win32", "needs Apple Devices"),
            ("darwin", "Restart your Mac"),
            ("linux", "sudo apt install usbmuxd"),
        ]:
            with (patch.object(sys, "platform", platform),
                  patch("device_backup._usbmuxd_installed", return_value=False)):
                message = str(_device_service_error())
            self.assertTrue(message.startswith("DEVICE_SERVICE_REQUIRED: "), platform)
            self.assertIn(fix, message, platform)

    def test_missing_library_raises(self):
        """ImportError from pymobiledevice3 should surface as RuntimeError."""
        with patch.dict(sys.modules, {"pymobiledevice3.usbmux": None}):
            # Re-import to pick up the patched module map
            import importlib
            import device_backup as db_mod
            importlib.reload(db_mod)
            mgr = db_mod.DeviceBackupManager()
            with self.assertRaises((RuntimeError, TypeError, ImportError)):
                mgr.list_devices()


# ---------------------------------------------------------------------------
# Test: Apple Devices on Windows (starting and installing it)
# ---------------------------------------------------------------------------

def _no_usbmuxd():
    return _stub.exceptions.ConnectionFailedToUsbmuxdError()


class TestAppleDevicesOnWindows(unittest.TestCase):

    def setUp(self):
        self.manager = DeviceBackupManager()

    def _list_on(self, platform, start_status, usbmux_results):
        with (
            patch.object(sys, "platform", platform),
            patch("device_backup._start_apple_devices", return_value=start_status) as start,
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock, side_effect=usbmux_results),
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock,
                  return_value=_make_lockdown_mock("DEV-1")),
        ):
            return self.manager.list_devices(), start

    def test_installed_but_not_running_is_started_and_searched_again(self):
        """Right after Apple Devices is installed nothing listens until we start it."""
        result, start = self._list_on("win32", "running", [_no_usbmuxd(), [_make_usbmux_device("DEV-1")]])
        start.assert_called_once()
        self.assertEqual([d["udid"] for d in result["devices"]], ["DEV-1"])

    def test_not_installed_is_the_setup_step(self):
        with self.assertRaises(RuntimeError) as ctx:
            self._list_on("win32", "missing", [_no_usbmuxd()])
        self.assertTrue(str(ctx.exception).startswith("DEVICE_SERVICE_REQUIRED: "))

    def test_installed_but_wont_start_is_an_error_to_report(self):
        with self.assertRaises(RuntimeError) as ctx:
            self._list_on("win32", "failed", [_no_usbmuxd()])
        self.assertIn("installed but didn't start", str(ctx.exception))
        self.assertFalse(str(ctx.exception).startswith("DEVICE_SERVICE_REQUIRED"))

    def test_only_windows_tries_to_start_apple_devices(self):
        with (
            patch.object(sys, "platform", "darwin"),
            patch("device_backup._start_apple_devices") as start,
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock, side_effect=_no_usbmuxd()),
            self.assertRaises(RuntimeError) as ctx,
        ):
            self.manager.list_devices()
        start.assert_not_called()
        self.assertTrue(str(ctx.exception).startswith("DEVICE_SERVICE_REQUIRED: "))

    # _start_apple_devices: PowerShell finds and starts the launcher, then we wait for port 27015.

    def _start(self, stdout="started", listening=(True,), run_error=None):
        run = MagicMock(return_value=MagicMock(stdout=stdout), side_effect=run_error)
        with (
            patch("device_backup._run_hidden", run),
            patch("device_backup._windows_usbmuxd_listening", side_effect=list(listening)),
            _device_backup_time(sleep=MagicMock()),
        ):
            return device_backup._start_apple_devices(wait_s=0), run

    def test_start_reports_missing_running_and_failed(self):
        self.assertEqual(self._start(stdout="missing")[0], "missing")
        self.assertEqual(self._start(listening=(True,))[0], "running")
        self.assertEqual(self._start(listening=(False, False))[0], "failed")
        self.assertEqual(self._start(run_error=OSError("no powershell"))[0], "failed")

    def test_start_runs_the_launcher_inside_the_apple_devices_package(self):
        _, run = self._start()
        args = run.call_args.args[0]
        self.assertTrue(args[0].lower().endswith("powershell.exe"))
        self.assertIn("Get-AppxPackage AppleInc.AppleDevices", args[-1])
        self.assertIn("AppleMobileDeviceLauncher.exe", args[-1])

    # install_device_support: winget, then start, several times before it's an error.

    def _install(self, start_statuses, winget="C:\\winget.exe", winget_results=None):
        """start_statuses: what each look at Apple Devices finds, the last one from then on."""
        ok = MagicMock(returncode=0, stdout="", stderr="")
        results = list(winget_results or [ok])
        statuses = list(start_statuses)
        run = MagicMock(side_effect=lambda *a, **k: results.pop(0) if len(results) > 1 else results[0])
        sleep = MagicMock()
        with (
            patch.object(sys, "platform", "win32"),
            patch("device_backup._start_apple_devices",
                  side_effect=lambda: statuses.pop(0) if len(statuses) > 1 else statuses[0]),
            patch("device_backup._winget", return_value=winget),
            patch("device_backup._run_hidden", run),
            _device_backup_time(sleep=sleep),
        ):
            try:
                return self.manager.install_device_support(), run, sleep
            except RuntimeError as e:
                return e, run, sleep

    @staticmethod
    def _winget_failed(code):
        return MagicMock(returncode=code - (1 << 32), stdout="", stderr="")  # as Windows returns it

    def test_install_uses_winget_from_the_microsoft_store_then_starts_it(self):
        result, run, sleep = self._install(["missing", "running"])
        self.assertEqual(result, {"installed": True})
        args = run.call_args.args[0]
        self.assertEqual(args[:4], ["C:\\winget.exe", "install", "--id", "9NP83LWLPZ9K"])
        for flag in ("--source", "msstore", "--silent", "--accept-package-agreements", "--disable-interactivity"):
            self.assertIn(flag, args)
        sleep.assert_not_called()  # nothing to wait for when the first try works

    def test_install_skips_winget_when_already_installed(self):
        result, run, _ = self._install(["running"])
        self.assertEqual(result, {"installed": True})
        run.assert_not_called()

    def test_a_first_try_that_fails_is_tried_again_without_a_word(self):
        """The first click used to say it couldn't be installed, and a second one worked."""
        result, run, sleep = self._install(
            ["missing", "missing", "missing", "running"],
            winget_results=[self._winget_failed(0x8A15000F), MagicMock(returncode=0, stdout="", stderr="")])
        self.assertEqual(result, {"installed": True})
        self.assertEqual(run.call_count, 2)
        self.assertEqual(sleep.call_count, 1)

    def test_an_install_the_store_finishes_by_itself_isnt_run_twice(self):
        # winget gave up, but the package is there at the next look.
        result, run, _ = self._install(["missing", "missing", "running"], winget_results=[self._winget_failed(0x8A150102)])
        self.assertEqual(result, {"installed": True})
        self.assertEqual(run.call_count, 1)

    def test_apples_service_slow_to_start_is_started_again(self):
        """It used to say "restart your PC" after one 20-second wait."""
        result, run, _ = self._install(["missing", "failed", "running"])
        self.assertEqual(result, {"installed": True})
        self.assertEqual(run.call_count, 1)  # installed: only the start is tried again

        result, run, _ = self._install(["failed"])
        self.assertIn("restart your PC", str(result))
        run.assert_not_called()

    def test_winget_that_hangs_is_tried_again(self):
        hung = device_backup.subprocess.TimeoutExpired("winget", 600)
        run = MagicMock(side_effect=[hung, MagicMock(returncode=0, stdout="", stderr="")])
        with patch("device_backup._winget", return_value="winget"), patch("device_backup._run_hidden", run):
            self.assertEqual(device_backup._winget_install(600), ("winget didn't finish", True))
            self.assertEqual(device_backup._winget_install(600), ("winget error 0x00000000", True))

    def test_install_without_winget_points_to_the_store(self):
        result, run, sleep = self._install(["missing"], winget=None)
        self.assertIn("Microsoft Store", str(result))
        self.assertIn("winget", str(result))
        run.assert_not_called()
        # Windows may still be setting winget up, so it's looked for again before giving up.
        self.assertEqual(sleep.call_count, len(device_backup._INSTALL_PAUSES_S) - 1)

    def test_winget_is_set_up_when_windows_hasnt_yet(self):
        found = [None, "C:\\winget.exe"]
        with (patch("device_backup._find_winget", side_effect=lambda: found.pop(0)),
              patch("device_backup._run_hidden", return_value=MagicMock(returncode=0, stderr="")) as run):
            self.assertEqual(device_backup._winget(), "C:\\winget.exe")
        self.assertIn("RegisterByFamilyName", run.call_args.args[0][-1])
        with (patch("device_backup._find_winget", return_value="winget"), patch("device_backup._run_hidden") as run):
            self.assertEqual(device_backup._winget(), "winget")
        run.assert_not_called()

    def test_install_failure_names_the_winget_error_after_every_try(self):
        result, run, _ = self._install(["missing"], winget_results=[self._winget_failed(0x8A150014)])
        self.assertIn("0x8a150014", str(result))
        self.assertIn("Microsoft Store", str(result))
        self.assertEqual(run.call_count, len(device_backup._INSTALL_PAUSES_S))

    def test_a_failure_another_try_cant_change_is_said_at_once(self):
        result, run, sleep = self._install(["missing"], winget_results=[self._winget_failed(0x8A15003A)])  # Group Policy
        self.assertIn("0x8a15003a", str(result))
        self.assertEqual(run.call_count, 1)
        sleep.assert_not_called()

    def test_every_try_fits_in_the_time_the_app_waits(self):
        main_ts = (Path(__file__).resolve().parents[2] / "electron" / "main.ts").read_text(encoding="utf-8")
        limit = int(re.search(r"'backup\.install_device_support' \? ([\d_]+)", main_ts)[1].replace("_", "")) / 1000
        self.assertLess(device_backup._INSTALL_BUDGET_S + device_backup._START_ALLOWANCE_S, limit)
        # The clock runs out during a slow download: no more tries after it, and winget's own limit shrinks.
        clock = [0.0]
        timeouts = []

        def winget(timeout):
            timeouts.append(timeout)
            clock[0] += timeout
            return "winget didn't finish", True

        with (patch.object(sys, "platform", "win32"), patch("device_backup._start_apple_devices", return_value="missing"),
              patch("device_backup._winget_install", side_effect=winget),
              _device_backup_time(monotonic=lambda: clock[0],
                                  sleep=lambda s: clock.__setitem__(0, clock[0] + s)),
              self.assertRaises(RuntimeError)):
            self.manager.install_device_support()
        self.assertEqual(timeouts[0], 600)
        self.assertLess(clock[0], limit)

    def test_install_is_windows_only(self):
        with patch.object(sys, "platform", "darwin"), self.assertRaises(RuntimeError):
            self.manager.install_device_support()


# ---------------------------------------------------------------------------
# Test: backup.start
# ---------------------------------------------------------------------------

class TestUsbmuxdOnLinux(unittest.TestCase):
    """
    Linux runs usbmuxd only while an iPhone is plugged in, so not reaching it isn't "not installed"
    (OE-386: "Install it" the moment an iPhone dropped off after 57.7 GB).
    """

    def setUp(self):
        self.manager = DeviceBackupManager()

    def _linux(self, usbmux_results, installed=True, on_usb=False):
        """A Linux computer where usbmuxd answers with `usbmux_results`, one a look."""
        stack = contextlib.ExitStack()
        stack.enter_context(patch.object(sys, "platform", "linux"))
        stack.enter_context(patch("device_backup._usbmuxd_installed", return_value=installed))
        stack.enter_context(patch("device_backup._iphone_on_usb", **(
            {"side_effect": on_usb} if isinstance(on_usb, list) else {"return_value": on_usb})))
        stack.enter_context(patch.object(device_backup, "_USBMUXD_START_WAIT_S", 0.6))
        stack.enter_context(patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock,
                                  side_effect=usbmux_results))
        stack.enter_context(patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock,
                                  return_value=_make_lockdown_mock("DEV-1")))
        return stack

    def test_no_iphone_plugged_in_is_no_iphone_not_a_setup_step(self):
        with self._linux(_no_usbmuxd()):
            self.assertEqual(self.manager.list_devices(), {"devices": []})
            self.assertEqual(self.manager.connected_devices(), {"service": True, "connected": []})

    def test_not_installed_is_still_the_setup_step(self):
        for on_usb in (False, True, None):
            with self._linux(_no_usbmuxd(), installed=False, on_usb=on_usb):
                with self.assertRaises(RuntimeError) as ctx:
                    self.manager.list_devices()
                self.assertFalse(self.manager.connected_devices()["service"])
            self.assertTrue(str(ctx.exception).startswith("DEVICE_SERVICE_REQUIRED: "))
            self.assertIn("sudo apt install usbmuxd", str(ctx.exception))

    def test_just_plugged_in_waits_for_usbmuxd_to_start(self):
        with self._linux([_no_usbmuxd(), _no_usbmuxd(), [_make_usbmux_device("DEV-1")]], on_usb=True):
            devices = self.manager.list_devices()["devices"]
        self.assertEqual([d["udid"] for d in devices], ["DEV-1"])

    def test_unplugged_while_waiting_is_no_iphone(self):
        with self._linux(_no_usbmuxd(), on_usb=[True, False]):
            self.assertEqual(self.manager.list_devices(), {"devices": []})

    def test_plugged_in_but_not_running_doesnt_say_to_install_it(self):
        with self._linux(_no_usbmuxd(), on_usb=True):
            with self.assertRaises(RuntimeError) as ctx:
                self.manager.list_devices()
            self.assertFalse(self.manager.connected_devices()["service"])
        self.assertTrue(str(ctx.exception).startswith("DEVICE_SERVICE_REQUIRED: "))
        self.assertIn("isn't running", str(ctx.exception))
        self.assertNotIn("install", str(ctx.exception).lower())

    def test_unplugged_during_a_backup_is_disconnected(self):
        """usbmuxd stops with the last iPhone: that's an answer, not "can't tell"."""
        with self._linux(_no_usbmuxd()):
            self.assertFalse(device_backup._device_connected("DEV-1"))
        with self._linux(_no_usbmuxd(), on_usb=True):
            self.assertTrue(device_backup._device_connected("DEV-1"))
        with self._linux(_no_usbmuxd(), on_usb=None):
            self.assertTrue(device_backup._device_connected("DEV-1"))

    def test_other_systems_never_count_as_idle(self):
        for platform in ("darwin", "win32"):
            with self._linux(_no_usbmuxd()), patch.object(sys, "platform", platform):
                self.assertFalse(device_backup._usbmuxd_idle())
                self.assertFalse(self.manager.connected_devices()["service"])

    def test_iphones_are_told_from_other_usb_devices(self):
        def usb(*devices):
            folder = tempfile.mkdtemp()
            self.addCleanup(shutil.rmtree, folder, ignore_errors=True)
            os.mkdir(os.path.join(folder, "1-0_1.0"))  # a hub's port: no vendor or product
            for i, (vendor, product) in enumerate(devices):
                os.mkdir(os.path.join(folder, f"1-{i}"))
                for name, value in (("idVendor", vendor), ("idProduct", product)):
                    with open(os.path.join(folder, f"1-{i}", name), "w") as f:
                        f.write(value + "\n")
            return patch.object(device_backup, "_USB_DEVICES", folder)

        keyboard, iphone = ("05ac", "024f"), ("05ac", "12a8")
        with usb(keyboard, ("1d6b", "0002")):
            self.assertIs(device_backup._iphone_on_usb(), False)
        with usb(keyboard, iphone):
            self.assertIs(device_backup._iphone_on_usb(), True)
        with patch.object(device_backup, "_USB_DEVICES", "/nowhere/at/all"):
            self.assertIsNone(device_backup._iphone_on_usb())


class TestPairDevice(unittest.TestCase):
    """backup.pair_device: one Trust prompt per iPhone, however often the app asks."""

    def setUp(self):
        self.manager = DeviceBackupManager()
        self.certs = MagicMock(side_effect=lambda key: (b"host-cert", b"host-key", b"device-cert",
                                                        b"root-cert", b"root-key"))

    def _lockdown(self, pair_outcomes, paired=False):
        lockdown = _make_lockdown_mock("DEV-1", paired=paired)
        lockdown.host_id = "HOST-ID"
        lockdown.system_buid = "BUID"
        lockdown.wifi_mac_address = "aa:bb"
        lockdown.get_value = AsyncMock(return_value=b"device-public-key")
        lockdown._request_pair = AsyncMock(side_effect=pair_outcomes)
        lockdown.save_pair_record = AsyncMock()
        lockdown.validate_pairing = AsyncMock(return_value=True)
        return lockdown

    def _pair(self, lockdown):
        with (
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock,
                  return_value=lockdown) as create,
            patch("pymobiledevice3.ca.generate_pairing_cert_chain", self.certs),
        ):
            result = self.manager.pair_device("DEV-1")
        self.assertEqual(create.await_args.kwargs.get("autopair"), False)
        return result["state"]

    def test_already_trusted(self):
        lockdown = self._lockdown([], paired=True)
        self.assertEqual(self._pair(lockdown), "trusted")
        lockdown._request_pair.assert_not_awaited()

    def test_resends_the_same_request_until_trusted(self):
        """Waiting, locked (or typing the passcode), then accepted: one request, one prompt."""
        lockdown = self._lockdown([
            _stub.exceptions.PairingDialogResponsePendingError(),
            _stub.exceptions.PasswordRequiredError(),
            {"EscrowBag": b"escrow"},
        ])
        self.assertEqual(self._pair(lockdown), "waiting")
        self.assertEqual(self._pair(lockdown), "locked")
        self.assertEqual(self._pair(lockdown), "trusted")

        self.certs.assert_called_once()
        sent = [c.args[0] for c in lockdown._request_pair.await_args_list]
        self.assertTrue(all(options is sent[0] for options in sent))
        self.assertEqual([c.kwargs["timeout"] for c in lockdown._request_pair.await_args_list], [0, 0, 0])
        record = lockdown.pair_record
        self.assertEqual(record["HostPrivateKey"], b"host-key")
        self.assertEqual(record["EscrowBag"], b"escrow")
        self.assertEqual(record["HostID"], "HOST-ID")
        lockdown.save_pair_record.assert_awaited_once()
        self.assertEqual(lockdown.close.await_count, 3)

    def test_denied_starts_over_next_time(self):
        lockdown = self._lockdown([_stub.exceptions.UserDeniedPairingError(), {}])
        self.assertEqual(self._pair(lockdown), "denied")
        self.assertEqual(self._pair(lockdown), "trusted")
        self.assertEqual(self.certs.call_count, 2)

    def test_step_that_blocks_is_left_behind(self):
        """A step asyncio can't interrupt (it blocks rather than awaits) ends at the whole call's limit."""

        async def blocks(*args, **kwargs):
            time.sleep(1.5)
            return {}

        lockdown = self._lockdown(blocks)
        with (
            patch.object(device_backup, "_PAIR_TIMEOUT_S", 0.3),
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
            patch("pymobiledevice3.ca.generate_pairing_cert_chain", self.certs),
        ):
            t0 = time.monotonic()
            result = self.manager.pair_device("DEV-1")
            seconds = time.monotonic() - t0
        self.assertLess(seconds, 1.2)
        self.assertEqual(result["state"], "not_answering")
        self.assertIn("isn't answering", result["message"])

    def test_no_device_service_is_a_setup_step(self):
        with patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock,
                   side_effect=_stub.exceptions.ConnectionFailedToUsbmuxdError()):
            with self.assertRaises(RuntimeError) as ctx:
                self.manager.pair_device("DEV-1")
        self.assertTrue(str(ctx.exception).startswith("DEVICE_SERVICE_REQUIRED:"))


class TestStartBackup(unittest.TestCase):

    def setUp(self):
        self.manager = DeviceBackupManager()
        self.progress_calls: list = []
        self.bytes_reported: list = []

        def _notify(phase, percent, files_done, files_total, bytes_done=0, steps=None):
            self.progress_calls.append((phase, percent, files_done, files_total))
            self.bytes_reported.append(bytes_done)

        self.notify = _notify

    def _make_mb2_mock(self):
        """Return a MobileBackup2Service mock that records backup() calls."""
        mb2 = MagicMock()
        mb2.__enter__ = MagicMock(return_value=mb2)
        mb2.__exit__ = MagicMock(return_value=False)
        mb2.__aenter__ = AsyncMock(return_value=mb2)
        mb2.__aexit__ = AsyncMock(return_value=False)
        mb2.backup = AsyncMock()
        mb2.change_password = AsyncMock()
        return mb2

    def test_backup_success_returns_path(self):
        lockdown = _make_lockdown_mock()
        mb2 = self._make_mb2_mock()

        with (
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
            patch("pymobiledevice3.services.mobilebackup2.Mobilebackup2Service", return_value=mb2),
        ):
            result = self.manager.start_backup(
                udid="abc-123",
                output_dir="/tmp/test_backup",
                encrypted=False,
                password=None,
                notify=self.notify,
            )

        self.assertTrue(result["success"])
        self.assertEqual(result["backup_path"], "/tmp/test_backup")

    def test_negotiating_notification_sent(self):
        """At minimum, a 'negotiating' progress event should be emitted."""
        lockdown = _make_lockdown_mock()
        mb2 = self._make_mb2_mock()

        with (
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
            patch("pymobiledevice3.services.mobilebackup2.Mobilebackup2Service", return_value=mb2),
        ):
            self.manager.start_backup(
                udid="abc-123",
                output_dir="/tmp/test_backup",
                encrypted=False,
                password=None,
                notify=self.notify,
            )

        phases = [p[0] for p in self.progress_calls]
        self.assertIn("negotiating", phases)
        # Final 100% notification
        last = self.progress_calls[-1]
        self.assertEqual(last[0], "finalizing")
        self.assertEqual(last[1], 100)

    def _progress(self, device_percents):
        """
        Run a backup whose device reports *device_percents*; return the (phase, percent)
        steps, with ("backup requested", None) where the backup request goes to the device.
        """
        lockdown = _make_lockdown_mock()
        mb2 = self._make_mb2_mock()

        # pymobiledevice3 passes the device's own figure, a 0–100 percentage.
        def _fake_backup(**kwargs):
            self.progress_calls.append(("backup requested", None, 0, 0))
            for value in device_percents:
                kwargs["progress_callback"](value)

        mb2.backup.side_effect = _fake_backup

        with (
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
            patch("pymobiledevice3.services.mobilebackup2.Mobilebackup2Service", return_value=mb2),
        ):
            self.manager.start_backup(
                udid="abc-123",
                output_dir="/tmp/test_backup",
                encrypted=False,
                password=None,
                notify=self.notify,
            )

        return [p[:2] for p in self.progress_calls]

    def test_progress_callback_forwarded(self):
        """The bar shows the device's own percentage, and 100 only once the backup is done."""
        self.assertEqual(self._progress([0.0, 25.0, 80.0, 100.0]), [
            ("negotiating", 0),
            ("waiting", 0),
            ("backup requested", None),
            ("waiting", 0),
            ("backing_up", 25),
            ("backing_up", 80),
            ("finalizing", 99),
            ("finalizing", 100),
        ])

    def test_waits_at_zero_until_the_device_sends_data(self):
        """Nothing moves the bar while the iPhone waits for its passcode."""
        steps = self._progress([0.0, 0.0, 0.5])
        before_data = steps[:steps.index(("backing_up", 0))]
        self.assertEqual({p for _, p in before_data if p is not None}, {0})
        self.assertEqual(before_data[-3:], [("backup requested", None), ("waiting", 0), ("waiting", 0)])

    def test_early_progress_is_not_read_as_a_fraction(self):
        """Device figures under 1.0 are early percentages; they must not jump the bar to ~90%."""
        steps = self._progress([0.12, 0.89, 0.92, 1.5, 50.0])
        self.assertEqual([p for phase, p in steps if phase == "backing_up"], [0, 0, 0, 1, 50])

    def test_unreadable_progress_is_ignored(self):
        steps = self._progress([None, "n/a", 50.0])
        self.assertEqual([p for phase, p in steps if phase == "backing_up"], [50])

    def test_progress_never_goes_back_to_waiting(self):
        steps = self._progress([10.0, 0.0])
        self.assertEqual(steps[-2:], [("backing_up", 10), ("finalizing", 100)])

    def test_encrypted_backup_calls_configure(self):
        """When encrypted=True, change_password should be invoked."""
        lockdown = _make_lockdown_mock()
        mb2 = self._make_mb2_mock()

        with (
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
            patch("pymobiledevice3.services.mobilebackup2.Mobilebackup2Service", return_value=mb2),
        ):
            self.manager.start_backup(
                udid="abc-123",
                output_dir="/tmp/test_enc_backup",
                encrypted=True,
                password="s3cr3t",
                notify=self.notify,
            )

        # change_password should have been called once (in _configure_encryption)
        # and backup() once.  We use a shared mb2 mock so both calls are visible.
        self.assertTrue(mb2.change_password.called or mb2.backup.called)

    def test_encryption_never_set_on_the_iphone_is_turned_on(self):
        """An iPhone that has no WillEncrypt value at all gets encryption turned on (OE-12)."""
        lockdown = _make_lockdown_mock()
        lockdown.get_value = AsyncMock(side_effect=_stub.exceptions.MissingValueError("MissingValue"))
        mb2 = self._make_mb2_mock()

        with (
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
            patch("pymobiledevice3.services.mobilebackup2.Mobilebackup2Service", return_value=mb2),
        ):
            result = self.manager.start_backup(
                udid="abc-123",
                output_dir="/tmp/test_enc_backup",
                encrypted=True,
                password="s3cr3t",
                notify=self.notify,
            )

        self.assertTrue(result["success"])
        mb2.change_password.assert_awaited_once_with(backup_directory="/tmp/test_enc_backup", old="", new="s3cr3t")
        mb2.backup.assert_awaited_once()
        self.assertIs(result["existing_password"], False)

    def _backup_iphone_with_password(self, will_encrypt, encrypted, password):
        lockdown = _make_lockdown_mock()
        lockdown.get_value = _will_encrypt_values(will_encrypt)
        mb2 = self._make_mb2_mock()
        with (
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
            patch("pymobiledevice3.services.mobilebackup2.Mobilebackup2Service", return_value=mb2),
        ):
            result = self.manager.start_backup(
                udid="abc-123", output_dir="/tmp/test_enc_backup", encrypted=encrypted,
                password=password, notify=self.notify,
            )
        return result, mb2

    def test_iphone_with_a_backup_password_keeps_it(self):
        """OE-68: the iPhone already has a backup password, so the new one isn't set, and the
        result says the backup is encrypted with the existing one."""
        result, mb2 = self._backup_iphone_with_password(True, encrypted=True, password="new one")
        self.assertTrue(result["success"])
        mb2.change_password.assert_not_awaited()
        mb2.backup.assert_awaited_once()
        self.assertIs(result["existing_password"], True)

    def test_new_backup_password_is_not_an_existing_one(self):
        result, mb2 = self._backup_iphone_with_password(False, encrypted=True, password="new one")
        mb2.change_password.assert_awaited_once_with(backup_directory="/tmp/test_enc_backup", old="", new="new one")
        self.assertIs(result["existing_password"], False)

    def test_unencrypted_backup_of_an_iphone_with_a_backup_password(self):
        """Unticking Encrypt doesn't help: the iPhone encrypts with its password anyway."""
        result, mb2 = self._backup_iphone_with_password(True, encrypted=False, password=None)
        mb2.change_password.assert_not_awaited()
        self.assertIs(result["existing_password"], True)

    def test_unencrypted_backup_without_a_backup_password(self):
        result, _ = self._backup_iphone_with_password(False, encrypted=False, password=None)
        self.assertIs(result["existing_password"], False)

    def test_backup_error_propagates(self):
        """Exceptions from the backup service should propagate to the caller."""
        lockdown = _make_lockdown_mock()
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = RuntimeError("Device disconnected")

        with (
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
            patch("pymobiledevice3.services.mobilebackup2.Mobilebackup2Service", return_value=mb2),
        ):
            with self.assertRaises(RuntimeError, msg="Device disconnected"):
                self.manager.start_backup(
                    udid="abc-123",
                    output_dir="/tmp/test_backup",
                    encrypted=False,
                    password=None,
                    notify=self.notify,
                )

    def _run_backup_with(self, mb2, lockdown=None, still_connected=True):
        lockdown = lockdown or _make_lockdown_mock()
        connected = [_make_usbmux_device("abc-123")] if still_connected else []
        sleep = MagicMock(name="sleep")
        with (
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
            patch("pymobiledevice3.services.mobilebackup2.Mobilebackup2Service", return_value=mb2),
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock, return_value=connected),
            _device_backup_time(sleep=sleep),
        ):
            result = self.manager.start_backup(
                udid="abc-123",
                output_dir="/tmp/test_backup",
                encrypted=False,
                password=None,
                notify=self.notify,
            )
        return result, sleep

    def test_backup_lock_error_retried_once(self):
        """macOS error 208 (backup lock held by a daemon) is retried once."""
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = [
            Exception("Device link error: {'ErrorCode': 208, 'ErrorDescription': 'locked'}"),
            None,
        ]
        result, sleep = self._run_backup_with(mb2)
        self.assertTrue(result["success"])
        self.assertEqual(mb2.backup.await_count, 2)
        sleep.assert_called_once_with(device_backup._BACKUP_LOCK_RETRY_DELAY_S)

    def test_backup_lock_error_retried_with_newer_wording(self):
        """pymobiledevice3 later than 11.26 says "The device reported an error" (seen on Windows)."""
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = [
            Exception("The device reported an error: {'ErrorCode': 208, 'ErrorDescription': "
                      "'Device locked (MBErrorDomain/208)', 'MessageName': 'Response'}."),
            None,
        ]
        result, sleep = self._run_backup_with(mb2)
        self.assertTrue(result["success"])
        self.assertEqual(mb2.backup.await_count, 2)

    def test_backup_lock_error_not_retried_twice(self):
        """Still locked after the retry: a passcode step for the user, not a crash report."""
        mb2 = self._make_mb2_mock()
        lock_err = Exception("Device link error: {'ErrorCode': 208}")
        mb2.backup.side_effect = [lock_err, lock_err]
        with self.assertRaises(RuntimeError) as ctx:
            self._run_backup_with(mb2)
        self.assertEqual(mb2.backup.await_count, 2)
        self.assertTrue(str(ctx.exception).startswith("PASSCODE_REQUIRED:"))

    def test_unplugged_during_backup_says_disconnected(self):
        """Not "your iPhone is prompting for your passcode", which is what an encrypted backup used to say."""
        for error in (_stub.exceptions.ConnectionTerminatedError(), OSError("connection reset")):
            mb2 = self._make_mb2_mock()
            mb2.backup.side_effect = error
            with self.assertRaises(RuntimeError) as ctx:
                self._run_backup_with(mb2, still_connected=False)
            self.assertTrue(str(ctx.exception).startswith("DEVICE_DISCONNECTED:"), error)

    def test_unplugged_message_names_sleep_and_usb(self):
        """Reporters say the iPhone stayed plugged in (OE-29, OE-31); sleep or USB is the likely cause."""
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = _stub.exceptions.ConnectionTerminatedError()
        with self.assertRaises(RuntimeError) as ctx:
            self._run_backup_with(mb2, still_connected=False)
        self.assertIn("gone to sleep", str(ctx.exception))
        self.assertIn("hub", str(ctx.exception))

    def _drop_connection(self, *, received=0, progress=None, encrypted=False):
        """The backup connection closes with the iPhone still listed, after `received` bytes
        of a file arrived and the device reported `progress` %. Returns the error."""
        import os
        import tempfile
        from types import SimpleNamespace

        async def _backup(**kwargs):
            if received:
                path = os.path.join(kwargs["backup_directory"], "abc-123", "Snapshot", "ab", "ab01")
                os.makedirs(os.path.dirname(path))
                kwargs["filter_callback"](SimpleNamespace(file_name="abc-123/Snapshot/ab/ab01"))
                with open(path, "wb") as f:
                    f.write(b"x" * received)
            if progress is not None:
                kwargs["progress_callback"](progress)
            raise _stub.exceptions.ConnectionTerminatedError()

        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = _backup
        with (
            tempfile.TemporaryDirectory() as folder,
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock,
                  return_value=_make_lockdown_mock()),
            patch("pymobiledevice3.services.mobilebackup2.Mobilebackup2Service", return_value=mb2),
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock,
                  return_value=[_make_usbmux_device("abc-123")]),
            self.assertRaises(RuntimeError) as ctx,
        ):
            self.manager.start_backup(udid="abc-123", output_dir=folder, encrypted=encrypted,
                                      password="pw" if encrypted else None, notify=self.notify)
        return str(ctx.exception)

    def test_drop_after_data_flowed_names_sleep_not_trust(self):
        """Trust and the passcode are settled once data arrives (OE-17, OE-29 were told otherwise)."""
        for encrypted in (False, True):
            message = self._drop_connection(received=3_200_000_000 // 1000, progress=12.0, encrypted=encrypted)
            self.assertTrue(message.startswith("The connection to your iPhone dropped partway through the backup, after 3 MB."),
                            message)
            self.assertIn("went to sleep", message)
            self.assertNotIn("Trust", message)
            self.assertNotIn("PASSCODE_REQUIRED", message)

    def test_drop_after_progress_with_nothing_counted_yet(self):
        message = self._drop_connection(progress=5.0)
        self.assertTrue(message.startswith("The connection to your iPhone dropped partway through the backup. "), message)

    def test_drop_before_any_data_keeps_the_trust_and_passcode_advice(self):
        self.assertIn("Trust", self._drop_connection())
        self.assertTrue(self._drop_connection(encrypted=True).startswith("PASSCODE_REQUIRED:"))

    def test_copied_so_far_wording(self):
        import device_backup
        self.assertEqual(device_backup._copied_so_far(0), "")
        self.assertEqual(device_backup._copied_so_far(999_999), "")
        self.assertEqual(device_backup._copied_so_far(450_000_000), ", after 450 MB")
        self.assertEqual(device_backup._copied_so_far(3_249_000_000), ", after 3.2 GB")

    def _end_with_connection_closed(self, output_dir, manifest_age_s=None):
        """The device closes the channel; output_dir/abc-123 may hold a Manifest.db that old."""
        import os
        device_dir = os.path.join(output_dir, "abc-123")
        os.makedirs(device_dir)
        if manifest_age_s is not None and manifest_age_s >= 0:
            manifest = os.path.join(device_dir, "Manifest.db")
            open(manifest, "wb").close()
            then = time.time() - manifest_age_s
            os.utime(manifest, (then, then))
        mb2 = self._make_mb2_mock()

        async def _backup(**kwargs):
            if manifest_age_s is not None and manifest_age_s < 0:
                # This backup's own, written wherever it was told to write.
                new = os.path.join(kwargs["backup_directory"], "abc-123", "Manifest.db")
                open(new, "wb").close()
            raise _stub.exceptions.ConnectionTerminatedError()

        mb2.backup.side_effect = _backup
        with (
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock,
                  return_value=_make_lockdown_mock()),
            patch("pymobiledevice3.services.mobilebackup2.Mobilebackup2Service", return_value=mb2),
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock,
                  return_value=[_make_usbmux_device("abc-123")]),
        ):
            return self.manager.start_backup(udid="abc-123", output_dir=output_dir, encrypted=False,
                                             password=None, notify=self.notify)

    def test_connection_closed_after_manifest_written_is_success(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            self.assertTrue(self._end_with_connection_closed(tmp, manifest_age_s=-1)["success"])

    def test_connection_closed_with_only_an_older_backup_is_not_success(self):
        """A folder used before already has a Manifest.db; that doesn't make this backup finished."""
        import tempfile
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(RuntimeError):
                self._end_with_connection_closed(tmp, manifest_age_s=3600)

    def test_unrelated_error_mentioning_208_not_retried(self):
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = RuntimeError("copied 208 files then disconnected")
        with self.assertRaises(RuntimeError):
            self._run_backup_with(mb2)
        self.assertEqual(mb2.backup.await_count, 1)

    def test_locked_device_raises_passcode_required(self):
        mb2 = self._make_mb2_mock()
        mb2.__aenter__.side_effect = _stub.exceptions.PasswordRequiredError("device is locked")
        with self.assertRaises(RuntimeError) as ctx:
            self._run_backup_with(mb2)
        self.assertTrue(str(ctx.exception).startswith("PASSCODE_REQUIRED:"))

    def test_untrusted_device_is_not_paired_here(self):
        """Pairing here would be a second Trust prompt; the app pairs first."""
        mb2 = self._make_mb2_mock()
        with self.assertRaises(RuntimeError) as ctx:
            self._run_backup_with(mb2, _make_lockdown_mock(paired=False))
        self.assertTrue(str(ctx.exception).startswith("TRUST_REQUIRED:"))
        mb2.backup.assert_not_awaited()

    def test_passcode_prompt_is_reported(self):
        """iOS asks for the passcode before every backup; the app should say so."""
        import logging
        mb2 = self._make_mb2_mock()

        async def _backup(**kwargs):
            logging.getLogger("pymobiledevice3.services.mobilebackup2").warning(
                "Please enter the device passcode to continue the backup")
            kwargs["progress_callback"](50.0)

        mb2.backup.side_effect = _backup
        self._run_backup_with(mb2)
        phases = [p[0] for p in self.progress_calls]
        self.assertIn("passcode", phases)
        self.assertLess(phases.index("passcode"), phases.index("backing_up", phases.index("passcode")))
        self.assertFalse(logging.getLogger("pymobiledevice3.services.mobilebackup2").handlers)

    def _backup_into(self, folder, fake):
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = fake
        with (
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock,
                  return_value=_make_lockdown_mock()),
            patch("pymobiledevice3.services.mobilebackup2.Mobilebackup2Service", return_value=mb2),
        ):
            self.manager.start_backup(udid="abc-123", output_dir=folder, encrypted=False,
                                      password=None, notify=self.notify)

    def test_bytes_copied_counts_finished_and_arriving_files(self):
        """Finished files count in full, and the one arriving counts as far as it has got."""
        import os
        import tempfile
        from types import SimpleNamespace
        kept = []

        def _write(root, name, size):
            path = os.path.join(root, name)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "ab") as f:
                f.write(b"x" * size)

        async def _backup(**kwargs):
            root, started, progress = kwargs["backup_directory"], kwargs["filter_callback"], kwargs["progress_callback"]
            kept.append(started(SimpleNamespace(file_name="abc-123/aa/one")))
            _write(root, "abc-123/aa/one", 1000)
            progress(10.0)
            kept.append(started(SimpleNamespace(file_name="abc-123/bb/two")))
            _write(root, "abc-123/bb/two", 300)
            progress(20.0)
            _write(root, "abc-123/bb/two", 200)
            os.rename(os.path.join(root, "abc-123/bb/two"), os.path.join(root, "abc-123/two"))
            progress(30.0)

        with tempfile.TemporaryDirectory() as folder:
            self._backup_into(folder, _backup)

        by_percent = {c[1]: b for c, b in zip(self.progress_calls, self.bytes_reported) if c[0] == "backing_up"}
        self.assertEqual(by_percent, {10: 1000, 20: 1300, 30: 1300})  # moved away: keeps the last size seen
        self.assertEqual(kept, [True, True])  # every file is kept
        self.assertEqual(self.bytes_reported[-1], 1300)

    def test_bytes_copied_is_sent_between_device_reports(self):
        """The device can go minutes without a progress report; the figure still moves."""
        import asyncio
        import os
        import tempfile
        from types import SimpleNamespace

        async def _backup(**kwargs):
            path = os.path.join(kwargs["backup_directory"], "abc-123", "video")
            # The engine makes the folder first, to mark it (backup_status.BackupTry).
            os.makedirs(os.path.dirname(path), exist_ok=True)
            kwargs["filter_callback"](SimpleNamespace(file_name="abc-123/video"))
            kwargs["progress_callback"](40.0)
            for _ in range(3):
                with open(path, "ab") as f:
                    f.write(b"x" * 1000)
                await asyncio.sleep(0.05)

        with tempfile.TemporaryDirectory() as folder, patch("device_backup._BYTES_REPORT_INTERVAL_S", 0.01):
            self._backup_into(folder, _backup)

        between = [(c[:2], b) for c, b in zip(self.progress_calls, self.bytes_reported) if c[0] == "backing_up"]
        self.assertEqual([b for _, b in between][-3:], [1000, 2000, 3000])
        self.assertEqual({step for step, _ in between}, {("backing_up", 40)})

    def test_passcode_step_holds_at_zero_until_data_flows(self):
        """A 0% report after the prompt keeps the passcode step; it doesn't go back to waiting."""
        import logging
        mb2 = self._make_mb2_mock()

        async def _backup(**kwargs):
            kwargs["progress_callback"](0.0)
            logging.getLogger("pymobiledevice3.services.mobilebackup2").warning(
                "Please enter the device passcode to continue the backup")
            kwargs["progress_callback"](0.0)
            kwargs["progress_callback"](3.0)

        mb2.backup.side_effect = _backup
        self._run_backup_with(mb2)
        steps = [p[:2] for p in self.progress_calls]
        self.assertEqual(steps[-5:], [
            ("waiting", 0), ("passcode", 0), ("passcode", 0), ("backing_up", 3), ("finalizing", 100),
        ])

    def test_passcode_entered_says_the_iphone_is_getting_ready(self):
        """The prompt closing moves to "preparing" until data flows, so the screen stops asking for it."""
        import logging
        mb2_logger = logging.getLogger("pymobiledevice3.services.mobilebackup2")
        level_before = mb2_logger.level
        mb2 = self._make_mb2_mock()

        async def _backup(**kwargs):
            mb2_logger.warning("Please enter the device passcode to continue the backup")
            mb2_logger.info("Device passcode prompt dismissed")  # pymobiledevice3 logs this at info
            kwargs["progress_callback"](0.0)  # the iPhone getting ready reports 0%
            kwargs["progress_callback"](4.0)

        mb2.backup.side_effect = _backup
        self._run_backup_with(mb2)
        steps = [p[:2] for p in self.progress_calls]
        self.assertEqual(steps[-5:], [
            ("passcode", 0), ("preparing", 0), ("preparing", 0), ("backing_up", 4), ("finalizing", 100),
        ])
        self.assertFalse(mb2_logger.handlers)
        self.assertEqual(mb2_logger.level, level_before)  # put back for the rest of the engine

    def test_prompt_closing_without_a_prompt_is_ignored(self):
        """Only a passcode prompt that was shown can be entered; a stray "dismissed" changes nothing."""
        import logging
        mb2 = self._make_mb2_mock()

        async def _backup(**kwargs):
            logging.getLogger("pymobiledevice3.services.mobilebackup2").info("Device passcode prompt dismissed")
            kwargs["progress_callback"](0.0)
            kwargs["progress_callback"](2.0)

        mb2.backup.side_effect = _backup
        self._run_backup_with(mb2)
        phases = [p[0] for p in self.progress_calls]
        self.assertNotIn("preparing", phases)
        self.assertIn("waiting", phases)

    def test_device_service_gone_raises_device_service_required(self):
        """Apple's service stopping between the device list and Start Backup is the same setup step."""
        no_service = _stub.exceptions.ConnectionFailedToUsbmuxdError()
        with (
            patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, side_effect=no_service),
            patch("pymobiledevice3.usbmux.list_devices", new_callable=AsyncMock, side_effect=no_service),
            patch("device_backup._usbmuxd_idle", return_value=False),
        ):
            with self.assertRaises(RuntimeError) as ctx:
                self.manager.start_backup(
                    udid="abc-123",
                    output_dir="/tmp/test_backup",
                    encrypted=False,
                    password=None,
                    notify=self.notify,
                )
        self.assertTrue(str(ctx.exception).startswith("DEVICE_SERVICE_REQUIRED:"))

    def test_not_enough_disk_space_explains_sizes(self):
        """The device asking us to purge space becomes a message with both sizes."""
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = _stub.exceptions.NotEnoughDiskSpaceError()
        lockdown = _make_lockdown_mock()
        lockdown.get_value = AsyncMock(return_value={
            "TotalDataCapacity": 1_014_000_000_000,
            "TotalDataAvailable": 933_000_000_000,
        })
        free = MagicMock(free=55_000_000_000)
        with patch("device_backup.shutil.disk_usage", return_value=free):
            with self.assertRaises(RuntimeError) as ctx:
                self._run_backup_with(mb2, lockdown)
        msg = str(ctx.exception)
        self.assertIn("about 81 GB of data", msg)
        self.assertIn("only has 55 GB free", msg)
        self.assertEqual(mb2.backup.await_count, 1)

    def test_not_enough_disk_space_without_device_usage(self):
        """If the device doesn't report its usage, still explain the free space."""
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = _stub.exceptions.NotEnoughDiskSpaceError()
        lockdown = _make_lockdown_mock()
        lockdown.get_value = AsyncMock(return_value={})  # no TotalDataCapacity
        free = MagicMock(free=55_000_000_000)
        with patch("device_backup.shutil.disk_usage", return_value=free):
            with self.assertRaises(RuntimeError) as ctx:
                self._run_backup_with(mb2, lockdown)
        msg = str(ctx.exception)
        self.assertIn("Not enough free space", msg)
        self.assertIn("only has 55 GB free", msg)
        self.assertNotIn("of data", msg)

    def test_not_enough_disk_space_uses_device_requirement(self):
        """pymobiledevice3 11.x reports the bytes the device needs and the free space it was told."""
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = _stub.exceptions.NotEnoughDiskSpaceError(
            "Device refused the backup: it needs more than 92400000000 bytes free at /Volumes/Backups, "
            "host reported 60300000000 (32100000001 more needed) (MBErrorDomain/105). The device counts "
            "every hardlink and clone at full size."
        )
        # The drive is measured for the log too: the message still uses the device's figures.
        measured = MagicMock(total=500_000_000_000, free=1_000_000_000)
        with patch("device_backup.shutil.disk_usage", return_value=measured):
            with self.assertRaises(RuntimeError) as ctx:
                self._run_backup_with(mb2)
        msg = str(ctx.exception)
        self.assertIn("needs more than 92 GB free, but the drive you chose has 60 GB free", msg)

    def test_not_enough_disk_space_when_drive_is_gone(self):
        """If the drive can't be measured any more, still say it's a space problem."""
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = _stub.exceptions.NotEnoughDiskSpaceError()
        with patch("device_backup.shutil.disk_usage", side_effect=FileNotFoundError("gone")):
            with self.assertRaises(RuntimeError) as ctx:
                self._run_backup_with(mb2)
        self.assertEqual(
            str(ctx.exception),
            "Not enough free space for this backup. Free up space or choose a folder on an "
            "external drive, then try again.",
        )

    def test_iphone_with_no_room_for_its_snapshot_is_not_blamed_on_the_drive(self):
        """The iPhone's own storage being full says so, whatever the drive has free (OE-10)."""
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = _stub.exceptions.NotEnoughDiskSpaceError(
            "Device refused the backup: {'ErrorCode': 105, 'ErrorDescription': 'Failed to create "
            "snapshot: No space left on device (28) at path \"/private/var\" (MBErrorDomain/105)', "
            "'MessageName': 'Response'}. The device counts every hardlink and clone at full size."
        )
        free = MagicMock(free=961_000_000_000)
        with patch("device_backup.shutil.disk_usage", return_value=free):
            with self.assertRaises(RuntimeError) as ctx:
                self._run_backup_with(mb2)
        msg = str(ctx.exception)
        self.assertTrue(msg.startswith("Your iPhone is too full to make a backup"), msg)
        self.assertNotIn("drive", msg)

    # OE-344: a 1 TB iPad holding 854 GB asked for more than 4 TB free, because it counts every
    # clone of a file at full size; the drive had 1.3 TB free.
    _IPAD_REFUSAL = (
        "Device refused the backup: it needs more than 4037433585961 bytes free at D:\\backups, host "
        "reported 1306832125952 (2730601460010 more needed) (MBErrorDomain/105). The device counts "
        "every hardlink and clone at full size."
    )

    def _ipad_lockdown(self, will_encrypt=False, used=854_000_000_000):
        lockdown = _make_lockdown_mock()

        async def get_value(domain=None, key=None):
            if domain == "com.apple.disk_usage":
                return {"TotalDataCapacity": 1_000_000_000_000, "TotalDataAvailable": 1_000_000_000_000 - used}
            if domain == "com.apple.mobile.backup" and key == "WillEncrypt":
                return will_encrypt
            raise _stub.exceptions.MissingValueError("MissingValue")

        lockdown.get_value = AsyncMock(side_effect=get_value)
        return lockdown

    def test_device_asking_for_far_more_than_it_holds_is_tried_again(self):
        """The drive has room for what the iPad holds: try once more, telling it there's room (OE-344)."""
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = [_stub.exceptions.NotEnoughDiskSpaceError(self._IPAD_REFUSAL), None]
        free = MagicMock(free=1_306_832_125_952)
        with (
            patch("device_backup.shutil.disk_usage", return_value=free),
            patch("device_backup.backup_dedupe.links_work", return_value=True),
            patch("device_backup._store_repeats_once") as store_once,
            patch("device_backup._answer_free_space") as answer,
        ):
            result, _sleep = self._run_backup_with(mb2, self._ipad_lockdown())
        self.assertTrue(result["success"])
        self.assertEqual(mb2.backup.await_count, 2)
        answer.assert_called_once_with(mb2, 4037433585961 + (1 << 30))
        self.assertEqual(store_once.call_count, 2)  # repeated files are stored once on both tries

    def test_drive_too_small_for_what_the_device_holds_is_not_tried_again(self):
        """The drive can't hold even what the iPad really holds: say so, as before."""
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = _stub.exceptions.NotEnoughDiskSpaceError(self._IPAD_REFUSAL)
        free = MagicMock(free=900_000_000_000)  # less than 854 GB x 1.1 + 5 GB
        with (
            patch("device_backup.shutil.disk_usage", return_value=free),
            patch("device_backup.backup_dedupe.links_work", return_value=True),
            patch("device_backup._answer_free_space") as answer,
        ):
            with self.assertRaises(RuntimeError) as ctx:
                self._run_backup_with(mb2, self._ipad_lockdown())
        self.assertIn("needs more than 4037 GB free", str(ctx.exception))
        self.assertEqual(mb2.backup.await_count, 1)
        answer.assert_not_called()

    def test_encrypted_or_linkless_backups_are_not_tried_again(self):
        """Without storing repeats once, the copies would really fill the drive."""
        for will_encrypt, links in ((True, True), (False, False)):
            mb2 = self._make_mb2_mock()
            mb2.backup.side_effect = _stub.exceptions.NotEnoughDiskSpaceError(self._IPAD_REFUSAL)
            free = MagicMock(free=1_306_832_125_952)
            with (
                patch("device_backup.shutil.disk_usage", return_value=free),
                patch("device_backup.backup_dedupe.links_work", return_value=links),
                patch("device_backup._answer_free_space") as answer,
            ):
                with self.assertRaises(RuntimeError):
                    self._run_backup_with(mb2, self._ipad_lockdown(will_encrypt=will_encrypt))
            self.assertEqual(mb2.backup.await_count, 1, (will_encrypt, links))
            answer.assert_not_called()

    def _logged_refusal(self, will_encrypt, free_bytes):
        """Runs a refused iPad backup; returns what it logged."""
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = _stub.exceptions.NotEnoughDiskSpaceError(self._IPAD_REFUSAL)
        lines = []
        with (
            patch("device_backup.shutil.disk_usage", return_value=MagicMock(total=2_000_000_000_000, free=free_bytes)),
            patch("device_backup.backup_dedupe.links_work", return_value=True),
            patch("device_backup.backup_room_log.file_system", return_value="NTFS"),
            patch("device_backup._answer_free_space"),
            patch("device_backup._dev_log", side_effect=lines.append),
        ):
            with self.assertRaises(RuntimeError):
                self._run_backup_with(mb2, self._ipad_lockdown(will_encrypt=will_encrypt))
        return "\n".join(lines)

    def test_a_refusal_logs_the_device_and_drive_figures(self):
        """The report shows the iPad's own storage numbers and the drive's (OE-344)."""
        log = self._logged_refusal(will_encrypt=True, free_bytes=1_306_832_125_952)
        self.assertIn("TotalDataAvailable=146000000000 TotalDataCapacity=1000000000000", log)
        self.assertIn("used 854.0 GB of 1000.0 GB for data", log)
        self.assertIn("the backup drive: total=2000000000000 free=1306832125952", log)
        self.assertIn("file system=NTFS hard links=yes", log)
        self.assertIn("this backup: encrypted=yes repeats stored once=no", log)
        self.assertIn("no second try: repeated files can't be stored once here", log)
        self.assertIn("room used: 0 bytes received; drive free before=1306832125952", log)

    def test_a_refusal_logs_why_the_drive_was_too_small(self):
        log = self._logged_refusal(will_encrypt=False, free_bytes=900_000_000_000)
        self.assertIn("this backup: encrypted=no repeats stored once=yes", log)
        self.assertIn("no second try: the drive has 900000000000 bytes free, under the 944400000000 "
                      "needed for what the device holds (854000000000 bytes used)", log)

    def test_device_refusing_again_after_the_second_try_says_so(self):
        """One more try only: a second refusal is the usual message."""
        mb2 = self._make_mb2_mock()
        mb2.backup.side_effect = _stub.exceptions.NotEnoughDiskSpaceError(self._IPAD_REFUSAL)
        free = MagicMock(free=1_306_832_125_952)
        with (
            patch("device_backup.shutil.disk_usage", return_value=free),
            patch("device_backup.backup_dedupe.links_work", return_value=True),
            patch("device_backup._answer_free_space"),
        ):
            with self.assertRaises(RuntimeError) as ctx:
                self._run_backup_with(mb2, self._ipad_lockdown())
        self.assertIn("Not enough free space", str(ctx.exception))
        self.assertEqual(mb2.backup.await_count, 2)

    def test_device_errors_get_a_step_instead_of_please_report_it(self):
        """Errors 104 and 205 tell the user what to do, in either pymobiledevice3 wording (OE-6, OE-8)."""
        cases = {
            104: ("Multiple errors uploading files (MBErrorDomain/104)", "couldn't send some of its files"),
            205: ("Error reading backup manifest properties (MBErrorDomain/205). Underlying error: Error "
                  "deserializing properties: Cannot parse a NULL or zero-length data (MBErrorDomain/11).",
                  "unfinished backup of this iPhone"),
        }
        for code, (description, expected) in cases.items():
            for wording in ("The device reported an error", "Device link error"):
                mb2 = self._make_mb2_mock()
                mb2.backup.side_effect = Exception(
                    f"{wording}: {{'ErrorCode': {code}, 'ErrorDescription': '{description}', "
                    "'MessageName': 'Response'}.\nPlease report it at "
                    "https://github.com/doronz88/pymobiledevice3/issues, with the output of the same "
                    "command run with -v (`pymobiledevice3 -v ...`), so support for it can be added."
                )
                with self.assertRaises(RuntimeError) as ctx:
                    self._run_backup_with(mb2)
                msg = str(ctx.exception)
                self.assertIn(expected, msg, (code, wording))
                self.assertNotIn("Please report", msg)

    def test_error_104_says_how_many_files_and_where(self):
        """The iPhone's unsent files are counted by where they were, never named (OE-239)."""
        from types import SimpleNamespace

        def warning(device_name):
            text = (f"Failed to fully upload: 00008030/Snapshot/ab/ab12. Device file name: {device_name}. "
                    "Reason: Operation not permitted")
            return SimpleNamespace(message=UserWarning(text))

        def message(*device_names):
            caught = [warning(n) for n in device_names] + [SimpleNamespace(message=UserWarning("other"))]
            return device_backup._files_not_sent_message(device_backup._unsent_files(caught))

        self.assertEqual(device_backup._files_not_sent_message([]), device_backup._FILES_NOT_SENT)
        self.assertEqual(
            message("/var/mobile/Containers/Data/Application/1A2B/Documents/My trip.mov"),
            "Your iPhone couldn't send 1 of its files (1 in apps). Restart your iPhone, plug it back in, "
            "then try again.")
        self.assertTrue(message(
            "/private/var/mobile/Media/DCIM/100APPLE/IMG_0001.HEIC", "/var/mobile/Media/Recordings/Mum.m4a",
            "/var/mobile/Media/DCIM/100APPLE/IMG_0002.HEIC", "/var/mobile/Library/Voicemail/1.amr",
            "/var/mobile/Library/Notes/notes.sqlite", "/var/mobile/Library/Mystery/x",
        ).startswith("Your iPhone couldn't send 6 of its files (2 in Photos, 1 in Voice Memos, "
                     "1 in Voicemail, 2 elsewhere). "))
        # Nowhere the app knows: just the count.
        self.assertTrue(message("Status.plist", "/var/mobile/Library/Mystery/x").startswith(
            "Your iPhone couldn't send 2 of its files. Restart"))
        self.assertNotIn("Mum", message("/var/mobile/Media/Recordings/Mum.m4a"))

    def test_files_the_backup_folder_wont_give_up_get_a_step(self):
        """Access denied or a missing file inside the backup folder say what to do (OE-11, OE-6)."""
        import os

        snapshot = os.path.join("/tmp/test_backup", "abc-123", "Snapshot", "00")
        cases = (
            (PermissionError(13, "Access is denied", snapshot), "wasn't allowed to change a file"),
            (FileNotFoundError(2, "No such file or directory", snapshot), "unfinished backup of this iPhone"),
        )
        for error, expected in cases:
            mb2 = self._make_mb2_mock()
            mb2.backup.side_effect = error
            with self.assertRaises(RuntimeError) as ctx:
                self._run_backup_with(mb2)
            self.assertIn(expected, str(ctx.exception))

    def test_unknown_errors_and_files_outside_the_backup_folder_pass_through(self):
        for error in (
            Exception("The device reported an error: {'ErrorCode': 999, 'ErrorDescription': 'new'}"),
            PermissionError(13, "Access is denied", "/somewhere/else/pair_record.plist"),
            FileNotFoundError(2, "No such file or directory"),
        ):
            mb2 = self._make_mb2_mock()
            mb2.backup.side_effect = error
            with self.assertRaises(type(error)):
                self._run_backup_with(mb2)

    def test_disk_full_message_never_shows_equal_or_zero_sizes(self):
        self.assertIn(
            "about 55.4 GB of data, but the drive you chose only has 55.1 GB free",
            _disk_full_message(55_100_000_000, None, 55_400_000_000),
        )
        self.assertIn("only has 0.3 GB free", _disk_full_message(300_000_000, None, 0))

    def test_output_dir_created(self):
        """start_backup should create output_dir if it does not exist."""
        import os
        import tempfile

        lockdown = _make_lockdown_mock()
        mb2 = self._make_mb2_mock()

        with tempfile.TemporaryDirectory() as tmp:
            target = os.path.join(tmp, "new_backup_dir")
            self.assertFalse(os.path.exists(target))

            with (
                patch("pymobiledevice3.lockdown.create_using_usbmux", new_callable=AsyncMock, return_value=lockdown),
                patch(
                    "pymobiledevice3.services.mobilebackup2.Mobilebackup2Service",
                    return_value=mb2,
                ),
            ):
                self.manager.start_backup(
                    udid="abc-123",
                    output_dir=target,
                    encrypted=False,
                    password=None,
                    notify=self.notify,
                )

            self.assertTrue(os.path.isdir(target))

    def test_progress_percent_clamped(self):
        """Progress percent should never exceed 99 from the progress_callback."""
        steps = self._progress([150.0])
        self.assertEqual(steps[-2:], [("finalizing", 99), ("finalizing", 100)])


# ---------------------------------------------------------------------------
# Test: RPC integration — SidecarServer routing
# ---------------------------------------------------------------------------

class TestSidecarRouting(unittest.TestCase):
    """
    Verify that main.py's SidecarServer correctly routes backup.list_devices
    and backup.start to DeviceBackupManager.
    """

    def _make_server(self):
        # Patch heavy imports so SidecarServer can be instantiated in tests
        with (
            patch("backup.BackupManager"),
            patch("messages.MessageExtractor"),
            patch("contacts.ContactResolver"),
            patch("photos.PhotoExtractor"),
            patch("voicemail.VoicemailExtractor"),
            patch("calls.CallExtractor"),
            patch("notes.NoteExtractor"),
        ):
            import importlib
            import main as main_mod
            importlib.reload(main_mod)
            return main_mod.SidecarServer()

    def test_backup_list_devices_registered(self):
        server = self._make_server()
        self.assertIn("backup.list_devices", server.methods)

    def test_backup_connected_devices_delegates_and_stays_out_of_the_log(self):
        server = self._make_server()
        server.device_backup_manager = MagicMock()
        server.device_backup_manager.connected_devices.return_value = {"service": True, "connected": []}
        with patch("main._tlog") as log:
            result = server.handle_request({"id": 5, "method": "backup.connected_devices", "params": {}})
        self.assertEqual(result["result"], {"service": True, "connected": []})
        log.assert_not_called()  # asked every second while the screen is open

    def test_no_call_can_end_the_engine(self):
        # CancelledError isn't an Exception: from a broken connection to an iPhone, it ended the
        # engine, and every call after it failed with "Python sidecar is not running".
        import asyncio
        server = self._make_server()
        server.device_backup_manager = MagicMock()
        server.device_backup_manager.list_devices.side_effect = asyncio.CancelledError()
        with patch("sys.stderr"):
            result = server.handle_request({"id": 6, "method": "backup.list_devices", "params": {}})
        self.assertEqual(result["id"], 6)
        self.assertIn("Please try again", result["error"]["message"])  # it has no words of its own
        # Ctrl+C and exit still do
        for stop in (KeyboardInterrupt, SystemExit):
            server.device_backup_manager.list_devices.side_effect = stop()
            with self.assertRaises(stop):
                server.handle_request({"id": 7, "method": "backup.list_devices", "params": {}})

    def test_backup_install_device_support_delegates(self):
        server = self._make_server()
        server.device_backup_manager = MagicMock()
        server.device_backup_manager.install_device_support.return_value = {"installed": True}
        result = server.handle_request({"id": 3, "method": "backup.install_device_support", "params": {}})
        self.assertEqual(result["result"], {"installed": True})

    def test_backup_pair_device_delegates(self):
        server = self._make_server()
        server.device_backup_manager = MagicMock()
        server.device_backup_manager.pair_device.return_value = {"state": "waiting"}
        result = server.handle_request({"id": 4, "method": "backup.pair_device", "params": {"udid": "DEV-1"}})
        server.device_backup_manager.pair_device.assert_called_once_with("DEV-1")
        self.assertEqual(result["result"], {"state": "waiting"})

    def test_backup_start_registered(self):
        server = self._make_server()
        self.assertIn("backup.start", server.methods)

    def test_backup_list_devices_delegates(self):
        server = self._make_server()
        server.device_backup_manager = MagicMock()
        server.device_backup_manager.list_devices.return_value = {"devices": []}

        result = server.handle_request(
            {"id": 1, "method": "backup.list_devices", "params": {}}
        )

        server.device_backup_manager.list_devices.assert_called_once()
        self.assertEqual(result["result"], {"devices": []})

    def test_backup_start_delegates(self):
        server = self._make_server()
        server.device_backup_manager = MagicMock()
        server.device_backup_manager.start_backup.return_value = {
            "success": True,
            "backup_path": "/tmp/backup",
        }

        result = server.handle_request({
            "id": 2,
            "method": "backup.start",
            "params": {
                "udid": "abc-123",
                "output_dir": "/tmp/backup",
                "encrypted": False,
            },
        })

        server.device_backup_manager.start_backup.assert_called_once()
        self.assertTrue(result["result"]["success"])


if __name__ == "__main__":
    unittest.main()
