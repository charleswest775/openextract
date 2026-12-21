"""
Where the engine is when a call runs past the app's time limit (in-app report OE-354).

OE-354's report said a background read of one conversation never answered, for
hours, and nothing more. The app now sends its time limit with each call, and
the engine writes its stack into the log when the limit is up
(python/stuck_stack.py), which a report includes (electron/feedback.ts).
These drive SidecarServer.run() over in-memory streams, the way Electron
drives the engine.
"""

import io
import json
import sys
import time
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
from rpc_contract_support import load_engine_module  # noqa: E402
from stuck_stack import _seconds  # noqa: E402


@pytest.fixture
def engine(monkeypatch, tmp_path):
    module = load_engine_module()
    log = tmp_path / "engine.log"
    monkeypatch.setattr(module, "_LOG_PATH", str(log))
    server = module.SidecarServer()

    def exchange(*requests):
        out = io.StringIO()
        monkeypatch.setattr(module, "_rpc_out", out)
        monkeypatch.setattr(sys, "stdin", io.StringIO("".join(json.dumps(r) + "\n" for r in requests)))
        server.run()
        ready, *lines = out.getvalue().splitlines()
        assert json.loads(ready) == {"status": "ready"}
        return [json.loads(line) for line in lines]

    def log_text():
        return log.read_text(encoding="utf-8") if log.exists() else ""

    yield server, exchange, log_text
    server._stack_on_timeout.stop()


def read_that_never_ends(params):
    """Busy past the limit without a moment's rest, like a slow regular expression."""
    end = time.monotonic() + params["seconds"]
    while time.monotonic() < end:
        pass
    return {"done": True}


def test_a_call_still_going_at_its_limit_leaves_where_it_was_in_the_log(engine):
    server, exchange, log_text = engine
    server.methods["read_that_never_ends"] = read_that_never_ends

    first, second = exchange(
        {"id": 1, "method": "read_that_never_ends", "params": {"seconds": 1.8}, "time_limit_ms": 1000},
        {"id": 2, "method": "ping", "params": {}, "time_limit_ms": 1000},
    )

    # It's only written down: the call still gets its answer, and the next one works.
    assert first == {"id": 1, "result": {"done": True}}
    assert second["id"] == 2 and "result" in second
    log = log_text()
    assert log.count("Timeout (0:00:01)!") == 1, log
    # The dump: from its "Timeout" line to the next line the log's other writers start with "[".
    stack = log[log.index("Timeout"):].split("\n[")[0]
    assert stack.splitlines()[1].startswith(("Thread 0x", "Current thread 0x"))
    assert " in read_that_never_ends" in stack
    assert " in run" in stack
    # File, line and function names only: nothing the call was given.
    assert "seconds" not in stack and "1.8" not in stack


def test_progress_starts_the_time_over_and_an_answer_stops_it(engine):
    server, exchange, log_text = engine

    def save_with_progress(params):
        for done in range(1, 7):
            time.sleep(0.25)
            server.send_notification("export.progress", {"kind": "photos", "done": done, "total": 6, "failed": 0})
        return {"saved": 6}

    server.methods["save_with_progress"] = save_with_progress
    (answer,) = [m for m in exchange(
        {"id": 1, "method": "save_with_progress", "params": {}, "time_limit_ms": 1000},
    ) if "id" in m]
    assert answer == {"id": 1, "result": {"saved": 6}}
    # 1.5 seconds of progress, a second apart at most, then nothing for longer than the limit.
    time.sleep(1.3)
    assert "Timeout" not in log_text()


def test_no_limit_sent_means_no_stack(engine):
    server, exchange, log_text = engine
    server.methods["read_that_never_ends"] = read_that_never_ends
    for limit in (None, "1000", True, 0, -5):
        request = {"id": 1, "method": "read_that_never_ends", "params": {"seconds": 0.01}}
        if limit is not None:
            request["time_limit_ms"] = limit
        exchange(request)
    assert server._stack_on_timeout._fd is None
    assert "Timeout" not in log_text()


def test_the_limit_in_whole_seconds():
    assert _seconds(300_000) == 300
    assert _seconds(21_600_000) == 21_600
    assert _seconds(400) == 1
    assert _seconds(1e15) == 7 * 24 * 3600
    for nothing in (None, "300000", True, 0, -1, float("nan"), [300_000]):
        assert _seconds(nothing) is None
