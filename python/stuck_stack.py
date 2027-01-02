"""
Where the engine is when a call runs past the app's time limit (in-app report OE-354).

The engine works on one call at a time. When one never answers, the app stops
waiting for it after its limit (electron/sidecar.ts), then refuses every other
call ("still busy") until the engine is done, and nothing in the log said more
than which call it was. OE-354's was reading one conversation, in the
background, for hours.

The app sends its limit with each call ("time_limit_ms"). If the engine is still
on the call when that time is up, faulthandler writes where each thread is into
the engine log, which an in-app report includes (extractLogExcerpt in
electron/feedback.ts): file names, line numbers and function names, never
anything from the backup. faulthandler writes it from a thread of its own that
needs nothing from Python, so it's written even while a regular expression or a
database read holds everything else up.

A progress report starts the app's limit over (restartClock in sidecar.ts), so
it starts this one over too.
"""

import faulthandler
import os
import threading
import time

# faulthandler refuses some very large waits; no call's limit comes near this.
_MOST_SECONDS = 7 * 24 * 3600
# A progress report starts the wait over at most this often (and at most every
# tenth of the limit): saves can send hundreds a second, and each start is a thread.
_RESTART_SECONDS = 5.0


def _seconds(limit_ms):
    """Whole seconds for faulthandler (its "Timeout (0:05:00)!" then has no fraction), or None for no limit."""
    if isinstance(limit_ms, bool) or not isinstance(limit_ms, (int, float)) or not limit_ms > 0:
        return None
    return min(max(1, round(limit_ms / 1000)), _MOST_SECONDS)


class StackOnTimeout:
    """Writes the engine's stack into the log when a call is still going at the app's limit."""

    def __init__(self, log_path: str):
        self._log_path = log_path
        self._fd = None
        self._limit = None  # seconds, while a call with a limit is being worked on
        self._armed_at = 0.0
        # Progress can be sent from a backup's own threads.
        self._lock = threading.Lock()

    def start(self, limit_ms) -> None:
        """The engine starts on a call the app waits `limit_ms` for (None or nothing usable: no stack)."""
        with self._lock:
            self._limit = _seconds(limit_ms)
            if self._limit is not None:
                self._arm()

    def progress(self) -> None:
        """The call sent a progress report, so its time starts over."""
        with self._lock:
            if self._limit is None:
                return
            if time.monotonic() - self._armed_at < min(_RESTART_SECONDS, self._limit / 10):
                return
            self._arm()

    def stop(self) -> None:
        """The call has been answered."""
        with self._lock:
            if self._limit is None:
                return
            self._limit = None
            try:
                faulthandler.cancel_dump_traceback_later()
            except Exception:
                pass

    def _arm(self) -> None:
        try:
            if self._fd is None:
                # Not inherited by programs the engine starts (PEP 446), so none of them
                # keeps the log open after the engine has gone. Binary: written as is.
                self._fd = os.open(self._log_path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | getattr(os, "O_BINARY", 0), 0o644)
            # Again before the time is up starts it over.
            faulthandler.dump_traceback_later(self._limit, file=self._fd)
            self._armed_at = time.monotonic()
        except Exception:
            # No stack for this call (the log can't be opened); the call itself goes on.
            self._limit = None
