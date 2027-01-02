"""
Saving a voicemail's recording: an MP3 that plays anywhere, and the iPhone's own file beside it.

An iPhone keeps voicemail as AMR, which no browser and few players open, so a saved
voicemail couldn't be played without special software (OE-385). Both saves that write
voicemail, the Voicemail screen's (voicemail.py) and a person's (person_export.py), put
each recording here:

  * ``<folder>/2024-03-01 14.05 Riley Sample.mp3``: the date first, so files sort by when
    each voicemail came in;
  * ``<originals>/2024-03-01 14.05 Riley Sample.amr``: the iPhone's file, byte for byte.

The original is always kept. A recording that can't be converted (a damaged file, or an
engine without the converter, as OpenExtract AI's build may be) is saved as the .amr alone, and
the save says so.

The converter is a small FFmpeg of our own (ffmpeg-audio/README.md), run once a recording.
"""

import os
import re
import subprocess
import sys
from dataclasses import dataclass
from typing import Optional

from local_dates import local_datetime
from save_names import SaveNames, copy_new, holds, same_file, write_new

ORIGINALS_FOLDER = "Original AMR"

# Voicemail is 8 kHz mono at about 13 kbit/s. 16 kHz is a rate every MP3 player takes
# (8 kHz is the rarely used MPEG 2.5), and 32 kbit/s keeps all there is to hear.
_MP3_RATE = 16_000
_MP3_BIT_RATE = 32_000
_LONGEST_CONVERSION_S = 60  # a 90-second voicemail takes a fraction of a second

_FILE_NAME_UNSAFE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_LONGEST_CALLER = 60


class NotConverted(Exception):
    """The recording couldn't be made into an MP3; the reason is for the log."""


def mp3_of(recording: bytes) -> bytes:
    """The recording as an MP3, or NotConverted. A damaged recording isn't cut short: it fails."""
    try:
        from openextract_ffmpeg_audio import PROGRAM
    except ImportError as e:
        raise NotConverted(f"no converter ({e})") from e
    try:
        # Through pipes: the sound never goes into a temp file. -write_xing 0: that header holds
        # the length, which is only known at the end, when a pipe can't go back to write it.
        done = subprocess.run(
            [PROGRAM, "-hide_banner", "-nostdin", "-v", "error", "-xerror", "-i", "pipe:0",
             "-ac", "1", "-ar", str(_MP3_RATE), "-b:a", str(_MP3_BIT_RATE), "-map_metadata", "-1",
             "-write_xing", "0", "-id3v2_version", "0", "-f", "mp3", "pipe:1"],
            input=recording, capture_output=True, timeout=_LONGEST_CONVERSION_S,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.SubprocessError) as e:
        raise NotConverted(type(e).__name__) from e
    if done.returncode:
        said = done.stderr.decode("utf-8", "replace").strip().splitlines()
        raise NotConverted(said[0][:200] if said else f"exit code {done.returncode}")
    if not done.stdout:
        raise NotConverted("no sound in it")
    return done.stdout


def recording_name(vm: dict, tz=None) -> str:
    """"2024-03-01 14.05 Riley Sample", in local time: a name that sorts by date and works everywhere.
    A spam or deleted one ends in "(spam)" or "(deleted)"."""
    dt = local_datetime(vm.get("date_received"), tz)
    when = dt.strftime("%Y-%m-%d %H.%M") if dt is not None else "Unknown date"
    caller = _FILE_NAME_UNSAFE.sub(" ", str(vm.get("contact_name") or vm.get("phone_number") or ""))
    caller = " ".join(caller.split())[:_LONGEST_CALLER].strip(" .")
    # Said in the name, as the files of every list are kept together
    folder = {"spam": " (spam)", "deleted": " (deleted)"}.get(vm.get("folder"), "")
    return f"{when} {caller or 'Unknown caller'}{folder}"


@dataclass
class SavedRecording:
    original: str          # the .amr's path
    mp3: Optional[str]     # the MP3's path, or None when it couldn't be converted
    new: bool              # whether anything was written: not when it was all there already

    @property
    def best(self) -> str:
        """The file to open: the MP3 when there is one."""
        return self.mp3 or self.original


class RecordingSaver:
    """Writes one save's recordings, never over a file that's there."""

    def __init__(self):
        self._names = SaveNames()

    def save(self, source: str, vm: dict, folder: str, originals: str, tz=None) -> SavedRecording:
        """Save the recording at ``source`` into ``folder`` (the MP3) and ``originals`` (the .amr).

        A recording already saved there isn't saved again. That goes by the original:
        a later version's converter may write the same sound as different bytes.
        An OSError is the caller's to judge (save_files.stops_save).
        """
        os.makedirs(originals, exist_ok=True)
        name = recording_name(vm, tz)
        original, there = self._names.place(originals, f"{name}.amr", lambda p: same_file(p, source))
        if not there:
            copy_new(source, original)
        # The same name as its original, "(2)" and all, unless another file has it
        stem = os.path.splitext(os.path.basename(original))[0]
        beside = os.path.join(folder, f"{stem}.mp3")
        if there and os.path.isfile(beside):
            return SavedRecording(original, beside, False)
        with open(source, "rb") as f:
            recording = f.read()
        try:
            mp3 = mp3_of(recording)
        except NotConverted as e:
            # Without the name: it holds who called, and this log goes into reports
            print(f"[voicemail] a recording was kept as AMR only: {e}", file=sys.stderr, flush=True)
            return SavedRecording(original, None, not there)
        os.makedirs(folder, exist_ok=True)
        path, _ = self._names.place(folder, f"{stem}.mp3", lambda p: holds(p, mp3))
        if not os.path.exists(path):
            write_new(path, mp3)
        return SavedRecording(original, path, True)
