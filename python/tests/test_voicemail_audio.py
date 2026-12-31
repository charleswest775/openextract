"""
Voicemail recordings saved as MP3s, with the iPhone's own file kept (python/voicemail_audio.py, OE-385).

The recordings are made here: silence in AMR frames, as an iPhone's voicemail holds sound.
"""

import csv
import io
import os
import sys
import tempfile
import unittest
from datetime import timezone
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from voicemail import VoicemailExtractor  # noqa: E402
from voicemail_audio import NotConverted, RecordingSaver, mp3_of, recording_name  # noqa: E402

FRAME = b"\x3c" + bytes(31)  # 20 ms at 12.2 kbit/s


def amr(seconds: float) -> bytes:
    return b"#!AMR\n" + FRAME * round(seconds * 50)


def seconds_of(test, mp3: bytes) -> float:
    """How long an MP3 is, checking every frame is 32 kbit/s, 16 kHz and mono: 144 bytes, 576 samples."""
    frames = [mp3[i:i + 144] for i in range(0, len(mp3), 144)]
    test.assertEqual({(f[0], f[1] | 1, f[2] & 0xFC, f[3] >> 6) for f in frames}, {(0xFF, 0xF3, 0x48, 3)})
    return len(frames) * 576 / 16_000


def files_in(folder: str) -> dict:
    found = {}
    for d, _, names in os.walk(folder):
        for name in names:
            path = os.path.join(d, name)
            with open(path, "rb") as f:
                found[os.path.relpath(path, folder).replace(os.sep, "/")] = f.read()
    return found


class Mp3Test(unittest.TestCase):
    def test_an_mp3_as_long_as_the_recording(self):
        self.assertAlmostEqual(seconds_of(self, mp3_of(amr(3))), 3, delta=0.2)

    def test_silence_the_network_left_out(self):
        # A phone network sends pauses as one short frame, then empty ones
        pause = (b"\x44" + bytes(5) + b"\x7c" * 7) * 25
        self.assertAlmostEqual(seconds_of(self, mp3_of(amr(1) + pause + FRAME * 50)), 6, delta=0.2)

    def test_what_cant_be_converted_says_so(self):
        for what, data in {
            "empty": b"",
            "not a recording": b"not a recording at all" * 20,
            "no sound in it": b"#!AMR\n",
            "cut off inside a frame": amr(1)[:-10],
        }.items():
            with self.subTest(what), self.assertRaises(NotConverted):
                mp3_of(data)

    def test_an_engine_without_the_converter(self):
        with mock.patch.dict(sys.modules, {"openextract_ffmpeg_audio": None}), self.assertRaises(NotConverted):
            mp3_of(amr(1))


    def test_a_converter_that_cant_start(self):
        with mock.patch("openextract_ffmpeg_audio.PROGRAM", os.path.join(os.path.dirname(__file__), "not there")), \
                self.assertRaises(NotConverted):
            mp3_of(amr(1))


class NamesTest(unittest.TestCase):
    def name(self, **vm):
        return recording_name({"date_received": "2024-07-05T21:05:09+00:00", **vm}, timezone.utc)

    def test_the_date_and_time_first(self):
        self.assertEqual(self.name(contact_name="Mum", phone_number="+15550000001"), "2024-07-05 21.05 Mum")
        self.assertEqual(self.name(contact_name="", phone_number="+15550000001"), "2024-07-05 21.05 +15550000001")
        self.assertEqual(self.name(), "2024-07-05 21.05 Unknown caller")
        self.assertEqual(self.name(contact_name="Mum", date_received=None), "Unknown date Mum")

    def test_spam_and_deleted_ones_say_so(self):
        # Every list's files are in one folder
        self.assertEqual(self.name(contact_name="Mum", folder="voicemail"), "2024-07-05 21.05 Mum")
        self.assertEqual(self.name(contact_name="Mum", folder="deleted"), "2024-07-05 21.05 Mum (deleted)")
        self.assertEqual(self.name(folder="spam"), "2024-07-05 21.05 Unknown caller (spam)")

    def test_names_every_system_takes(self):
        self.assertEqual(self.name(contact_name='A/B\\C: "home"?\n.'), "2024-07-05 21.05 A B C home")
        self.assertLess(len(self.name(contact_name="x" * 500)), 100)


