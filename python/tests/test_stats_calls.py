"""The call numbers on Backup details (stats.py _call_stats): only a call that came in can be missed."""

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from calls import CallExtractor  # noqa: E402
from stats import StatsComputer  # noqa: E402


def _call(call_id, direction, status, duration=0, app="Phone"):
    return {"call_id": call_id, "address": "+15035550142", "contact_name": "Riley Okafor", "date": "2026-04-07T17:30:00+00:00",
            "duration": duration, "direction": direction, "status": status, "app": app}


def _stats(calls):
    listed = {"calls": calls, "total": len(calls)}
    with mock.patch.object(CallExtractor, "list_calls", return_value=listed):
        return StatsComputer()._call_stats(mock.Mock(encrypted=True), {})


class TestCallStats(unittest.TestCase):
    def test_a_call_of_your_own_nobody_answered_is_counted_apart_from_the_missed(self):
        stats = _stats([_call(1, "outgoing", "answered", 60), _call(2, "outgoing", "missed"), _call(3, "outgoing", "missed", app="FaceTime Audio"),
                        _call(4, "incoming", "answered", 30), _call(5, "incoming", "missed")])
        self.assertEqual({k: stats[k] for k in ("incoming", "outgoing", "answered", "missed", "not_answered")},
                         {"incoming": 2, "outgoing": 3, "answered": 2, "missed": 1, "not_answered": 2})

    def test_a_voicemails_length_isnt_talk_time(self):
        # In a backup that isn't encrypted every call is one that left a voicemail: nine missed calls, "total talk time 3m 54s"
        stats = _stats([_call("vm_1", "incoming", "missed", 26), _call("vm_2", "incoming", "missed", 41)])
        self.assertEqual((stats["total_duration_seconds"], stats["avg_duration_seconds"], stats["longest_call_seconds"]), (0, 0, 0))
        stats = _stats([_call(1, "incoming", "answered", 60), _call(2, "outgoing", "answered", 120), _call("vm_2", "incoming", "missed", 300)])
        self.assertEqual((stats["total_duration_seconds"], stats["avg_duration_seconds"], stats["longest_call_seconds"]), (180, 90, 120))

    def test_no_calls(self):
        stats = _stats([])
        self.assertEqual((stats["missed"], stats["not_answered"]), (0, 0))


if __name__ == "__main__":
    unittest.main()
