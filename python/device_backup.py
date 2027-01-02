"""
Device backup module — create iPhone backups from live connected devices.

Uses pymobiledevice3 for device communication and MobileBackup2 protocol.
"""

import asyncio
import errno
import logging
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import warnings
from typing import Any, Callable, Optional

import backup_beside
import backup_dedupe
import backup_room_log
import backup_incremental
import backup_status

_LOG_PATH = os.environ.get('OPENEXTRACT_LOG_PATH') or os.path.join(tempfile.gettempdir(), 'python_log.txt')


def _dev_log(msg: str) -> None:
    """Append a timestamped line to the log file (survives sidecar restarts)."""
    try:
        with open(_LOG_PATH, "a", encoding="utf-8") as f:
            f.write(f"[{time.strftime('%H:%M:%S')}] {msg}\n")
    except Exception:
        pass


# macOS daemons (AMPDevicesAgent, SecureBackupDaemon) can briefly hold the
# device's backup lock right after the user enters their passcode, which
# surfaces from pymobiledevice3's device-link loop as ErrorCode 208 ("Device
# locked"). Windows sees it too, right after the passcode prompt.
# pymobiledevice3 11.26 words it "Device link error: …", later 11.x releases
# "The device reported an error: …".
_BACKUP_LOCK_ERROR_RE = re.compile(r"(?:Device link error|The device reported an error):.*'ErrorCode': 208\b")
_BACKUP_LOCK_RETRY_DELAY_S = 3


def _is_backup_lock_error(exc: Exception) -> bool:
    return bool(_BACKUP_LOCK_ERROR_RE.search(str(exc)))


# Other errors the iPhone reports during a backup reach the user as pymobiledevice3 words
# them, ending "Please report it at https://github.com/doronz88/pymobiledevice3/issues".
_DEVICE_ERROR_CODE_RE = re.compile(r"(?:Device link error|The device reported an error):.*'ErrorCode': (\d+)\b")

# MBErrorDomain/104, "Multiple errors uploading files": the iPhone couldn't read or send
# several of its own files (OE-6, OE-8).
_FILES_NOT_SENT = (
    "Your iPhone couldn't send some of its files. Restart your iPhone, plug it back in, "
    "then try again."
)

# pymobiledevice3 warns once for each file the iPhone couldn't send (DeviceLink.upload_files).
_UNSENT_FILE_RE = re.compile(
    r"^Failed to fully upload: .*\. Device file name: (?P<device_name>.*)\. Reason: (?P<reason>.*)$", re.DOTALL)

# Where a file the iPhone couldn't send was, by its path on the iPhone, in words the app uses.
# Only these words reach the error (and so a problem report), never the path: it can hold the
# user's own names.
_UNSENT_AREAS = (
    ("Media/DCIM/", "Photos"),
    ("Media/PhotoData/", "Photos"),
    ("Library/SMS/", "Messages"),
    ("Library/AddressBook/", "Contacts"),
    ("Library/CallHistoryDB/", "Calls"),
    ("Library/Voicemail/", "Voicemail"),
    ("Media/Recordings/", "Voice Memos"),
    ("Library/Calendar/", "Calendar"),
    ("Library/Notes/", "Notes"),
    ("Containers/Data/Application/", "apps"),
    ("Containers/Shared/AppGroup/", "apps"),
)
_MAX_UNSENT_AREAS = 3


def _unsent_files(caught) -> list:
    """The iPhone's names for the files it couldn't send, from the warnings caught during a backup."""
    names = []
    for w in caught:
        match = _UNSENT_FILE_RE.match(str(w.message))
        if match:
            names.append(match["device_name"])
    return names


def _unsent_area(device_name: str) -> Optional[str]:
    path = device_name.replace("\\", "/")
    for prefix in ("/private/var/mobile/", "/var/mobile/"):
        if path.startswith(prefix):
            path = path[len(prefix):]
            break
    else:
        return None
    return next((area for start, area in _UNSENT_AREAS if path.startswith(start)), None)


def _files_not_sent_message(unsent: list) -> str:
    """_FILES_NOT_SENT, saying how many files and where on the iPhone they were (OE-239)."""
    if not unsent:
        return _FILES_NOT_SENT
    counts: dict = {}
    for name in unsent:
        area = _unsent_area(name)
        counts[area] = counts.get(area, 0) + 1
    known = sorted((a for a in counts if a is not None), key=lambda a: -counts[a])  # stable: first seen first
    named = known[:_MAX_UNSENT_AREAS]
    places = [f"{counts[a]} in {a}" for a in named]
    rest = len(unsent) - sum(counts[a] for a in named)
    if rest and places:
        places.append(f"{rest} elsewhere")
    files = "1 of its files" if len(unsent) == 1 else f"{len(unsent)} of its files"
    where = f" ({', '.join(places)})" if places else ""
    return (f"Your iPhone couldn't send {files}{where}. Restart your iPhone, plug it back in, "
            "then try again.")

# MBErrorDomain/205, "Error reading backup manifest properties", after an earlier try left
# an empty Manifest.plist in the folder; a file the iPhone expects there from that try can
# be missing too ("[Errno 2] No such file or directory: '…\\Snapshot\\51\\…'"), both in OE-6.
_UNFINISHED_BACKUP = (
    "The folder you chose has an unfinished backup of this iPhone from an earlier try, and "
    "the iPhone can't continue it. Choose a new, empty folder, then try again."
)

# MBErrorDomain/207 "No backup password set when required by device management": a work or
# school profile (MDM) on the iPhone allows only encrypted backups, so it refuses any other
# until a backup password is set (OE-242). 207 is also "User canceled authentication" (the
# passcode prompt), so this matches the description, not the code alone.
_MANAGED_NEEDS_PASSWORD_RE = re.compile(r"'ErrorCode': 207\b.*required by device management", re.DOTALL)
_MANAGED_NEEDS_PASSWORD = (
    "Your iPhone is managed by a work or school, and its rules allow only backups with a password. "
    "Choose Encrypt backup, set a password you'll remember (you'll need it to open the backup), "
    "then try again."
)

# "[Errno 13] Permission denied", "[WinError 5] Access is denied" or "[WinError 32] The process
# cannot access the file…" on a file in the backup folder, as when another program has it open.
# OE-11 got it removing Snapshot at the very end; a Snapshot left with only empty folders no
# longer fails the backup (_tolerate_snapshot_in_use), one that still holds files does.
_FOLDER_IN_USE = (
    "OpenExtract wasn't allowed to change a file in the backup folder. This can happen when "
    "another program, such as OneDrive or antivirus software, is using it. Choose a new, empty "
    "folder outside OneDrive or other synced folders, then try again."
)


# pymobiledevice3 takes the iPhone's sync lock before a backup and gives up after 10 seconds
# while another app holds it: Apple Devices, iTunes or Finder syncing or backing up the iPhone.
# 11.26 words it "Failed to lock itunes sync file", later 11.x "Could not lock the device's
# sync lock file; another sync or backup may be running."
# "[Errno 5] Input/output error" writing a file into the backup folder (OE-247, after three
# hours on a Mac): the computer's drive failed a read or write. Often an external drive on a hub
# or going to sleep, sometimes a failing drive. write() names no file, open() names the file.
_DRIVE_IO_ERROR = (
    "Your computer had trouble writing the backup to its drive (an input/output error). If the "
    "backup goes to an external drive, plug it straight into the computer (not a hub) and keep "
    "the computer awake. Then try again with a new, empty folder. If it happened on the "
    "computer's own drive, restart the computer first."
)
# "[Errno 6] Device not configured" (ENXIO) writing a file into the backup folder (OE-275, after 38
# minutes on a Mac): macOS says it when the drive a file is on has gone, as when an external
# drive is unplugged, loses power or sleeps. Linux words ENXIO "No such device or address".
_DRIVE_GONE = (
    "The drive the backup was being written to stopped answering, as happens when an external "
    "drive is unplugged, loses power or goes to sleep. Plug it straight into the computer (not a "
    "hub), keep the computer awake, then try again with a new, empty folder. If the backup was "
    "going to the computer's own drive, restart the computer first."
)
# Windows' words for a drive that isn't there: "[WinError 433] A device which does not exist was
# specified" (ERROR_NO_SUCH_DEVICE; OE-336, the backup folder's drive was missing when the backup
# started), "The device is not ready" (ERROR_NOT_READY, 21) and "The device is not connected"
# (ERROR_DEVICE_NOT_CONNECTED, 1167). Python maps them to no errno of their own (EINVAL).
_WINDOWS_DRIVE_NOT_FOUND = (21, 433, 1167)
_DRIVE_NOT_FOUND = (
    "Windows couldn't find the drive the backup folder is on. This happens when an external "
    "drive is unplugged or asleep, or has a different drive letter than last time. Connect the "
    "drive and open it in File Explorer to wake it, then try again. Or choose a folder on a "
    "drive you can see in File Explorer."
)

# ErrorCode 1 with "SqliteErrorDomain error 13 - database or disk is full" and "No space left on
# device (NSPOSIXErrorDomain/28)" (OE-377, 99% of the way through, with 3 TB free on the drive).
# These are the iPhone's own errors, about its own storage: it keeps the list of the backup's files
# in a database while it makes one. The computer's drive filling up is an OSError here (_is_disk_full).
_IPHONE_FILLED_UP_RE = re.compile(r"SqliteErrorDomain(?:/| error )13\b|NSPOSIXErrorDomain(?:/| error )28\b")
_IPHONE_FILLED_UP = (
    "Your iPhone ran out of free space while it was making the backup. The drive the backup goes "
    "to isn't the problem. Free up a few GB on the iPhone (Settings > General > iPhone Storage "
    "shows what takes the most), then try again."
)

_SYNC_LOCK_RE = re.compile(r"Failed to lock itunes sync file|Could not lock the device's sync lock file")
_SYNC_IN_PROGRESS = (
    "Another app is syncing or backing up your iPhone, such as Apple Devices, iTunes or Finder. "
    "Wait for it to finish or close it, then try again."
)


# Added to the error when a try beside a backup that was already there fails (backup_beside.py).
# That one may itself be unfinished, so it isn't called finished or good, only unchanged.
# electron/main.ts keeps EARLIER_UNCHANGED when it swaps the message for "your computer went to sleep".
EARLIER_UNCHANGED = "The backup that was already in that folder hasn't been changed."
_ROOM_FOR_BOTH = (
    "It's kept, so the drive needs room for both. Don't delete it to make room unless you have "
    "another copy."
)
# In place of _UNFINISHED_BACKUP then, which would point at the backup that's fine.
_NEW_CANT_CONTINUE = (
    "The iPhone couldn't continue the new backup. Choose a new, empty folder, then try again."
)
_NO_SPACE = "Not enough free space for this backup."


def _saying_earlier_is_unchanged(message: str) -> str:
    message = message.rstrip() or "The backup didn't finish."
    if message == _UNFINISHED_BACKUP:
        message = _NEW_CANT_CONTINUE
    if message[-1] not in ".!?":
        message += "."
    room = f" {_ROOM_FOR_BOTH}" if message.startswith(_NO_SPACE) else ""
    return f"{message} {EARLIER_UNCHANGED}{room}"


def _is_disk_full(exc: Exception) -> bool:
    """The computer's drive filled up while the backup was writing to it."""
    # ERROR_HANDLE_DISK_FULL (39) and ERROR_DISK_FULL (112) on Windows; Python maps 112 to ENOSPC.
    return isinstance(exc, OSError) and (exc.errno == errno.ENOSPC or getattr(exc, "winerror", None) in (39, 112))


def _resolved(path) -> str:
    try:
        return os.path.normcase(os.path.realpath(path))
    except OSError:
        # On Windows, realpath raises for a path on a drive that isn't there (WinError 21, 433
        # or 1167), the very error being explained here. The path as given is the best we have.
        return os.path.normcase(os.path.abspath(path))