class SaverTest(unittest.TestCase):
    VM = {"contact_name": "Mum", "date_received": "2024-07-05T21:05:09+00:00"}

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = tmp.name
        self.out = os.path.join(self.tmp, "out")

    def save(self, data: bytes, saver=None):
        source = os.path.join(self.tmp, "recording.amr")
        with open(source, "wb") as f:
            f.write(data)
        return (saver or RecordingSaver()).save(source, self.VM, self.out, os.path.join(self.out, "Original AMR"),
                                                timezone.utc)

    def test_two_from_one_person_in_one_minute_keep_their_own_files(self):
        saver = RecordingSaver()
        self.save(amr(1), saver)
        self.save(amr(2), saver)
        self.assertEqual(files_in(self.out), {
            "2024-07-05 21.05 Mum.mp3": mp3_of(amr(1)), "Original AMR/2024-07-05 21.05 Mum.amr": amr(1),
            "2024-07-05 21.05 Mum (2).mp3": mp3_of(amr(2)), "Original AMR/2024-07-05 21.05 Mum (2).amr": amr(2),
        })

    def test_saved_again_nothing_is_added_even_by_another_versions_encoder(self):
        self.assertTrue(self.save(amr(1)).new)
        before = files_in(self.out)
        with mock.patch("voicemail_audio.mp3_of", return_value=b"the same sound in other bytes"):
            again = self.save(amr(1))
        self.assertFalse(again.new)
        self.assertEqual(os.path.basename(again.mp3), "2024-07-05 21.05 Mum.mp3")
        self.assertEqual(files_in(self.out), before)

    def test_a_missing_mp3_is_made_when_saved_again(self):
        with mock.patch("voicemail_audio.mp3_of", side_effect=NotConverted("no converter")):
            self.assertIsNone(self.save(amr(1)).mp3)
        self.assertIsNotNone(self.save(amr(1)).mp3)
        self.assertEqual(sorted(files_in(self.out)), ["2024-07-05 21.05 Mum.mp3", "Original AMR/2024-07-05 21.05 Mum.amr"])

    def test_someone_elses_file_of_that_name_is_left_alone(self):
        os.makedirs(self.out)
        with open(os.path.join(self.out, "2024-07-05 21.05 Mum.mp3"), "wb") as f:
            f.write(b"theirs")
        self.save(amr(1))
        saved = files_in(self.out)
        self.assertEqual(saved["2024-07-05 21.05 Mum.mp3"], b"theirs")
        self.assertEqual(saved["2024-07-05 21.05 Mum (2).mp3"], mp3_of(amr(1)))


class VoicemailSaveTest(unittest.TestCase):
    """The Voicemail screen's save, with one recording of three that can't be converted and one not there."""

    def test_the_damaged_one_is_kept_and_counted(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        recordings = {1: amr(1), 2: b"damaged", 3: amr(2)}
        paths = {}
        for vm_id, data in recordings.items():
            paths[vm_id] = os.path.join(tmp.name, f"{vm_id}.amr")
            with open(paths[vm_id], "wb") as f:
                f.write(data)
        voicemails = [{"id": n, "folder": folder, "date_received": f"2024-07-0{n}T12:00:00+00:00", "contact_name": "Mum",
                       "phone_number": "+15550000001", "duration": 1, "is_read": True, "transcript": ""}
                      for n, folder in ((1, "voicemail"), (2, "voicemail"), (3, "spam"), (4, "deleted"))]
        extractor = VoicemailExtractor()
        extractor.local_tz = timezone.utc
        extractor._inner = mock.Mock(**{"list_voicemails.return_value": {"voicemails": voicemails},
                                        "get_audio_path.side_effect": lambda backup, vm_id: paths.get(vm_id)})
        out = os.path.join(tmp.name, "out")
        heard = []
        with mock.patch("export_progress.ExportProgress.INTERVAL", 0):
            result = extractor.export_voicemails(None, {}, out, on_progress=lambda *p: heard.append(p))
        self.assertEqual(heard, [(n, 4, 0) for n in range(5)])  # for the app's bar, and its time limit
        self.assertEqual((result["exported"], result["no_recording"], result["not_converted"]), (4, 1, 1))
        self.assertEqual((result["path"], result["file"]),
                         (os.path.join(out, "Voicemails"), os.path.join(out, "Voicemails", "Voicemails.html")))
        saved = files_in(out)
        listed = saved.pop("Voicemails/Voicemails.csv")
        page = saved.pop("Voicemails/Voicemails.html").decode()
        self.assertEqual(saved, {
            "Voicemails/MP3/2024-07-01 12.00 Mum.mp3": mp3_of(recordings[1]),
            "Voicemails/Original AMR/2024-07-01 12.00 Mum.amr": recordings[1],
            "Voicemails/Original AMR/2024-07-02 12.00 Mum.amr": b"damaged",
            "Voicemails/MP3/2024-07-03 12.00 Mum (spam).mp3": mp3_of(recordings[3]),
            "Voicemails/Original AMR/2024-07-03 12.00 Mum (spam).amr": recordings[3],
        })
        rows = list(csv.DictReader(io.StringIO(listed.decode("utf-8-sig"))))
        self.assertEqual([r["Audio File"] for r in rows], [  # newest first
            "", "MP3/2024-07-03 12.00 Mum (spam).mp3",
            "Original AMR/2024-07-02 12.00 Mum.amr", "MP3/2024-07-01 12.00 Mum.mp3"])
        # The page plays the two MP3s, and says what the other two are
        self.assertEqual(page.count("<audio "), 2)
        self.assertIn('src="MP3/2024-07-03%2012.00%20Mum%20%28spam%29.mp3"', page)
        self.assertIn("couldn't be made into an MP3", page)
        self.assertIn("recording isn't in the backup", page)


if __name__ == "__main__":
    unittest.main()
