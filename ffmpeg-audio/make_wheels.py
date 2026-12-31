"""
Packs what build.sh built into three wheels, one a system: openextract-ffmpeg-audio.

    python make_wheels.py <build.sh's folder> <folder for the wheels>

It prints the lines for python/requirements.txt, with each wheel's checksum. README.md has the
steps around it. The same program always gives the same wheel, byte for byte.
"""

import base64
import hashlib
import sys
import zipfile
from pathlib import Path

VERSION = "9.1"  # FFmpeg's; a second build of the same FFmpeg is 9.1.post1
NAME = "openextract_ffmpeg_audio"
RELEASE = f"https://github.com/charleswest775/openextract/releases/download/ffmpeg-audio-{VERSION}"
SYSTEMS = {
    "mac-arm64": ("macosx_11_0_arm64", "ffmpeg-audio", "sys_platform == 'darwin' and platform_machine == 'arm64'"),
    "win-x64": ("win_amd64", "ffmpeg-audio.exe", "sys_platform == 'win32' and platform_machine == 'AMD64'"),
    "linux-x64": ("manylinux_2_35_x86_64", "ffmpeg-audio", "sys_platform == 'linux' and platform_machine == 'x86_64'"),
}
MODULE = '''"""An FFmpeg that only makes MP3s of voice recordings, for OpenExtract (LGPL 2.1 or later)."""

import os
import sys

PROGRAM = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                       "ffmpeg-audio.exe" if sys.platform == "win32" else "ffmpeg-audio")
'''
METADATA = f"""Metadata-Version: 2.4
Name: openextract-ffmpeg-audio
Version: {VERSION}
Summary: An FFmpeg that only makes MP3s of voice recordings, for OpenExtract
License-Expression: LGPL-2.1-or-later AND LGPL-2.0-or-later
License-File: COPYING.FFmpeg
License-File: COPYING.LAME
Project-URL: Source, {RELEASE.replace("/download/", "/tag/")}
Requires-Python: >=3.8

FFmpeg with LAME built in, unchanged, with only what OpenExtract uses switched on. How it is built is in
OpenExtract's repository, in ffmpeg-audio/, and the exact FFmpeg and LAME sources are beside this package.
"""


def wheel(built: Path, out: Path, system: str) -> Path:
    tag, program, _ = SYSTEMS[system]
    info = f"{NAME}-{VERSION}.dist-info"
    files = {
        f"{NAME}/__init__.py": MODULE.encode(),
        f"{NAME}/{program}": (built / system / program).read_bytes(),
        f"{info}/METADATA": METADATA.encode(),
        f"{info}/WHEEL": f"Wheel-Version: 1.0\nGenerator: make_wheels\nRoot-Is-Purelib: false\nTag: py3-none-{tag}\n".encode(),
        f"{info}/licenses/COPYING.FFmpeg": (built / "COPYING.FFmpeg").read_bytes(),
        f"{info}/licenses/COPYING.LAME": (built / "COPYING.LAME").read_bytes(),
    }
    record = "".join(f"{name},sha256={base64.urlsafe_b64encode(hashlib.sha256(data).digest()).decode().rstrip('=')},{len(data)}\n"
                     for name, data in files.items())
    files[f"{info}/RECORD"] = f"{record}{info}/RECORD,,\n".encode()
    path = out / f"{NAME}-{VERSION}-py3-none-{tag}.whl"
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for name, data in files.items():
            entry = zipfile.ZipInfo(name)  # dated 1980, so a wheel's bytes don't depend on when it's made
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.create_system = 3
            entry.external_attr = (0o100755 if name.endswith(program) else 0o100644) << 16
            z.writestr(entry, data)
    return path


def main(built: str, out: str) -> None:
    Path(out).mkdir(parents=True, exist_ok=True)
    for system, (_, _, marker) in SYSTEMS.items():
        path = wheel(Path(built), Path(out), system)
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        print(f"openextract-ffmpeg-audio @ {RELEASE}/{path.name}#sha256={digest} ; {marker}")


if __name__ == "__main__":
    main(*sys.argv[1:])