def _is_inside(path, folder: str) -> bool:
    if not isinstance(path, (str, os.PathLike)):
        return False
    # pymobiledevice3 names files from the folder's resolved path (DeviceLink resolves its root),
    # so resolve both: a folder reached through a link, a mapped drive or a short (8.3) name
    # wouldn't match otherwise.
    folder = _resolved(folder)
    try:
        return os.path.commonpath([_resolved(path), folder]) == folder
    except ValueError:  # on another drive
        return False


def _is_relative(path) -> bool:
    # pymobiledevice3 names files from the backup folder's absolute path. On macOS and Linux,
    # shutil.rmtree (which removes Snapshot at the end of a backup) reports an item it couldn't
    # delete by its own name only ("[Errno 13] Permission denied: '61'"), so a relative name
    # is an item inside the backup folder.
    return isinstance(path, (str, os.PathLike)) and not os.path.isabs(path)


def _backup_error_message(exc: Exception, output_dir: str) -> Optional[str]:
    """What to tell the user about an error from the backup, or None to pass it on as it is."""
    match = _DEVICE_ERROR_CODE_RE.search(str(exc))
    code = int(match[1]) if match else None
    if code == 104:
        return _FILES_NOT_SENT
    if code == 205:
        return _UNFINISHED_BACKUP
    if code == 207 and _MANAGED_NEEDS_PASSWORD_RE.search(str(exc)):
        return _MANAGED_NEEDS_PASSWORD
    if code is not None and _IPHONE_FILLED_UP_RE.search(str(exc)):
        return _IPHONE_FILLED_UP
    if _SYNC_LOCK_RE.search(str(exc)):
        return _SYNC_IN_PROGRESS
    if isinstance(exc, OSError) and (_is_inside(exc.filename, output_dir) or _is_relative(exc.filename)):
        if isinstance(exc, PermissionError):
            return _FOLDER_IN_USE
        if isinstance(exc, FileNotFoundError):
            return _UNFINISHED_BACKUP
    if isinstance(exc, OSError) and exc.errno in (errno.EIO, errno.ENXIO) and (
            exc.filename is None or _is_inside(exc.filename, output_dir) or _is_relative(exc.filename)):
        return _DRIVE_IO_ERROR if exc.errno == errno.EIO else _DRIVE_GONE
    if isinstance(exc, OSError) and getattr(exc, "winerror", None) in _WINDOWS_DRIVE_NOT_FOUND and (
            exc.filename is None or _is_inside(exc.filename, output_dir) or _is_relative(exc.filename)):
        return _DRIVE_NOT_FOUND
    return None


# pymobiledevice3 reaches iPhones through usbmuxd. macOS always runs it; Windows gets
# it only from Apple's own software (Apple Devices or iTunes), and Linux from the
# usbmuxd package. Without it no iPhone can be found, so this is a setup step, which
# the app shows as one (src/components/backup/BackupFlow.tsx), not a crash.
DEVICE_SERVICE_PREFIX = "DEVICE_SERVICE_REQUIRED:"


def _device_service_error() -> RuntimeError:
    if sys.platform == "win32":
        detail = ("To find your iPhone, OpenExtract needs Apple Devices, Apple's free iPhone app "
                  "for Windows, and it isn't installed. Install it from the Microsoft Store. "
                  "OpenExtract carries on by itself once it's installed.")
    elif sys.platform == "darwin":
        detail = ("OpenExtract can't reach the part of macOS that talks to iPhones (usbmuxd). "
                  "Restart your Mac, then open OpenExtract again.")
    elif _usbmuxd_installed():
        detail = ("usbmuxd, the service that talks to iPhones, isn't running. Unplug your iPhone and plug "
                  "it back in, which starts it. If that doesn't help, restart your computer. "
                  "OpenExtract finds your iPhone by itself.")
    else:
        detail = ("OpenExtract can't reach usbmuxd, the service that talks to iPhones. Install it "
                  "(on Ubuntu or Debian: sudo apt install usbmuxd), then plug in your iPhone. "
                  "OpenExtract finds it by itself.")
    return RuntimeError(f"{DEVICE_SERVICE_PREFIX} {detail}")


# On Linux usbmuxd normally runs only while an iPhone is plugged in: its udev rules start it for the
# first one and stop it after the last ("Exit usbmuxd when the last device is removed"). So not
# reaching it usually means no iPhone, not that it isn't installed, which is what the app told
# someone whose iPhone had just dropped off after 57.7 GB (OE-386), and anyone who opened Back up my
# iPhone before plugging in.
_USBMUXD_FOLDERS = ("/usr/sbin", "/usr/bin", "/usr/local/sbin", "/usr/local/bin", "/sbin")  # often not on PATH
_USB_DEVICES = "/sys/bus/usb/devices"
# The products usbmuxd's own udev rule is for: 12[9a]x, and 8600 for some newer ones.
_IPHONE_USB_PRODUCT_RE = re.compile(r"12[9a][0-9a-f]|8600")
_USBMUXD_START_WAIT_S = 5  # from an iPhone being plugged in to usbmuxd answering


def _usbmuxd_installed() -> bool:
    folders = [os.environ.get("PATH", ""), *_USBMUXD_FOLDERS]
    return shutil.which("usbmuxd", path=os.pathsep.join(folders)) is not None


def _iphone_on_usb() -> Optional[bool]:
    """Whether Linux itself sees an iPhone or iPad on USB; None when that can't be read."""
    def read(device: str, name: str) -> str:
        try:
            with open(os.path.join(_USB_DEVICES, device, name), encoding="ascii") as f:
                return f.read().strip().lower()
        except (OSError, ValueError):
            return ""  # a hub's port has none, and one being unplugged is gone by now

    try:
        devices = os.listdir(_USB_DEVICES)
    except OSError:
        return None
    return any(read(d, "idVendor") == "05ac" and _IPHONE_USB_PRODUCT_RE.fullmatch(read(d, "idProduct"))
               for d in devices)


def _usbmuxd_idle() -> bool:
    """On Linux, whether usbmuxd can't be reached only because no iPhone is plugged in."""
    return sys.platform.startswith("linux") and _usbmuxd_installed() and _iphone_on_usb() is False


# The Microsoft Store's Apple Devices app has no Windows service. Its usbmuxd
# (AppleMobileDeviceProcess.exe, on 127.0.0.1:27015) is started by a launcher that
# Windows runs at sign-in once the app has been opened, so right after Apple Devices
# is installed nothing is listening, and opening the app doesn't change that until the
# next sign-in. We start the launcher ourselves: no window, no admin rights.
# Installing it with winget needs no admin rights either. Both tested on Windows 11 (OE-4).
APPLE_DEVICES_STORE_ID = "9NP83LWLPZ9K"
_WINDOWS_USBMUXD = ("127.0.0.1", 27015)
_START_APPLE_DEVICES_PS = (
    "$p = Get-AppxPackage AppleInc.AppleDevices | Select-Object -First 1; "
    "if (-not $p) { 'missing'; exit }; "
    "Invoke-CommandInDesktopPackage -PackageFamilyName $p.PackageFamilyName -AppId App "
    "-Command (Join-Path $p.InstallLocation 'AppleMobileDeviceLauncher.exe') -PreventBreakaway; "
    "'started'"
)


