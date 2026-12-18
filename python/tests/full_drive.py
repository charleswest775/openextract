"""
A drive that fills up part of the way through a save, for the tests of what every save does then.

FullDrive(monkeypatch, root, whole=n): the first ``n`` files written under
``root`` fit; the next is cut short part of the way in with ENOSPC (or another
error), as a real disk is, and from then on nothing more fits. It records what
the tests check:

  * ``filled``: the drive did fill, so the test reached the failure it means to;
  * ``cut``: the file cut short, by its file id, so a test can see it isn't
    left behind under any name (a file renamed keeps its id);
  * ``refused``: writes tried after the drive was full. A save that stops
    tries none; one that goes on (OE-329: 3,912 photos "couldn't be saved")
    tries one for every file after.

A file counts once something is written to it: opening one without writing
(claiming a name, checking a folder can be written in) takes no room. Copies go
through write() too, not the system's own file copy (fileno() is refused).
"""

import builtins
import errno
import io
import os


class FullDrive:
    def __init__(self, monkeypatch, root, whole=0, error=errno.ENOSPC, winerror=None):
        self.whole = whole
        self.error = error
        self.winerror = winerror
        self.started = 0
        self.filled = False
        self.cut = None
        self.refused = 0
        root = os.path.normcase(os.path.abspath(os.fspath(root)))
        real_open = builtins.open
        drive = self

        def open_(file, mode="r", *args, **kwargs):
            f = real_open(file, mode, *args, **kwargs)
            if isinstance(file, int) or not set(mode) & set("wxa+"):
                return f
            path = os.path.normcase(os.path.abspath(os.fsdecode(file)))
            if path != root and not path.startswith(root + os.sep):
                return f
            return _FileOnDrive(f, drive)

        monkeypatch.setattr(builtins, "open", open_)
        monkeypatch.setattr(io, "open", open_)

    def full(self) -> OSError:
        e = OSError(self.error, os.strerror(self.error))
        if self.winerror is not None:
            e.winerror = self.winerror
        return e

    def left_behind(self, root) -> list:
        """Files under ``root`` that are the one cut short, or a save's unfinished part."""
        found = []
        for folder, _dirs, files in os.walk(root):
            for name in files:
                path = os.path.join(folder, name)
                st = os.stat(path)
                if name.endswith(".partial") or (self.cut is not None and (st.st_dev, st.st_ino) == self.cut):
                    found.append(path)
        return found


class _FileOnDrive:
    def __init__(self, f, drive):
        self._f, self._drive = f, drive
        self._fits = None  # None until something is written: whether this file was one that fit

    def write(self, data):
        drive = self._drive
        if self._fits is None and not drive.filled:
            self._fits = drive.started < drive.whole
            drive.started += 1
            if not self._fits:
                # This is the file the drive fills up in: part of it is written, then no more
                drive.filled = True
                st = os.fstat(self._f.fileno())
                drive.cut = (st.st_dev, st.st_ino)
                size = len(data) if isinstance(data, str) else memoryview(data).nbytes
                self._f.write(data[:max(1, size // 2)])
                self._f.flush()
                raise drive.full()
        if drive.filled:
            drive.refused += 1
            raise drive.full()
        return self._f.write(data)

    def writelines(self, lines):
        for line in lines:
            self.write(line)

    def fileno(self):
        # So copies go through write(), not the system's own file copy
        raise io.UnsupportedOperation("fileno")

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self._f.close()

    def __iter__(self):
        return iter(self._f)

    def __getattr__(self, name):
        return getattr(self._f, name)
