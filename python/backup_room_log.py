"""
Log lines about room for a backup: the device's own storage figures and the drive's, so a report
from a backup that stops for room (OE-344) shows which numbers the device gave and what the drive
had. Only sizes and the drive's file system: no names of the device, the drive or its files.
"""

from __future__ import annotations

import ctypes
import os
import shutil
import subprocess
import sys
from typing import Optional

_MOUNT_TIMEOUT_S = 5


def _gb(size: float) -> str:
    return f"{size / 1e9:.1f} GB"


def device_storage(usage: object) -> str:
    """The device's com.apple.disk_usage answer, every number in it, and the used space worked
    out from it (TotalDataCapacity - TotalDataAvailable, what the room check uses). Never raises:
    a log line mustn't stop a backup."""
    try:
        return _device_storage(usage)
    except Exception as e:
        return f"the device's storage figures: couldn't be written out ({e!r})"


def _device_storage(usage: object) -> str:
    if not isinstance(usage, dict):
        return f"the device's storage figures: none ({type(usage).__name__})"
    numbers = {k: v for k, v in usage.items()
               if isinstance(v, (int, float)) and not isinstance(v, bool)}
    parts = [f"{k}={numbers[k]}" for k in sorted(numbers)]
    line = "the device's storage figures: " + (" ".join(parts) if parts else "no numbers")
    total, free = numbers.get("TotalDataCapacity"), numbers.get("TotalDataAvailable")
    if total is not None and free is not None:
        line += f" | used {_gb(total - free)} of {_gb(total)} for data"
    if "TotalDiskCapacity" in numbers:
        line += f" | disk {_gb(numbers['TotalDiskCapacity'])}"
    return line


def file_system(folder: str) -> Optional[str]:
    """The file system of the drive folder is on (NTFS, exFAT, apfs …), or None if unknown."""
    try:
        if sys.platform == "win32":
            return _windows_file_system(folder)
        return _mounted_file_system(folder)
    except Exception:
        return None


def _windows_file_system(folder: str) -> Optional[str]:
    root = os.path.splitdrive(os.path.abspath(folder))[0]
    if not root:
        return None
    root = root.rstrip("\\") + "\\"
    name = ctypes.create_unicode_buffer(64)
    ok = ctypes.windll.kernel32.GetVolumeInformationW(  # type: ignore[attr-defined]
        ctypes.c_wchar_p(root), None, 0, None, None, None, name, len(name))
    return (name.value or None) if ok else None


def _mounted_file_system(folder: str) -> Optional[str]:
    """From `mount`: macOS lines read "dev on /point (apfs, local, …)", Linux "dev on /point type
    ext4 (rw, …)". The longest mount point holding folder is its drive."""
    out = subprocess.run(["mount"], capture_output=True, text=True, timeout=_MOUNT_TIMEOUT_S).stdout
    path = os.path.realpath(folder)
    best, kind = "", None
    for line in out.splitlines():
        if " on " not in line:
            continue
        rest = line.split(" on ", 1)[1]
        if " type " in rest:
            point, _, tail = rest.partition(" type ")
            fs = tail.split(" ", 1)[0]
        elif " (" in rest:
            point, _, tail = rest.rpartition(" (")
            fs = tail.split(",", 1)[0].rstrip(")")
        else:
            continue
        inside = path == point or path.startswith(point.rstrip("/") + "/")
        if inside and len(point) > len(best):
            best, kind = point, fs.strip()
    return kind or None


def drive(folder: str, links: Optional[bool] = None) -> str:
    """The drive's size, free space and file system, and whether it can hard-link files. Never
    raises."""
    try:
        return _drive(folder, links)
    except Exception as e:
        return f"the backup drive: couldn't be described ({e!r})"


def _drive(folder: str, links: Optional[bool]) -> str:
    try:
        usage = shutil.disk_usage(folder)
        sizes = f"total={usage.total} free={usage.free} ({_gb(usage.free)} free of {_gb(usage.total)})"
    except OSError as e:
        sizes = f"size unknown ({e.__class__.__name__})"
    line = f"the backup drive: {sizes} file system={file_system(folder) or 'unknown'}"
    if links is not None:
        line += f" hard links={'yes' if links else 'no'}"
    return line