def _run_hidden(args: list[str], timeout: float) -> subprocess.CompletedProcess:
    # winget draws progress bars, so don't decode its output as the ANSI code page.
    return subprocess.run(args, capture_output=True, encoding="utf-8", errors="replace",
                          timeout=timeout, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def _find_winget() -> Optional[str]:
    alias = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Microsoft", "WindowsApps", "winget.exe")
    return shutil.which("winget") or (alias if os.path.exists(alias) else None)


# Windows sets winget up in the background after someone signs in to a new account, so on a new
# PC it can be missing for a few minutes. This asks for it now: Microsoft's own advice for that
# (learn.microsoft.com/windows/package-manager/winget). No admin rights, and nothing is
# downloaded: it only registers the App Installer that comes with Windows.
_SET_UP_WINGET_PS = ("Add-AppxPackage -RegisterByFamilyName -MainPackage "
                     "Microsoft.DesktopAppInstaller_8wekyb3d8bbwe")


def _powershell(command: str, timeout: float) -> subprocess.CompletedProcess:
    exe = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"),
                       "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    return _run_hidden([exe, "-NoProfile", "-NonInteractive", "-Command", command], timeout=timeout)


def _winget() -> Optional[str]:
    """winget, set up first when Windows hasn't got round to it, or None when this PC has none."""
    found = _find_winget()
    if found is None:
        try:
            result = _powershell(_SET_UP_WINGET_PS, timeout=60)
            _dev_log(f"no winget; setting it up: exit {result.returncode} {result.stderr.strip()[-300:]}")
        except (OSError, subprocess.SubprocessError) as e:
            _dev_log(f"no winget, and it couldn't be set up: {e!r}")
        found = _find_winget()
    return found


# Installing Apple Devices is tried several times before anyone is told it failed: the first try
# can fail and the same command work moments later. The Store's
# servers don't answer, Windows is installing something else, winget isn't set up yet, or
# Apple's service is slow to start. The app shows one "Installing" throughout.
_INSTALL_PAUSES_S = (0, 3, 10, 20)  # before each try
_INSTALL_BUDGET_S = 780  # all of it: under the app's 900 s for this call (electron/main.ts)
_WINGET_TIMEOUT_S = 600
_START_ALLOWANCE_S = 90  # kept back from winget, for starting Apple's service after it
# Trying again can't help with these (`winget error <code>`): blocked by the PC's own rules
# (0x8a15003a, 0x8a15010f), no room (0x8a150105), or a Windows Apple Devices doesn't support.
_WINGET_FINAL = {0x8A15003A, 0x8A15010F, 0x8A150105, 0x8A150113}
_NO_WINGET = "no winget"


def _winget_install(timeout: float) -> tuple[str, bool]:
    """One try at installing Apple Devices: (how it went, whether another try could help)."""
    winget = _winget()
    if winget is None:
        return _NO_WINGET, True
    try:
        result = _run_hidden(
            [winget, "install", "--id", APPLE_DEVICES_STORE_ID, "--source", "msstore",
             "--exact", "--silent", "--accept-package-agreements",
             "--accept-source-agreements", "--disable-interactivity"],
            timeout=timeout,
        )
    except (OSError, subprocess.SubprocessError) as e:
        _dev_log(f"winget install Apple Devices failed: {e!r}")
        return "winget didn't finish", True
    code = result.returncode & 0xFFFFFFFF
    _dev_log(f"winget install Apple Devices: exit {result.returncode}\n"
             f"{result.stdout[-2000:]}{result.stderr[-1000:]}")
    return f"winget error {code:#010x}", code not in _WINGET_FINAL


def _windows_usbmuxd_listening() -> bool:
    try:
        with socket.create_connection(_WINDOWS_USBMUXD, timeout=1):
            return True
    except OSError:
        return False


def _start_apple_devices(wait_s: float = 20) -> str:
    """Start Apple Devices' usbmuxd: "running", "missing" (not installed) or "failed"."""
    try:
        out = _powershell(_START_APPLE_DEVICES_PS, timeout=60).stdout.strip()
    except (OSError, subprocess.SubprocessError) as e:
        _dev_log(f"couldn't start Apple Devices: {e!r}")
        return "failed"
    _dev_log(f"starting Apple Devices: {out!r}")
    if out.endswith("missing"):
        return "missing"
    deadline = time.monotonic() + wait_s
    while not _windows_usbmuxd_listening():
        if time.monotonic() >= deadline:
            return "failed"
        time.sleep(0.5)
    return "running"


# Opening the app doesn't start usbmuxd; opening it once makes Windows run the launcher at
# sign-in, so a restart is the fallback.
_APPLE_DEVICES_DID_NOT_START = (
    "Apple Devices is installed but didn't start. Open Apple Devices once, restart your PC, "
    "then try again."
)


# pymobiledevice3, or something it imports, didn't load. Only a source checkout can be missing
# pymobiledevice3 itself, and there the pip hint is right. Anything else is a broken install or
# engine build that pip can't fix: 0.15.0 told everyone to install pymobiledevice3 when its own
# copy couldn't load pyimg4 (OE-50, OE-51, OE-54). The traceback stays in the engine log.
# "Install the latest version" was no help to someone who had it, with one file gone after an
# update (OE-398), so it says to install over this one, as PART_MISSING does (electron/sidecar.ts).
_DEVICE_CODE_DID_NOT_LOAD = (
    "OpenExtract couldn't load the part it uses to talk to your iPhone, so it can't make a "
    "backup. One of its files may be missing: an update that didn't finish or security software "
    "can cause that. Download OpenExtract from openextract.app and install it over this one, "
    "even if you already have the latest version. Your backups stay where they are."
)


def _device_code_import_error(e: ImportError) -> RuntimeError:
    """The error to show when importing pymobiledevice3 fails."""
    if e.name == "pymobiledevice3" and not getattr(sys, "frozen", False):
        return RuntimeError("pymobiledevice3 is not installed. Run: pip install pymobiledevice3")
    return RuntimeError(_DEVICE_CODE_DID_NOT_LOAD)


# "Trust This Computer?" Every pairing request carries a newly generated certificate chain,
# and the iPhone asks again for each new one. pymobiledevice3 pairs as a side effect of
# connecting and gives up as soon as the iPhone is locked or asking for its passcode, so
# each search started a new request and the user tapped Trust once per search.
# Searching now never pairs. pair_device sends one request
# per iPhone and resends that same request until the user has answered it.
async def _new_pair_request(lockdown) -> dict:
    """The Pair request pymobiledevice3's LockdownClient.pair() would send, kept for reuse."""
    from pymobiledevice3.ca import generate_pairing_cert_chain

    device_public_key = await lockdown.get_value("", "DevicePublicKey")
    if not device_public_key:
        raise RuntimeError("Your iPhone didn't answer. Unplug it, plug it back in, then try again.")
    host_cert, host_key, device_cert, root_cert, root_key = generate_pairing_cert_chain(device_public_key)
    return {
        "options": {
            "HostName": socket.gethostname(),
            "PairRecord": {
                "DeviceCertificate": device_cert,
                "HostCertificate": host_cert,
                "HostID": lockdown.host_id,
                "RootCertificate": root_cert,
                "RootPrivateKey": root_key,
                "WiFiMACAddress": lockdown.wifi_mac_address,
                "SystemBUID": lockdown.system_buid,
            },
            "ProtocolVersion": "2",
            "PairingOptions": {"ExtendedPairingErrors": True},
        },
        "host_key": host_key,
    }


class _BackupPasscodeWatcher(logging.Handler):
    """
    Calls on_prompt when the iPhone asks for its passcode to allow the backup, and on_dismissed
    when that prompt closes. pymobiledevice3 only logs those notifications
    (NP_LOCAL_AUTH_PRESENTED as a warning, NP_LOCAL_AUTH_DISMISSED as info), so we listen for its
    log lines and the app can say why the backup is waiting, and then that the iPhone has the
    passcode and is getting ready: after the passcode the iPhone can take 10 to 30 seconds or more
    before it sends the first file, and without this the screen kept asking for the passcode.
    """

    def __init__(self, on_prompt: Callable[[], None], on_dismissed: Callable[[], None] = lambda: None):
        super().__init__(logging.INFO)
        self._on_prompt = on_prompt
        self._on_dismissed = on_dismissed

    def emit(self, record: logging.LogRecord) -> None:
        message = record.getMessage().lower()
        if "passcode" not in message:
            return
        if "dismissed" in message:
            self._on_dismissed()
        elif record.levelno >= logging.WARNING:
            self._on_prompt()


class _ReceivedBytes:
    """
    Counts the bytes the iPhone has sent so far, for the screen's "GB copied" figure.
    It moves whenever data does, at any transfer rate, unlike the device's own
    percentage, which can sit still for minutes while large files arrive.

    pymobiledevice3 calls a backup's filter_callback as each file starts to arrive
    (Manifest.db and the other metadata files excepted) and writes it to
    <backup_directory>/<file_name>. When the next file starts, the previous one is
    complete; the one arriving counts at its size on disk so far, so a large video
    counts as it streams in.
    """

    def __init__(self, backup_directory: str):
        self._root = backup_directory
        self._done = 0
        self._current: Optional[str] = None
        self._current_size = 0
        self.total = 0  # high-water mark, so the figure never goes back

    def writing_to(self, backup_directory: str) -> None:
        self._root = backup_directory

    def file_started(self, backup_file) -> bool:
        """filter_callback: notes the new file, and keeps every file (returns True)."""
        self._done += self._size_of_current()
        self._current = os.path.join(self._root, backup_file.file_name) if backup_file.file_name else None
        self._current_size = 0
        return True

    def update(self) -> int:
        self.total = max(self.total, self._done + self._size_of_current())
        return self.total

    def _size_of_current(self) -> int:
        if self._current:
            try:
                self._current_size = os.path.getsize(self._current)
            except OSError:
                pass  # not created yet, or moved into place: keep the last size seen
        return self._current_size


# OE-11: the last thing the iPhone has the computer do with its files is remove <udid>/Snapshot,
# by then only empty folders: every file in it has been moved into place. On Windows, Defender,
# the Search indexer or Explorer often have one of those folders open for a moment, and the
# removal failed with "[WinError 5] Access is denied: '…\\Snapshot\\00'", which failed a backup
# that had taken hours. So it's tried again for a few seconds, and if only empty folders are left
# after that, the iPhone is told it worked. It then finishes as usual: it reads Status.plist,
# Manifest.plist and Manifest.db back, writes its last Status.plist and reports success.
# backup_status.check() doesn't count those empty folders against a backup that finished.
_SNAPSHOT_REMOVE_WAIT_S = 5.0
_SNAPSHOT_REMOVE_RETRY_S = 0.5


def _skip_gone(func, path, exc) -> None:
    exc = exc[1] if isinstance(exc, tuple) else exc  # onerror passes sys.exc_info(), onexc the error
    if not isinstance(exc, FileNotFoundError):
        raise exc


def _remove_snapshot_folder(folder: str) -> None:
    """shutil.rmtree, but an item that's gone by the time it's reached is fine. On a drive that
    isn't formatted for Mac (exFAT, FAT, NTFS), macOS keeps a "._<name>" file beside each folder and
    deletes it along with the folder, so rmtree then failed with "[Errno 2] No such file or
    directory: '._28'" (OE-301/303)."""
    if sys.version_info >= (3, 12):
        shutil.rmtree(folder, onexc=_skip_gone)
    else:
        shutil.rmtree(folder, onerror=_skip_gone)


async def _retry_removing_snapshot(folder: str, error: OSError) -> Optional[OSError]:
    """After pymobiledevice3's try failed with `error`, tries again to remove the backup's
    Snapshot folder for _SNAPSHOT_REMOVE_WAIT_S. Returns None once it's gone, or the last error."""
    deadline = time.monotonic() + _SNAPSHOT_REMOVE_WAIT_S
    tries = 1
    while os.path.lexists(folder) and time.monotonic() < deadline:
        await asyncio.sleep(_SNAPSHOT_REMOVE_RETRY_S)
        tries += 1
        try:
            _remove_snapshot_folder(folder)
        except OSError as e:
            error = e
    if os.path.lexists(folder):
        return error
    if tries > 1:
        _dev_log(f"removed the backup's Snapshot folder on try {tries}, after {error!r}")
    return None


def _tolerate_snapshot_in_use(dl, udid: str) -> None:
    """Makes the DeviceLink's RemoveItems step cope with the backup's own Snapshot folder in use,
    as long as it holds only empty folders (OE-11). Anything else fails as before."""
    handlers = getattr(dl, "_dl_handlers", None)
    remove_items = handlers.get("DLMessageRemoveItems") if isinstance(handlers, dict) else None
    if remove_items is None:
        _dev_log("pymobiledevice3's DeviceLink has no RemoveItems step to wrap: a Snapshot folder "
                 "in use will fail the backup (OE-11)")
        return
    snapshot = f"{udid}/{backup_status.SNAPSHOT_DIR}"
    folder = os.path.join(dl.root_path, udid, backup_status.SNAPSHOT_DIR)

    async def remove_items_coping(message):
        try:
            return await remove_items(message)
        except OSError as first:
            paths = [str(p) for p in message[1]]
            if snapshot not in (p.rstrip("/") for p in paths):
                raise
            error = await _retry_removing_snapshot(folder, first)
            if error is not None:
                if not backup_status.holds_only_empty_folders(folder):
                    _dev_log(f"couldn't remove the backup's Snapshot folder, and it still holds files: {error!r}")
                    raise first
                _dev_log(f"couldn't remove the backup's Snapshot folder after "
                         f"{_SNAPSHOT_REMOVE_WAIT_S:g} s: {error!r}. It holds only empty folders, "
                         f"every file is in place: telling the iPhone it's done")
            # Whatever else the iPhone asked to remove, and the answer to it, as pymobiledevice3 does them.
            rest = [p for p in paths if p.rstrip("/") != snapshot]
            return await remove_items([message[0], rest, *message[2:]])

    handlers["DLMessageRemoveItems"] = remove_items_coping


def _remove_leftover_snapshot(backup_dir: str) -> None:
    """Once the backup has finished, tries once more to remove a Snapshot of empty folders it had
    to leave (OE-11). The other program may have let go by now."""
    folder = os.path.join(backup_dir, backup_status.SNAPSHOT_DIR)
    if not os.path.isdir(folder) or not backup_status.holds_only_empty_folders(folder):
        return
    try:
        _remove_snapshot_folder(folder)
        _dev_log("removed the empty Snapshot folder the backup had to leave")
    except OSError as e:
        _dev_log(f"the backup left an empty Snapshot folder: {e!r}")


def _cope_with_snapshot_in_use(mb2, udid: Optional[str]) -> None:
    """Has the DeviceLink a Mobilebackup2Service makes for its backup cope with a Snapshot folder
    in use (OE-11). Mobilebackup2Service.backup() gets its DeviceLink from self.device_link()."""
    from contextlib import asynccontextmanager

    device_link = getattr(mb2, "device_link", None)
    if not udid or device_link is None:
        return

    @asynccontextmanager
    async def coping_device_link(*args, **kwargs):
        async with device_link(*args, **kwargs) as dl:
            _tolerate_snapshot_in_use(dl, udid)
            yield dl

    mb2.device_link = coping_device_link


def _keep_last_backup_apart(mb2) -> None:
    """Has the DeviceLink a Mobilebackup2Service makes for its backup write every file as a new
    one, so a try seeded with links to the last backup never writes into it (backup_incremental)."""
    from contextlib import asynccontextmanager

    device_link = mb2.device_link

    @asynccontextmanager
    async def guarded_device_link(*args, **kwargs):
        async with device_link(*args, **kwargs) as dl:
            if not backup_incremental.guard(dl):
                # can_start_from_last_backup() said it would work: never write to the last backup.
                raise RuntimeError("pymobiledevice3's DeviceLink can't be guarded")
            yield dl

    mb2.device_link = guarded_device_link


def _store_repeats_once(mb2, repeats: "backup_dedupe.Repeats", guarded: bool) -> None:
    """Has the DeviceLink a Mobilebackup2Service makes for its backup store each repeated file
    once (backup_dedupe.py). Its writes must be guarded so a linked file is never written into:
    if it can't be, repeats are left as sent."""
    from contextlib import asynccontextmanager

    device_link = mb2.device_link

    @asynccontextmanager
    async def deduping_device_link(*args, **kwargs):
        async with device_link(*args, **kwargs) as dl:
            if not (guarded or backup_incremental.guard(dl)) or not repeats.attach(dl):
                repeats.enabled = False
                _dev_log("repeated files can't be stored once with this pymobiledevice3")
            yield dl

    mb2.device_link = deduping_device_link


def _answer_free_space(mb2, told_bytes: int) -> None:
    """Has the DeviceLink a Mobilebackup2Service makes for its backup tell the device the drive
    has at least told_bytes free (see _room_to_try_anyway)."""
    from contextlib import asynccontextmanager

    device_link = mb2.device_link

    @asynccontextmanager
    async def answering_device_link(*args, **kwargs):
        async with device_link(*args, **kwargs) as dl:
            handlers = getattr(dl, "_dl_handlers", None)
            ask = handlers.get("DLMessageGetFreeDiskSpace") if isinstance(handlers, dict) else None
            if ask is None or not hasattr(dl, "status_response"):
                _dev_log("can't answer the free-space question with this pymobiledevice3")
            else:
                async def answering(message):
                    real = _free_bytes(str(dl.root_path)) or 0
                    told = max(real, told_bytes)
                    _dev_log(f"the device asked for free space: {real} free, telling it {told}")
                    dl._reported_free_space = told
                    await dl.status_response(0, status_dict=told)
                handlers["DLMessageGetFreeDiskSpace"] = answering
            yield dl

    mb2.device_link = answering_device_link


def _can_start_from_last_backup() -> bool:
    """This pymobiledevice3's DeviceLink can be guarded (backup_incremental.guard)."""
    try:
        from pathlib import Path

        from pymobiledevice3.services.device_link import DeviceLink

        return backup_incremental.guard(DeviceLink(None, Path(tempfile.gettempdir()), preserve_file=lambda f, d: True))
    except Exception as e:
        _dev_log(f"can't check pymobiledevice3's DeviceLink: {e!r}")
        return False


# What the iPhone asks of the computer before it sends the first file, in the words the app
# shows as a checklist while it gets ready (src/components/backup/GettingReady.tsx). On a real
# iPhone they come in this order, but it goes quiet after the first, often for 20-30 s or more,
# while it gathers its files (nothing tells the computer how far along it is); the free space
# and the folder then come in the same second, just before the first file.
_SETUP_STEPS = {
    "DLMessageDownloadFiles": "last_backup",    # reads the last backup's Status.plist / Manifest
    "DLMessageGetFreeDiskSpace": "free_space",  # how much room the computer has
    "DLMessageCreateDirectory": "folder",       # makes the backup's folders
}


def _report_setup_steps(mb2, on_step: Callable[[str], None]) -> None:
    """Has the DeviceLink a Mobilebackup2Service makes for its backup call on_step with each
    setup step (_SETUP_STEPS) the iPhone asks for, before pymobiledevice3 handles it."""
    from contextlib import asynccontextmanager

    device_link = getattr(mb2, "device_link", None)
    if device_link is None:
        return

    def watching(command: str, handler):
        async def handle(message):
            try:
                on_step(_SETUP_STEPS[command])
            except Exception as e:  # the checklist must never break a backup
                _dev_log(f"couldn't report the setup step {command}: {e!r}")
            return await handler(message)
        return handle

    @asynccontextmanager
    async def reporting_device_link(*args, **kwargs):
        async with device_link(*args, **kwargs) as dl:
            handlers = getattr(dl, "_dl_handlers", None)
            if isinstance(handlers, dict):
                for command in _SETUP_STEPS:
                    if command in handlers:
                        handlers[command] = watching(command, handlers[command])
            else:
                _dev_log("pymobiledevice3's DeviceLink has no handlers to watch: "
                         "the getting ready checklist won't tick")
            yield dl

    mb2.device_link = reporting_device_link


# Warnings logged per backup, e.g. "Failed to fully upload: <file>. Reason: ..." for each file
# the iPhone couldn't send.
_MAX_LOGGED_WARNINGS = 50

# How often the bytes copied so far are sent between the device's own progress reports.
_BYTES_REPORT_INTERVAL_S = 1.0

# The app shows this as a step, not a bug (src/components/backup/BackupFlow.tsx).
# Reporters stress the iPhone stayed plugged in (OE-29, OE-31): a computer going to
# sleep, or the USB link resetting, also takes it off usbmuxd's list.
_DEVICE_DISCONNECTED = (
    "DEVICE_DISCONNECTED: Your iPhone was disconnected before the backup finished. If it "
    "stayed plugged in, the computer may have gone to sleep or the USB connection dropped. "
    "Keep the computer plugged in and awake, plug the iPhone straight into it rather than "
    "into a hub, unlock it, then click Retry."
)

# The connection closed after data had started to arrive, with the iPhone still listed.
# Trust and the passcode are settled by then, so neither is the cause (they were what
# the app used to suggest, OE-17 and OE-29). Left reportable on purpose: the iPhone's
# backup agent stopping can look the same, and reports of it are how we learn more.
_CONNECTION_DROPPED = (
    "The connection to your iPhone dropped partway through the backup{copied}. This usually "
    "means the computer went to sleep or the USB connection was interrupted. Keep the "
    "computer plugged in and awake, plug the iPhone straight into it rather than into a hub, "
    "then try again."
)


def _copied_so_far(received_bytes: int) -> str:
    """The ", after 3.2 GB" part of _CONNECTION_DROPPED; empty before anything arrived."""
    if received_bytes >= 1e9:
        return f", after {received_bytes / 1e9:.1f} GB"
    if received_bytes >= 1e6:
        return f", after {round(received_bytes / 1e6)} MB"
    return ""


def _device_connected(udid: str) -> bool:
    """
    False once usbmuxd no longer lists the iPhone on the cable, as after it's unplugged. An
    iPhone with Wi-Fi syncing on stays listed over Wi-Fi, which doesn't count (_on_wifi).
    """
    from pymobiledevice3.exceptions import ConnectionFailedToUsbmuxdError
    from pymobiledevice3.usbmux import list_devices

    try:
        return any(dev.serial == udid and not _on_wifi(dev) for dev in asyncio.run(list_devices()))
    except Exception as e:
        if isinstance(e, ConnectionFailedToUsbmuxdError) and _usbmuxd_idle():
            return False  # unplugged, and usbmuxd stopped with it
        _dev_log(f"couldn't check whether {udid} is still connected: {e!r}")
        return True  # can't tell, so leave the other explanations to the caller


# Backups go over a USB cable only: an iPhone usbmuxd lists only over Wi-Fi ("Show this iPhone
# when on Wi-Fi" in Finder) isn't searched for or backed up. Over Wi-Fi, a backup of an iPhone
# on battery stopped about 10 minutes after its screen turned off: iOS then expires every
# stay-awake hold, its own backup agent's included, and sleeps, which takes Wi-Fi down (powerd
# logs "System Assertion Timeout: timer fired"). Asking it to stay awake through
# com.apple.mobile.assertion_agent didn't count, and opening com.apple.mobile.heartbeat as a
# second client made the iPhone drop usbmuxd's Wi-Fi connection at once. On a cable the iPhone
# charges, and that timer doesn't run. Apple too only promises Wi-Fi syncing while on power.
def _on_wifi(dev) -> bool:
    """Whether usbmuxd lists this entry over the network ("Network") rather than the cable."""
    return str(getattr(dev, "connection_type", "USB")).upper() in ("NETWORK", "WIFI")


# pymobiledevice3 11.x words the device's refusal (MBErrorDomain/105) as "... it needs
# more than <required> bytes free at <path>, host reported <reported> ...". Older
# releases raised NotEnoughDiskSpaceError() with an empty message.
_DISK_SPACE_DETAIL_RE = re.compile(r"needs more than (\d+) bytes free .*?host reported (\d+)", re.S)


# Before a backup the iPhone makes a snapshot of its own storage. When it has no room for
# one it says "Failed to create snapshot: No space left on device (28) at path
# "/private/var"", with the same code (MBErrorDomain/105) as a backup drive that's too
# small. A Mac user tried drives with 62, 98 and 961 GB free and was told each time that
# the drive was the problem (OE-10).
_IPHONE_FULL_RE = re.compile(r"Failed to create snapshot")
_IPHONE_FULL = (
    "Your iPhone is too full to make a backup: it needs some free space of its own to prepare "
    "one. Free up space on the iPhone (Settings > General > iPhone Storage shows what takes the "
    "most), then try again."
)


def _disk_space_from_error(exc: Exception) -> tuple[Optional[int], Optional[int]]:
    """(bytes the device requires, bytes we reported free), or (None, None) if the error doesn't say."""
    match = _DISK_SPACE_DETAIL_RE.search(str(exc))
    return (int(match[1]), int(match[2])) if match else (None, None)


# An iPhone or iPad counts each hard link and APFS clone of a file at full size when it works out
# the room a backup needs, so one with many clones can ask for several times what it holds: a 1 TB
# iPad with 854 GB on it asked for more than 4 TB free (OE-344). When the drive has room for what
# the device really holds, the backup is tried once more, telling the device the drive has the room
# it asked for, and each repeated file is stored once (backup_dedupe.py). If the drive does fill
# up, the backup stops with the usual "Not enough free space" and the earlier backup is untouched.
_ROOM_BEYOND_DATA = 1.1         # the drive must have this times what the device holds, free
_ROOM_MARGIN_BYTES = 5_000_000_000
_TOLD_BEYOND_NEEDED = 1 << 30   # tell the device this much more than it asked for


def _room_to_try_anyway(exc: Exception, folder: str, phone_used_bytes: int) -> Optional[int]:
    """The free space to tell the device on a second try after it refused the backup for room
    (MBErrorDomain/105), or None when the drive in folder really is too small or nothing says
    otherwise."""
    if _IPHONE_FULL_RE.search(str(exc)):
        _dev_log("no second try: the device itself has no room for its snapshot")
        return None
    needed_bytes, _reported = _disk_space_from_error(exc)
    if needed_bytes is None or phone_used_bytes <= 0:
        _dev_log(f"no second try: needed={needed_bytes} phone_used={phone_used_bytes} (a figure is missing)")
        return None
    free_bytes = _free_bytes(folder)
    if free_bytes is None:
        _dev_log("no second try: the drive's free space couldn't be read")
        return None
    wanted = phone_used_bytes * _ROOM_BEYOND_DATA + _ROOM_MARGIN_BYTES
    if free_bytes < wanted:
        _dev_log(f"no second try: the drive has {free_bytes} bytes free, under the {int(wanted)} "
                 f"needed for what the device holds ({phone_used_bytes} bytes used)")
        return None
    return needed_bytes + _TOLD_BEYOND_NEEDED


def _free_bytes(path: str) -> Optional[int]:
    try:
        return shutil.disk_usage(path).free
    except OSError as e:  # e.g. the external drive was unplugged
        _dev_log(f"disk_usage({path!r}) failed: {e}")
        return None


def _gb(*sizes: int) -> list[str]:
    """Decimal GB, matching how Finder and iPhone Storage report sizes.

    Whole GB, unless that would show 0 GB or make two different sizes look equal.
    """
    whole = [round(size / 1e9) for size in sizes]
    digits = 1 if 0 in whole or len(set(whole)) < len(whole) else 0
    return [f"{size / 1e9:.{digits}f}" for size in sizes]


def _disk_full_message(free_bytes: Optional[int], needed_bytes: Optional[int], phone_used_bytes: int) -> str:
    if free_bytes is None:
        detail = ""
    elif needed_bytes is not None:
        needed, free = _gb(needed_bytes, free_bytes)
        detail = f" It needs more than {needed} GB free, but the drive you chose has {free} GB free."
    elif phone_used_bytes > free_bytes:
        used, free = _gb(phone_used_bytes, free_bytes)
        detail = (f" Your iPhone has about {used} GB of data, but the drive you chose only "
                  f"has {free} GB free.")
    else:
        (free,) = _gb(free_bytes)
        detail = f" The drive you chose only has {free} GB free."
    return (f"{_NO_SPACE}{detail} Free up space or choose a "
            "folder on an external drive, then try again.")


def _used_bytes(usage: Any) -> Optional[int]:
    """Bytes in use on the iPhone, from its com.apple.disk_usage answer; None when it doesn't say."""
    try:
        used = int(usage["TotalDataCapacity"]) - int(usage["TotalDataAvailable"])
    except (KeyError, TypeError, ValueError):
        return None
    return used if used > 0 else None


async def _will_encrypt(lockdown) -> bool:
    """Whether the iPhone's backups are encrypted (its "Encrypt local backup" setting)."""
    from pymobiledevice3.exceptions import MissingValueError

    try:
        return bool(await lockdown.get_value("com.apple.mobile.backup", "WillEncrypt"))
    except MissingValueError:
        # An iPhone that has never been asked for an encrypted backup has no WillEncrypt
        # value, and lockdown answers "MissingValue", which the app showed as
        # "No such value." (OE-12).
        return False


# Searching for iPhones waited as long as an iPhone took to answer, with no limit of its own.
# One that never answered kept the search going until the app gave up 5 minutes later, and
# everything else the app asked for waited behind it, since the engine works on one call at a
# time (OE-37, OE-8, OE-31, all on Windows). Now each step has a time limit: an iPhone that
# misses one is listed as not answering, with what to do, and the search goes on without it.
_ANSWER_TIMEOUT_S = 10  # usbmuxd's device list, each iPhone's handshake, each question after it
_CLOSE_TIMEOUT_S = 3
_USED_TIMEOUT_S = 2  # how much the iPhone holds, which only a warning needs
_CONNECTED_TIMEOUT_S = 3  # just usbmuxd's list, which the app asks for every second
_USB_SEARCH_TIMEOUT_S = 25  # all the USB iPhones, asked at once: a handshake, a question, closing
# Asking an iPhone to trust this computer (pair_device) has the same per-step limit, and this
# for the whole call: the handshake, a question, the Pair request, saving the pairing, closing.
_PAIR_TIMEOUT_S = 25


def _not_answering_message() -> str:
    """What to tell the user about an iPhone that's plugged in but didn't answer the search."""
    first = "Your iPhone is plugged in but isn't answering. Unplug it, unlock it, then plug it back in."
    if sys.platform == "win32":
        # Closing the Apple Devices window doesn't restart the part of it that talks to the
        # iPhone (AppleMobileDeviceProcess); restarting the PC does.
        return (f"{first} If it still doesn't answer, restart your iPhone and your PC, which also "
                "restarts Apple Devices, then try again.")
    return f"{first} If it still doesn't answer, restart your iPhone, then try again."


def _not_answering_device(udid: str, name: str = "", ios_version: str = "") -> dict:
    """The device list's entry for an iPhone that's plugged in but didn't answer in time."""
    return {
        "udid": udid,
        "name": name or "iPhone",
        "ios_version": ios_version,
        "connection_type": "usb",
        "trusted": None,  # unknown, and pair_device would wait on it too
        "encrypts_backups": None,
        "used_bytes": None,
        "answering": False,
        "message": _not_answering_message(),
    }


def _device_service_not_answering() -> RuntimeError:
    """usbmuxd took the connection but didn't send the list of devices."""
    if sys.platform == "win32":
        detail = ("Apple Devices, which Windows uses to talk to iPhones, isn't answering. Restart "
                  "your PC, then open OpenExtract again.")
    elif sys.platform == "darwin":
        detail = ("The part of macOS that talks to iPhones (usbmuxd) isn't answering. Restart your "
                  "Mac, then open OpenExtract again.")
    else:
        detail = ("usbmuxd, the service that talks to iPhones, isn't answering. Restart it (sudo "
                  "systemctl restart usbmuxd) or restart your computer. OpenExtract finds your iPhone "
                  "by itself once it answers.")
    return RuntimeError(detail)


def _run_bounded(make_coro: Callable[[], Any], seconds: float) -> Any:
    """
    asyncio.run(make_coro()) in a thread of its own, waiting for it at most `seconds`.

    asyncio.wait_for can't stop a step that blocks without awaiting, nor one whose own clean-up
    waits on the iPhone (wait_for waits for a cancelled step to finish), and asyncio.run waits
    for both before it returns. This stops waiting either way, raising TimeoutError, and leaves the
    stuck step to end in the background. Otherwise it returns or raises what the coroutine did.

    A CancelledError out of the coroutine is a TimeoutError here too: nothing cancels it from
    outside, so it's from a connection that was given up on (_close_connection). It isn't an
    Exception, so the callers' handlers would let it through and it would end the engine.
    """
    outcome: dict[str, Any] = {}

    def run() -> None:
        try:
            outcome["result"] = asyncio.run(make_coro())
        except BaseException as e:  # handed to the caller below
            outcome["error"] = e

    thread = threading.Thread(target=run, name="device-search", daemon=True)
    thread.start()
    thread.join(seconds)
    if thread.is_alive():
        raise TimeoutError(f"no answer within {seconds:g}s")
    if isinstance(outcome.get("error"), asyncio.CancelledError):
        raise TimeoutError("the connection was given up on") from outcome["error"]
    if "error" in outcome:
        raise outcome["error"]
    return outcome.get("result")


async def _close_connection(lockdown, udid: str) -> None:
    """
    Close the connection to an iPhone, whatever happened on it. Never raises.

    When a request is given up on, pymobiledevice3 closes the connection itself. On an encrypted one
    that waits for the iPhone's goodbye, for a second. An iPhone that has gone quiet, as one just
    plugged back in can, never sends it, and giving up on that too cancels the one future asyncio
    keeps for "closed". Closing again, here, then raises CancelledError at once, which isn't an
    Exception: it went past every handler and ended the engine.
    """
    try:
        await asyncio.wait_for(lockdown.close(), _CLOSE_TIMEOUT_S)
    except (Exception, asyncio.CancelledError) as e:
        _dev_log(f"couldn't close the connection to {udid}: {e!r}")


async def _describe_usb_device(dev, create_using_usbmux) -> Optional[dict]:
    """
    The device list's entry for one iPhone usbmuxd lists on the cable, or None to leave it out
    (an error other than not answering in time, as before).
    """
    serial = getattr(dev, "serial", "?")
    try:
        # autopair=False: searching never shows "Trust This Computer?" (see
        # _new_pair_request). The model and iOS version don't need pairing.
        lockdown = await asyncio.wait_for(create_using_usbmux(serial=dev.serial, autopair=False),
                                          _ANSWER_TIMEOUT_S)
    except asyncio.TimeoutError:
        _dev_log(f"device {serial} didn't answer its handshake within {_ANSWER_TIMEOUT_S}s")
        return _not_answering_device(serial)
    except Exception as e:
        _dev_log(f"skipped device {serial}: {e!r}")
        return None
    udid = serial
    try:
        udid = lockdown.udid or serial
        name = lockdown.display_name or udid
        ios_version = lockdown.product_version or ""
        encrypts_backups = None
        used_bytes = None
        if lockdown.paired:
            try:
                encrypts_backups = await asyncio.wait_for(_will_encrypt(lockdown), _ANSWER_TIMEOUT_S)
            except asyncio.TimeoutError:
                _dev_log(f"device {udid} didn't say whether it encrypts its backups within {_ANSWER_TIMEOUT_S}s")
                return _not_answering_device(udid, name, ios_version)
            except Exception as e:
                _dev_log(f"couldn't read whether {udid} encrypts its backups: {e!r}")
            try:
                used_bytes = _used_bytes(await asyncio.wait_for(
                    lockdown.get_value("com.apple.disk_usage"), _USED_TIMEOUT_S))
            except Exception as e:  # only for a warning about room: the iPhone is listed without it
                _dev_log(f"couldn't read how much {udid} holds: {e!r}")
        return {
            "udid": udid,
            "name": name,
            "ios_version": ios_version,
            "connection_type": "usb",
            "trusted": bool(lockdown.paired),
            "encrypts_backups": encrypts_backups,
            "used_bytes": used_bytes,
            "answering": True,
        }
    except Exception as e:
        _dev_log(f"skipped device {serial}: {e!r}")
        return None
    finally:
        await _close_connection(lockdown, udid)


class DeviceBackupManager:
    """Manages live-device detection and backup operations via pymobiledevice3."""

    def __init__(self) -> None:
        # The Pair request each untrusted iPhone may be showing "Trust This Computer?" for,
        # by UDID, so that pair_device resends it instead of making the iPhone ask again.
        self._pair_requests: dict[str, dict] = {}

    def list_devices(self) -> dict:
        """
        Detect the iPhones and iPads plugged in with a cable.

        Returns a list of device dicts: { udid, name, ios_version, connection_type, trusted,
        encrypts_backups, used_bytes, answering }. A device that doesn't trust this computer yet is listed
        with trusted=False, and searching doesn't ask it to: pair_device does.

        encrypts_backups is True when the iPhone already has a backup password (its "Encrypt
        local backup" setting), so every backup uses that password and the app can't set a new
        one (OE-68). None when it couldn't be read: not trusted yet, or it didn't answer.

        used_bytes is how much the iPhone holds, apps included, so the app can say when the
        drive chosen has less room than that. None when it couldn't be read.

        answering is False for an iPhone usbmuxd lists that didn't answer in time (see
        _ANSWER_TIMEOUT_S). It has trusted=None, and `message` says what to do. Its name and
        iOS version are only known if it stopped answering after its handshake.

        usbmuxd also lists iPhones with "Show this iPhone when on Wi-Fi" turned on in Finder or
        iTunes, over the network. Those are left out unless they're on the cable too: backups go
        over a cable only (_on_wifi). connection_type is always "usb".

        There used to be a second, iOS 17+ "Wi-Fi" search (pymobiledevice3's get_rsds()), removed
        in 2026-11 because it never listed an iPhone. It only finds iPhones on a cable, which
        usbmuxd already lists (pymobiledevice3's own `remote browse` shows them as "usb"; Wi-Fi
        needs a tunnel). On a Mac it suspends macOS's remoted, which needs root, so it failed
        there as soon as an iOS 17 or later iPhone was plugged in, and it would have cut off
        macOS's own connection to the iPhone if it hadn't. On Windows it added a 2-second
        Bonjour search to every search. And it read objects that pymobiledevice3 11.x no longer
        returns, so each one failed quietly and its connection was left open.
        """
        try:
            from pymobiledevice3.usbmux import list_devices
            from pymobiledevice3.lockdown import create_using_usbmux
            from pymobiledevice3.exceptions import ConnectionFailedToUsbmuxdError
        except ImportError as e:
            raise _device_code_import_error(e) from e

        async def _usbmux_list():
            return await asyncio.wait_for(list_devices(), _ANSWER_TIMEOUT_S)

        def _usbmux_devices():
            try:
                return _run_bounded(_usbmux_list, _ANSWER_TIMEOUT_S + 2)
            except (TimeoutError, asyncio.TimeoutError):
                _dev_log(f"usbmuxd didn't list the devices within {_ANSWER_TIMEOUT_S}s")
                raise _device_service_not_answering() from None

        try:
            usb_devs = _usbmux_devices()
        except ConnectionFailedToUsbmuxdError:
            if sys.platform.startswith("linux"):
                usb_devs = self._once_usbmuxd_starts(_usbmux_devices, ConnectionFailedToUsbmuxdError)
            else:
                status = _start_apple_devices() if sys.platform == "win32" else "missing"
                if status == "missing":
                    raise _device_service_error() from None
                if status == "failed":
                    raise RuntimeError(_APPLE_DEVICES_DID_NOT_START) from None
                usb_devs = _usbmux_devices()
        usb_devs = [dev for dev in usb_devs if not _on_wifi(dev)]

        # Every iPhone is asked at once, so one that doesn't answer holds up no other. Each
        # entry is kept as it comes in: if the whole step runs out of time, the iPhones that
        # hadn't answered by then are listed as not answering.
        described: dict[int, Optional[dict]] = {}

        async def _describe(i, dev):
            described[i] = await _describe_usb_device(dev, create_using_usbmux)

        async def _describe_all():
            # return_exceptions: one iPhone's trouble doesn't end the search for the others
            problems = await asyncio.gather(*(_describe(i, dev) for i, dev in enumerate(usb_devs)),
                                            return_exceptions=True)
            for dev, problem in zip(usb_devs, problems):
                if problem is not None:
                    _dev_log(f"gave up on device {dev.serial}: {problem!r}")

        try:
            _run_bounded(_describe_all, _USB_SEARCH_TIMEOUT_S)
        except (TimeoutError, asyncio.TimeoutError) as e:
            _dev_log(f"the USB search was given up on (at most {_USB_SEARCH_TIMEOUT_S}s): {e}")
        found = dict(described)

        devices: list[dict] = []
        by_udid: dict[str, int] = {}
        for i, dev in enumerate(usb_devs):
            if i in found:
                entry = found[i]
            else:
                entry = _not_answering_device(dev.serial)
            if entry is None:
                continue
            # One iPhone listed twice: keep the first entry, unless only a later one answered.
            kept = by_udid.get(entry["udid"])
            if kept is None:
                by_udid[entry["udid"]] = len(devices)
                devices.append(entry)
            elif not devices[kept]["answering"] and entry["answering"]:
                devices[kept] = entry

        return {"devices": devices}

    @staticmethod
    def _once_usbmuxd_starts(usbmux_devices: Callable[[], list], unreachable: type[Exception]) -> list:
        """
        The device list on Linux when usbmuxd couldn't be reached: empty when that's only because no
        iPhone is plugged in. One just plugged in starts it, which takes a moment, so wait for that.
        """
        deadline = time.monotonic() + _USBMUXD_START_WAIT_S
        while True:
            if _usbmuxd_idle():
                return []
            if not _usbmuxd_installed() or time.monotonic() >= deadline:
                raise _device_service_error() from None
            time.sleep(0.25)
            try:
                return usbmux_devices()
            except unreachable:
                pass

    def connected_devices(self) -> dict:
        """
        What's on the cable now, without asking the iPhones anything: { "service": bool,
        "connected": [{ "udid", "attach" }] }. The app asks every second while Back up my iPhone
        is open, and searches (list_devices) when the answer changes, so an iPhone shows up by
        itself once it's plugged in, or unlocked where it only appears then.

        `attach` is usbmuxd's number for this time it was plugged in: one unplugged and plugged
        back in between two looks has a new one. `service` is False when usbmuxd can't be reached
        or doesn't answer; list_devices then says why. Never raises, and doesn't start Apple's
        service on Windows: list_devices does. On Linux it's True with nothing connected when
        usbmuxd has stopped because no iPhone is plugged in (_usbmuxd_idle).
        """
        try:
            from pymobiledevice3.exceptions import ConnectionFailedToUsbmuxdError
            from pymobiledevice3.usbmux import list_devices

            async def _list():
                return await asyncio.wait_for(list_devices(), _CONNECTED_TIMEOUT_S)

            devs = _run_bounded(_list, _CONNECTED_TIMEOUT_S + 1)
        except Exception as e:
            idle = isinstance(e, ConnectionFailedToUsbmuxdError) and _usbmuxd_idle()
            return {"service": idle, "connected": []}
        return {"service": True, "connected": [
            {"udid": dev.serial, "attach": getattr(dev, "devid", 0)} for dev in devs if not _on_wifi(dev)
        ]}

    def pair_device(self, udid: str) -> dict:
        """
        Ask the iPhone to trust this computer, without waiting for the answer. Returns
        { "state": "trusted" | "waiting" | "locked" | "denied" | "not_answering" }: "waiting"
        while it shows "Trust This Computer?", "locked" while it's locked or asking for the
        passcode. The app calls this every couple of seconds until it gets "trusted" or
        "denied"; every call sends the same request, so the iPhone asks once.

        "not_answering" comes with a `message` saying what to do: the iPhone answered the search
        but then missed a step's time limit (_ANSWER_TIMEOUT_S, or _PAIR_TIMEOUT_S for the whole
        call). Without them it held the engine, and everything else the app asked for, as long
        as it stayed quiet, and the app asked again every 2 seconds, as in OE-37.
        """
        from pymobiledevice3.lockdown import create_using_usbmux
        from pymobiledevice3.exceptions import (
            ConnectionFailedToUsbmuxdError,
            PairingDialogResponsePendingError,
            PasswordRequiredError,
            UserDeniedPairingError,
        )

        def answer(step):
            return asyncio.wait_for(step, _ANSWER_TIMEOUT_S)

        async def _pair() -> str:
            try:
                lockdown = await answer(create_using_usbmux(serial=udid, autopair=False))
            except ConnectionFailedToUsbmuxdError:
                raise _device_service_error() from None
            except asyncio.TimeoutError:
                _dev_log(f"pair_device {udid}: no answer to the handshake within {_ANSWER_TIMEOUT_S}s")
                return "not_answering"
            try:
                if lockdown.paired:
                    self._pair_requests.pop(udid, None)
                    return "trusted"
                request = self._pair_requests.get(udid)
                if request is None:
                    request = self._pair_requests[udid] = await answer(_new_pair_request(lockdown))
                    _dev_log(f"pair_device {udid}: new pair request")
                try:
                    # timeout=0: send it once and report back rather than wait for the user.
                    response = await answer(lockdown._request_pair(request["options"], timeout=0))
                except PairingDialogResponsePendingError:
                    return "waiting"
                except PasswordRequiredError:
                    return "locked"
                except UserDeniedPairingError:
                    self._pair_requests.pop(udid, None)
                    return "denied"
                record = {**request["options"]["PairRecord"], "HostPrivateKey": request["host_key"]}
                if response.get("EscrowBag") is not None:
                    record["EscrowBag"] = response["EscrowBag"]
                lockdown.pair_record = record
                await answer(lockdown.save_pair_record())
                self._pair_requests.pop(udid, None)
                if not await answer(lockdown.validate_pairing()):
                    raise RuntimeError(
                        "Your iPhone trusted this computer but then wouldn't connect. Unplug it, "
                        "plug it back in, then try again."
                    )
                return "trusted"
            except asyncio.TimeoutError:
                # Keep the request: it may be the one "Trust This Computer?" is showing for.
                _dev_log(f"pair_device {udid}: no answer within {_ANSWER_TIMEOUT_S}s")
                return "not_answering"
            finally:
                await _close_connection(lockdown, udid)

        try:
            state = _run_bounded(_pair, _PAIR_TIMEOUT_S)
        except (TimeoutError, asyncio.TimeoutError) as e:
            _dev_log(f"pair_device {udid}: gave up (at most {_PAIR_TIMEOUT_S}s): {e}")
            state = "not_answering"
        _dev_log(f"pair_device {udid}: {state}")
        if state == "not_answering":
            return {"state": state, "message": _not_answering_message()}
        return {"state": state}

    def install_device_support(self) -> dict:
        """
        Windows: install Apple Devices from the Microsoft Store with winget and start it,
        so the user never has to leave OpenExtract. Returns { "installed": True } once
        Apple's usbmuxd answers; raises with what to do instead if it still can't after
        several tries (_INSTALL_PAUSES_S), which are only in the log.
        """
        if sys.platform != "win32":
            raise RuntimeError("Only Windows needs Apple Devices.")
        deadline = time.monotonic() + _INSTALL_BUDGET_S
        status, outcome = "missing", ""
        for attempt, pause in enumerate(_INSTALL_PAUSES_S, 1):
            if pause:
                if time.monotonic() + pause + _START_ALLOWANCE_S > deadline:
                    break
                time.sleep(pause)
            # Looked for first: the Store can finish an install that winget gave up on.
            status, again = _start_apple_devices(), True
            if status == "missing":
                left = deadline - time.monotonic() - _START_ALLOWANCE_S
                outcome, again = _winget_install(max(30, min(_WINGET_TIMEOUT_S, left)))
                status = _start_apple_devices() if outcome != _NO_WINGET else "missing"
            if status == "running":
                _dev_log(f"Apple Devices is running (try {attempt})")
                return {"installed": True}
            _dev_log(f"Apple Devices: {status} after try {attempt} ({outcome or 'already installed'})")
            if status == "missing" and not again:
                break
        if status == "failed":
            raise RuntimeError(_APPLE_DEVICES_DID_NOT_START)
        if outcome == _NO_WINGET:
            raise RuntimeError(
                "OpenExtract couldn't install Apple Devices because this PC doesn't have the "
                "Windows Package Manager (winget). Get Apple Devices from the Microsoft Store "
                "instead. OpenExtract carries on by itself once it's installed."
            )
        raise RuntimeError(
            f"Apple Devices couldn't be installed ({outcome}). Get it from the Microsoft "
            "Store instead. OpenExtract carries on by itself once it's installed."
        )

    def start_backup(
        self,
        udid: str,
        output_dir: str,
        encrypted: bool,
        password: Optional[str],
        notify: Callable[..., None],
    ) -> dict:
        """
        Back up the device identified by *udid*.

        A backup of this iPhone already in *output_dir* is never written to, renamed or deleted here:
        the new one gets a folder of its own beside it (backup_beside.py). When the newest of them
        finished, the new one starts as a copy of it and the iPhone sends only what changed
        (backup_incremental.py).

        :param udid:        Device UDID (from list_devices).
        :param output_dir:  Destination directory; created if it does not exist.
        :param encrypted:   Whether to request an encrypted backup.
        :param password:    Encryption password (required when encrypted=True).
        :param notify:      Progress callback: notify(phase, percent, files_done, files_total,
                            bytes_done=<bytes received so far>).
                            Called repeatedly during the backup.  Safe to call from
                            the same thread — this method is synchronous.
        :returns:           { "success": True, "backup_path": <resolved dir>,
                              "existing_password": <bool> }. existing_password is True when
                            the iPhone already had a backup password, so the backup is
                            encrypted with that one, not with *password* (OE-68).
                            "earlier_backup": <dir> is added when there was already a
                            backup there, which is kept. "incremental_from": <dir> is added
                            when the backup started from that one, with "shares_files":
                            whether the two share the files that didn't change (hard links).
        """
        destination = backup_beside.Destination(output_dir, log=_dev_log)
        try:
            return self._back_up(udid, output_dir, encrypted, password, notify, destination)
        except Exception as e:
            if not destination.beside:
                raise
            raise RuntimeError(_saying_earlier_is_unchanged(str(e))) from (e.__cause__ or e)
        finally:
            destination.close()

    def _back_up(
        self,
        udid: str,
        output_dir: str,
        encrypted: bool,
        password: Optional[str],
        notify: Callable[..., None],
        destination: backup_beside.Destination,
    ) -> dict:
        try:
            from pymobiledevice3.lockdown import create_using_usbmux
            from pymobiledevice3.services.mobilebackup2 import Mobilebackup2Service
            from pymobiledevice3.exceptions import (
                ConnectionFailedToUsbmuxdError,
                ConnectionTerminatedError,
                NotEnoughDiskSpaceError,
                PasswordRequiredError,
            )
        except ImportError as e:
            raise _device_code_import_error(e) from e

        os.makedirs(output_dir, exist_ok=True)

        # high-water mark shared by ALL notification paths so the bar never moves
        # backwards (a retry after the backup lock was busy starts over at 0).
        last_pct = [0]
        last_phase = ["negotiating"]
        received = _ReceivedBytes(output_dir)
        # Set once the device reports any progress.  Until then it is preparing or
        # waiting for its passcode, and the bar stays at 0 in the "waiting" phase,
        # or "passcode" once it has asked for it.
        transferring = False
        passcode_asked = False
        # The passcode prompt closed (entered): the iPhone is getting ready to send files.
        passcode_entered = False
        # The setup steps (_SETUP_STEPS) the iPhone has asked for before its first file, in order.
        setup_steps: list[str] = []
        # Bytes in use on the iPhone, so a disk-full error can say how much room
        # the backup needs.  0 when the device didn't report it.
        phone_used_bytes = 0
        # The latest try's marker (backup_status.BackupTry), once the backup request is sent.
        backup_attempt: list = [None]
        # Whether the iPhone already had a backup password when this backup started (OE-68).
        # Read once: a retry after the backup lock was busy would find the one this backup set.
        existing_password: list = [None]
        # The last backup the try started from (backup_incremental.Seeded), or None for a full one.
        seeded: list = [None]
        # The iPhone's names for the files it couldn't send in the last try (MBErrorDomain/104).
        unsent: list = []
        # Repeated files stored once in the latest try (backup_dedupe.Repeats), or None.
        repeats: list = [None]
        # Free space to tell the device on the second try after it asked for more room than it
        # holds (_room_to_try_anyway), or None to tell it the truth.
        told_free: list = [None]

        def _tracked_notify(phase: str, pct: int, fd: int, ft: int) -> None:
            """Emit a progress notification, enforcing monotone progress."""
            pct = max(last_pct[0], pct)
            last_pct[0] = pct
            last_phase[0] = phase
            if setup_steps and phase in ("waiting", "passcode", "preparing"):
                notify(phase, pct, fd, ft, bytes_done=received.update(), steps=list(setup_steps))
            else:
                notify(phase, pct, fd, ft, bytes_done=received.update())

        async def _report_bytes() -> None:
            """Sends the bytes copied so far between the device's own progress reports."""
            while True:
                await asyncio.sleep(_BYTES_REPORT_INTERVAL_S)
                before = received.total
                if received.update() != before:
                    _tracked_notify(last_phase[0], last_pct[0], 0, 0)

        def _progress_cb(device_pct) -> None:
            """
            Translate the device's progress into our percent.

            pymobiledevice3 passes the figure iOS sends with each batch of files:
            how much of the backup is done, as a percentage from 0 to 100 (its own
            CLI feeds it straight into a 100-step bar).  A value under 1.0 is an
            early percentage, not a fraction; reading it as one sent the bar to
            ~90% during the first 1% and held it there for most of the backup.

            The bar shows that figure as it is, and 100 waits until the backup
            has actually finished.
            """
            nonlocal transferring
            try:
                device_pct = min(100.0, max(0.0, float(device_pct)))
            except (TypeError, ValueError):
                return
            transferring = transferring or device_pct > 0
            if not transferring:
                phase = "preparing" if passcode_entered else "passcode" if passcode_asked else "waiting"
            elif device_pct >= 100:
                phase = "finalizing"  # the device is moving the received files into place
            else:
                phase = "backing_up"
            _tracked_notify(phase, min(99, int(device_pct)), 0, 0)

        async def _run_backup():
            nonlocal phone_used_bytes
            _tracked_notify("negotiating", 0, 0, 0)

            # Open the lockdown channel to the device (async in pymobiledevice3 v4+).
            # Catch trust/pairing errors early and surface them with a clear message.
            try:
                # autopair=False: pairing here would make a new Trust prompt and wait on it
                # with no word to the user. The app pairs first (pair_device). Over the cable
                # only, even if usbmuxd also lists the iPhone over Wi-Fi (_on_wifi).
                lockdown = await create_using_usbmux(serial=udid, autopair=False, connection_type="USB")
            except ConnectionFailedToUsbmuxdError:
                # Apple's service stopped after the device list was shown.
                raise _device_service_error() from None
            except Exception as e:
                err_type = type(e).__name__
                if "PairingDialogResponsePending" in err_type:
                    raise RuntimeError(
                        "TRUST_REQUIRED: Your iPhone is showing a 'Trust This Computer?' "
                        "prompt. Tap Trust on your device and enter your passcode, "
                        "then click Retry."
                    ) from None
                if "NotTrusted" in err_type or "UserDeniedPairing" in err_type:
                    raise RuntimeError(
                        "TRUST_REQUIRED: Your iPhone did not trust this computer. "
                        "Disconnect and reconnect your iPhone, then tap Trust "
                        "when prompted."
                    ) from None
                raise
            if not lockdown.paired:
                await _close_connection(lockdown, udid)
                raise RuntimeError(
                    "TRUST_REQUIRED: Your iPhone doesn't trust this computer yet. Unlock it, tap "
                    "Trust when it asks, and enter your passcode."
                )

            _dev_log(f"the device: {getattr(lockdown, 'product_type', None)} "
                     f"iOS {getattr(lockdown, 'product_version', None)}")
            try:
                usage = await lockdown.get_value("com.apple.disk_usage")
                _dev_log(backup_room_log.device_storage(usage))
                phone_used_bytes = usage["TotalDataCapacity"] - usage["TotalDataAvailable"]
            except Exception as e:
                _dev_log(f"couldn't read the iPhone's disk usage: {e!r}")

            # From here the iPhone may ask for its passcode: to turn on encryption,
            # and again once the backup request reaches it.  Nothing is copied
            # until it's entered.
            _tracked_notify("waiting", 0, 0, 0)

            # Both steps below write into the folder they're given, and an earlier backup mustn't
            # be it: backup() empties its Manifest.plist, and turning encryption on has the
            # iPhone read that file and can have it rewritten.
            backup_root = destination.prepare(lockdown.udid or udid)
            received.writing_to(backup_root)

            if encrypted:
                already = await self._configure_encryption_async(lockdown, password or "", backup_root)
            else:
                # The iPhone encrypts every backup once it has a backup password, asked or not.
                try:
                    already = await _will_encrypt(lockdown)
                except Exception as e:
                    _dev_log(f"couldn't read whether the iPhone encrypts its backups: {e!r}")
                    already = False
            if existing_password[0] is None:
                existing_password[0] = already

            # Start from the last backup here, so the iPhone sends only what changed
            # (backup_incremental.py). Not when this backup turned encryption on: the last one
            # wasn't encrypted, and the iPhone would send everything anyway.
            seeded[0] = None
            device_id = lockdown.udid or udid
            if destination.beside and not (encrypted and not already):
                # In a thread: linking a big backup's files can take a while, copying them longer.
                seeded[0] = await asyncio.to_thread(
                    self._start_from_last_backup, output_dir, device_id, destination.folder, already,
                    lambda done, total: _tracked_notify("reusing", 0, done, total))
                if last_phase[0] == "reusing":
                    _tracked_notify("waiting", 0, 0, 0)

            def _on_passcode_prompt() -> None:
                nonlocal passcode_asked
                _dev_log("the iPhone is asking for its passcode to allow the backup")
                passcode_asked = True
                if not transferring:
                    _tracked_notify("passcode", last_pct[0], 0, 0)

            def _on_passcode_dismissed() -> None:
                nonlocal passcode_entered
                if not passcode_asked:
                    return
                _dev_log("the iPhone's passcode prompt closed; it's getting the backup ready")
                passcode_entered = True
                if not transferring:
                    _tracked_notify("preparing", last_pct[0], 0, 0)

            # Marks the folder (pymobiledevice3 writes to <backup_root>/<udid>) as holding a
            # backup that started, until the iPhone reports success (backup_status.py).
            attempt = backup_attempt[0] = backup_status.BackupTry(
                os.path.join(backup_root, lockdown.udid or udid), log=_dev_log).start()
            mb2_logger = logging.getLogger("pymobiledevice3.services.mobilebackup2")
            def _on_setup_step(step: str) -> None:
                if transferring or step in setup_steps:
                    return
                setup_steps.append(step)
                _dev_log(f"the iPhone is getting ready: {step}")
                if last_phase[0] in ("waiting", "passcode", "preparing"):
                    _tracked_notify(last_phase[0], last_pct[0], 0, 0)

            passcode_watcher = _BackupPasscodeWatcher(_on_passcode_prompt, _on_passcode_dismissed)
            mb2_logger.addHandler(passcode_watcher)
            # The prompt closing is logged at info, below the usual warning level. Nothing in the
            # engine configures logging, so Python's last-resort handler still prints warnings only.
            mb2_level = mb2_logger.level
            if mb2_logger.getEffectiveLevel() > logging.INFO:
                mb2_logger.setLevel(logging.INFO)
            bytes_reporter = asyncio.create_task(_report_bytes())
            # pymobiledevice3 reports each file the iPhone couldn't send (the reason for
            # MBErrorDomain/104) only as a warning, which nothing showed: log them.
            with warnings.catch_warnings(record=True) as backup_warnings:
                warnings.simplefilter("always")
                try:
                    service = Mobilebackup2Service(lockdown)
                    _cope_with_snapshot_in_use(service, lockdown.udid)
                    _report_setup_steps(service, _on_setup_step)
                    if seeded[0] is not None:
                        _keep_last_backup_apart(service)
                    # Each file gets its own key in an encrypted backup, so copies never match.
                    repeats[0] = None
                    links = backup_dedupe.links_work(backup_root)
                    if not (encrypted or already) and links:
                        repeats[0] = backup_dedupe.Repeats(log=_dev_log)
                        _store_repeats_once(service, repeats[0], guarded=seeded[0] is not None)
                    _dev_log(backup_room_log.drive(backup_root, links))
                    _dev_log(f"this backup: encrypted={'yes' if (encrypted or already) else 'no'} "
                             f"repeats stored once={'yes' if repeats[0] is not None else 'no'} "
                             f"from the last backup={'yes' if seeded[0] is not None else 'no'} "
                             f"told free={told_free[0]}")
                    if told_free[0] is not None:
                        _answer_free_space(service, told_free[0])
                    async with service as mb2:
                        await mb2.backup(
                            # A seeded folder holds the last backup, which the iPhone builds on.
                            full=seeded[0] is None,
                            backup_directory=backup_root,
                            progress_callback=_progress_cb,
                            filter_callback=received.file_started,
                        )
                    # Returning means the iPhone's final answer was success (ErrorCode 0).
                    _remove_leftover_snapshot(attempt.backup_dir)
                    attempt.finished()
                except BaseException:
                    attempt.failed()
                    raise
                finally:
                    bytes_reporter.cancel()
                    if repeats[0] is not None and repeats[0].linked:
                        _dev_log(f"during the backup: {repeats[0].summary()}")
                    mb2_logger.removeHandler(passcode_watcher)
                    mb2_logger.setLevel(mb2_level)
                    unsent[:] = _unsent_files(backup_warnings)
                    for w in backup_warnings[:_MAX_LOGGED_WARNINGS]:
                        _dev_log(f"during the backup: {w.category.__name__}: {w.message}")
                    if len(backup_warnings) > _MAX_LOGGED_WARNINGS:
                        _dev_log(f"during the backup: {len(backup_warnings) - _MAX_LOGGED_WARNINGS} more warnings")

            _tracked_notify("finalizing", 100, 0, 0)

        def _run_once():
            try:
                asyncio.run(_run_backup())
            except asyncio.CancelledError as e:
                # A connection that was given up on, not an Exception (_close_connection): handled
                # below as any other that ended partway.
                raise ConnectionTerminatedError() from e

        def _run_with_lock_retry():
            try:
                _run_once()
            except Exception as e:
                if not _is_backup_lock_error(e):
                    raise
                _dev_log(f"backup lock held by another process (error 208), retrying in "
                         f"{_BACKUP_LOCK_RETRY_DELAY_S}s: {e}")
                time.sleep(_BACKUP_LOCK_RETRY_DELAY_S)
                _run_once()

        def _run_with_room_retry():
            free_before = _free_bytes(destination.root)
            try:
                _run_with_room_retry_once()
            finally:
                _dev_log(f"room used: {received.update()} bytes received; drive free before="
                         f"{free_before} after={_free_bytes(destination.root)}")

        def _run_with_room_retry_once():
            try:
                _run_with_lock_retry()
            except NotEnoughDiskSpaceError as e:
                # Only when repeated files can be stored once: otherwise they'd fill the drive.
                told = None
                if told_free[0] is not None:
                    _dev_log("no second try: this was already the second try")
                elif repeats[0] is None or not repeats[0].enabled:
                    _dev_log("no second try: repeated files can't be stored once here "
                             "(an encrypted backup, or a drive without hard links)")
                else:
                    told = _room_to_try_anyway(e, destination.root, phone_used_bytes)
                if told is None:
                    raise
                _dev_log(f"the device asked for more room than it holds ({e}); phone_used="
                         f"{phone_used_bytes}: trying again, telling it {told} bytes free and "
                         "storing repeated files once")
                told_free[0] = told
                _run_with_lock_retry()

        started_at = time.time()
        try:
            _run_with_room_retry()
        except PasswordRequiredError as e:
            # Raised by lockdown StartService when the device is locked.
            raise RuntimeError(
                "PASSCODE_REQUIRED: Your iPhone is locked. Unlock it with your "
                "passcode, keep it unlocked while the backup starts, then click Retry."
            ) from e
        except NotEnoughDiskSpaceError as e:
            if _IPHONE_FULL_RE.search(str(e)):
                _dev_log(f"the iPhone has no room for its backup snapshot: {e}")
                raise RuntimeError(_IPHONE_FULL) from e
            # The device compares its backup size against the free space we report
            # and refuses when it won't fit. pymobiledevice3 11.x says how many bytes
            # it needed and how many we reported (on macOS that figure counts
            # purgeable space, like Finder); older releases raise with an empty
            # message, which the UI would show as "Unknown error", after reporting
            # plain statvfs free space, which is what disk_usage returns.
            needed_bytes, free_bytes = _disk_space_from_error(e)
            if free_bytes is None:
                free_bytes = _free_bytes(destination.root)
            _dev_log(f"not enough disk space: {e} | needed={needed_bytes} free={free_bytes} "
                     f"phone_used={phone_used_bytes} output_dir={output_dir!r}")
            raise RuntimeError(_disk_full_message(free_bytes, needed_bytes, phone_used_bytes)) from e
        except ConnectionTerminatedError as e:
            # Unplugging the iPhone ends here too, and is neither of the cases below.
            if not _device_connected(udid):
                raise RuntimeError(_DEVICE_DISCONNECTED) from e
            # iOS may close the backup channel right after the last step instead of sending
            # its final answer. The device sends Manifest.db near the end, so one written
            # during this run, with Snapshot removed and nothing else left half done, means
            # it finished. (pymobiledevice3 writes Info.plist first, and a folder used
            # before has an older Manifest.db.)
            attempt = backup_attempt[0]
            # Beside an earlier backup, only the try's own folder can say it finished.
            actual = (attempt.backup_dir if attempt is not None and destination.beside
                      else self._resolve_backup_path(output_dir, udid))
            copied = received.update()
            # A try that started from the last backup has its Manifest.db from the start.
            own_index = seeded[0] is None or not seeded[0].index_unchanged(actual)
            if attempt is not None and own_index and backup_status.finished_since(actual, started_at):
                attempt.finished()
                _tracked_notify("finalizing", 100, 0, 0)
            elif transferring or copied > 0:
                _dev_log(f"connection dropped partway: {copied} bytes received, last device "
                         f"progress {last_pct[0]}%: {e!r}")
                raise RuntimeError(_CONNECTION_DROPPED.format(copied=_copied_so_far(copied))) from e
            elif encrypted or passcode_asked:
                # The iPhone asked for its passcode and ended the backup before copying
                # anything: it wasn't entered in time. Not a Trust or cable problem.
                raise RuntimeError(
                    "PASSCODE_REQUIRED: Your iPhone is prompting for your passcode "
                    "to allow the backup. Check your iPhone screen, enter your "
                    "passcode when prompted, then click Retry."
                ) from e
            else:
                raise RuntimeError(
                    "The connection to your iPhone was terminated unexpectedly. "
                    "Make sure you have tapped 'Trust' on the device when prompted, "
                    "and that the cable is securely connected. Then try again."
                ) from e
        except Exception as e:
            if not _device_connected(udid):
                raise RuntimeError(_DEVICE_DISCONNECTED) from e
            # Still locked after the retry: a step for the user, not pymobiledevice3's
            # "please report it" text.
            if _is_backup_lock_error(e):
                raise RuntimeError(
                    "PASSCODE_REQUIRED: Your iPhone was locked when the backup started. Unlock it, "
                    "enter your passcode when it asks, keep it unlocked, then click Retry."
                ) from e
            if _is_disk_full(e):
                # The drive filled up while files arrived ("[Errno 28] No space left on
                # device"): the iPhone's own free-space check passed, so the error came from
                # writing, not from the iPhone's refusal (MBErrorDomain/105) handled above.
                free_bytes = _free_bytes(destination.root)
                _dev_log(f"disk full while writing: {e!r} free={free_bytes} phone_used={phone_used_bytes}")
                raise RuntimeError(_disk_full_message(free_bytes, None, phone_used_bytes)) from e
            message = _backup_error_message(e, destination.root)
            if message is None:
                raise
            if message == _FILES_NOT_SENT:
                message = _files_not_sent_message(unsent)
            _dev_log(f"backup failed: {e!r}")
            raise RuntimeError(message) from e
        attempt = backup_attempt[0]
        if seeded[0] is not None and attempt is not None and seeded[0].index_unchanged(attempt.backup_dir):
            # The iPhone said it had finished without sending its new list of files.
            _dev_log("the iPhone reported success but never sent its new Manifest.db")
            raise RuntimeError(backup_beside.NOT_WHOLE)
        actual_backup_path = (destination.finish() if destination.beside
                              else self._resolve_backup_path(output_dir, udid))
        _dev_log(f"backup complete. output_dir={output_dir!r} resolved={actual_backup_path!r}")
        result = {"success": True, "backup_path": actual_backup_path,
                  "existing_password": bool(existing_password[0])}
        if destination.beside:
            result["earlier_backup"] = destination.earlier
        if seeded[0] is not None:
            # The two share the files that didn't change, unless they had to be copied.
            result["incremental_from"] = seeded[0].source
            result["shares_files"] = seeded[0].copied == 0
            result["earlier_backup"] = seeded[0].source
        return result

    def _start_from_last_backup(self, output_dir: str, udid: str, target: str, phone_encrypts: bool,
                                on_progress: Callable[[int, int], None]):
        """
        Seeds target with the last backup of this iPhone in output_dir (backup_incremental.py), or
        returns None for a full backup: there's none that finished, it's encrypted when the
        iPhone's backups aren't or the other way round, or this pymobiledevice3 can't be relied on
        to keep it apart.
        """
        source = backup_incremental.last_backup(output_dir, udid)
        if not source:
            _dev_log("no finished backup of this iPhone here to start from: making a full backup")
            return None
        if backup_incremental.is_encrypted(source) is not phone_encrypts:
            _dev_log(f"the last backup's encryption differs from the iPhone's ({phone_encrypts}): "
                     f"making a full backup")
            return None
        if not _can_start_from_last_backup():
            _dev_log("pymobiledevice3's DeviceLink isn't as expected: making a full backup")
            return None
        on_progress(0, 0)
        return backup_incremental.seed(source, target, log=_dev_log, on_progress=on_progress)

    # ── Internal helpers ──────────────────────────────────────────────────────

    def _resolve_backup_path(self, output_dir: str, udid: str) -> str:
        """
        Return the actual directory that contains the backup files (Manifest.db).

        pymobiledevice3 may write backup files directly into *output_dir* or into
        a UDID-named subdirectory — behaviour varies by iOS version and
        pymobiledevice3 release.  When multiple candidates exist (e.g. the user
        reuses a folder for successive backups) we pick the most recently modified
        Manifest.db so we always open the freshly-created backup.
        """
        _dev_log(f"[_resolve_backup_path] output_dir={output_dir!r} udid={udid!r}")

        # Case 1: well-known UDID subfolder variants (with/without dashes). Looked for first:
        # when the folder chosen is itself an older backup, this is the one just made.
        for candidate_name in [udid, udid.replace("-", "")]:
            candidate = os.path.join(output_dir, candidate_name)
            if os.path.isdir(candidate) and os.path.exists(
                os.path.join(candidate, "Manifest.db")
            ):
                _dev_log(f"[_resolve_backup_path] case 1 match (UDID subdir): {candidate!r}")
                return candidate

        # Case 2: files written directly into output_dir
        if os.path.exists(os.path.join(output_dir, "Manifest.db")):
            _dev_log(f"[_resolve_backup_path] case 2 match (direct): {output_dir!r}")
            return output_dir

        # Case 3: scan one level deep; prefer the most recently modified Manifest.db
        # so that a freshly-created backup is chosen over stale ones.
        try:
            best_mtime = -1.0
            best_path = None
            subdirs_found = []
            for entry in os.scandir(output_dir):
                if not entry.is_dir():
                    continue
                manifest = os.path.join(entry.path, "Manifest.db")
                if os.path.exists(manifest):
                    mtime = os.path.getmtime(manifest)
                    subdirs_found.append((entry.name, mtime))
                    if mtime > best_mtime:
                        best_mtime = mtime
                        best_path = entry.path
            _dev_log(
                f"[_resolve_backup_path] case 3 scan: found {len(subdirs_found)} "
                f"candidate(s): {subdirs_found!r}  best={best_path!r}"
            )
            if best_path:
                return best_path
        except Exception as exc:
            _dev_log(f"[_resolve_backup_path] case 3 scan error: {exc}")

        # Fallback: return output_dir unchanged (open_backup will surface any error)
        _dev_log(f"[_resolve_backup_path] fallback → {output_dir!r}")
        return output_dir

    async def _configure_encryption_async(
        self, lockdown, password: str, backup_directory: str
    ) -> bool:
        """
        Enable encrypted backups on the device if not already active. Returns True when they
        already were: the iPhone then keeps its existing backup password and *password* isn't
        used (OE-68), so the app must ask for the old one to open the backup.

        If encryption is already enabled we skip change_password entirely —
        calling it would open a second MobileBackup2 connection, causing iOS
        to show an extra passcode prompt before the backup even starts.
        Changing the password would also need the old one.

        Raises RuntimeError with a PASSCODE_REQUIRED prefix if iOS terminates
        the connection while waiting for the user to enter their passcode.
        """
        from pymobiledevice3.services.mobilebackup2 import Mobilebackup2Service
        from pymobiledevice3.exceptions import ConnectionTerminatedError, PasswordRequiredError

        # Check whether backup encryption is already configured on the device.
        # If it is, the backup will use the stored password and no password
        # change (or extra passcode prompt) is needed.
        already_encrypted = await _will_encrypt(lockdown)
        print(f"[encryption] WillEncrypt={already_encrypted}", file=sys.stderr, flush=True)
        if already_encrypted:
            print("[encryption] already enabled, skipping change_password", file=sys.stderr, flush=True)
            return True

        # Every backup try leaves an empty Manifest.plist until it finishes (pymobiledevice3
        # writes one first). Turning encryption on makes the iPhone read it, and an empty one fails
        # with MBErrorDomain/205 "Error reading backup manifest properties" (OE-6). An empty one
        # holds nothing, and the backup itself deletes it anyway.
        manifest_plist = os.path.join(backup_directory, lockdown.udid or "", "Manifest.plist")
        try:
            if lockdown.udid and os.path.getsize(manifest_plist) == 0:
                os.remove(manifest_plist)
                _dev_log(f"removed the empty Manifest.plist an earlier try left: {manifest_plist!r}")
        except OSError:
            pass

        try:
            print(f"[encryption] calling change_password (backup_directory={backup_directory})", file=sys.stderr, flush=True)
            async with Mobilebackup2Service(lockdown) as mb2:
                await mb2.change_password(
                    backup_directory=backup_directory,
                    old="",
                    new=password,
                )
            print("[encryption] change_password succeeded", file=sys.stderr, flush=True)
        except (ConnectionTerminatedError, PasswordRequiredError):
            # iOS terminated the connection while waiting for the user to enter
            # their passcode on the device to authorise enabling encryption,
            # or refused to start the backup service because the device is locked.
            raise RuntimeError(
                "PASSCODE_REQUIRED: Your iPhone is prompting for your passcode "
                "to allow the backup. Check your iPhone screen, enter your "
                "passcode when prompted, then click Retry."
            )
        except Exception as e:
            print(f"[encryption] change_password failed: {type(e).__name__}: {e}", file=sys.stderr, flush=True)
            raise

        # Verify encryption was actually enabled
        will_encrypt_now = await _will_encrypt(lockdown)
        print(f"[encryption] post-change WillEncrypt={will_encrypt_now}", file=sys.stderr, flush=True)
        if not will_encrypt_now:
            print("[encryption] WARNING: WillEncrypt still False after change_password", file=sys.stderr, flush=True)
        return False
