"""
A picture that takes too long to open doesn't hold up a save (OE-351).

A Messages PDF "Save all" ran for five hours, then stopped: one conversation went an
hour with no progress while its pictures were turned into JPEGs, and the app gave up
on it. Each picture now gets _CONVERT_TIMEOUT_S: past that it's labelled in the PDF
and the save goes on. These stand a converter that never finishes in for one stuck
on a damaged file or a drive that stopped answering.
"""

import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

from PIL import Image

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import messages  # noqa: E402
from messages import MessageExtractor, _HtmlAttachmentWriter, _PrintAttachmentWriter  # noqa: E402


class FakeBackup:
    """Maps sms.db attachment paths (without ~/) to files on disk."""

    def __init__(self, files: dict):
        self.files = files

    def get_file(self, relative_path, domain="HomeDomain"):
        return self.files.get(relative_path) if domain == "MediaDomain" else None


def _att(attachment_id, name, mime_type="image/png"):
    return {"attachment_id": attachment_id, "filename": f"~/Library/SMS/Attachments/{name}",
            "mime_type": mime_type, "transfer_name": name, "total_bytes": 0, "available": True}


def _msg(message_id, attachments, text=""):
    return {"message_id": message_id, "date": "2026-01-01T09:00:00+00:00", "text": text, "sender": "Alice",
            "is_from_me": False, "has_attachments": True, "attachments": attachments}


class TestSlowPictures(unittest.TestCase):

    def setUp(self):
        self.ext = MessageExtractor.__new__(MessageExtractor)
        self.src = tempfile.TemporaryDirectory()
        self.addCleanup(self.src.cleanup)
        # A converter stuck on files with these names (a web page's copy: "1-IMG_0001.heic") until the test lets it go
        self.stuck_on: set = set()
        self.release = threading.Event()
        self.opened: list = []
        real_open = Image.open

        def open_picture(path, *args, **kwargs):
            self.opened.append(os.path.basename(path))
            if any(os.path.basename(path).endswith(name) for name in self.stuck_on):
                self.release.wait(30)
            return real_open(path, *args, **kwargs)

        patches = [
            mock.patch.object(Image, "open", side_effect=open_picture),
            mock.patch.object(messages, "_CONVERT_TIMEOUT_S", 0.3),
            mock.patch.object(messages, "_stuck", []),
            mock.patch.object(messages, "_too_slow", set()),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)
        self.addCleanup(self._let_go)

    def _let_go(self):
        self.release.set()
        for t in list(messages._stuck):
            t.join(5)

    def _picture(self, name, fmt="PNG"):
        path = os.path.join(self.src.name, name)
        Image.new("RGB", (40, 30), (10, 120, 200)).save(path, fmt)
        return path

    def _backup(self, *names):
        return FakeBackup({f"Library/SMS/Attachments/{n}": self._picture(n) for n in names})

    def _pdf_page(self, backup, messages_):
        out = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, out, True)
        writer = _PrintAttachmentWriter(self.ext, backup, out)
        result = self.ext._export_html(messages_, 7, out, "Mom", attachments=writer)
        with open(result["file"], encoding="utf-8") as f:
            return f.read(), writer, out

    def test_a_picture_that_never_opens_is_labelled_and_the_save_goes_on(self):
        backup = self._backup("stuck.png", "fine.png")
        self.stuck_on.add("stuck.png")
        started = time.monotonic()
        page, writer, out = self._pdf_page(backup, [
            _msg(1, [_att(1, "stuck.png")], "first"),
            _msg(2, [_att(2, "fine.png")], "second"),
        ])
        self.assertLess(time.monotonic() - started, 5, "the save waited for the stuck picture")
        self.assertIn("[Image couldn&#x27;t be opened in time: stuck.png]", page)
        self.assertIn('<img src="attachments/2.jpg"', page)
        self.assertIn("second", page)
        self.assertEqual((writer.images_written, writer.images_missing), (1, 1))
        # Nothing of the stuck one was written, also once it finishes after all
        self.release.set()
        messages._stuck[0].join(5)
        self.assertEqual(sorted(os.listdir(os.path.join(out, "attachments"))), ["2.jpg"])

    def test_a_picture_that_took_too_long_is_not_waited_for_again(self):
        backup = self._backup("stuck.png")
        self.stuck_on.add("stuck.png")
        self._pdf_page(backup, [_msg(1, [_att(1, "stuck.png")])])
        started = time.monotonic()
        # Another conversation's PDF with the same picture, forwarded
        page, _, _ = self._pdf_page(backup, [_msg(5, [_att(1, "stuck.png")])])
        self.assertLess(time.monotonic() - started, 0.25)
        self.assertIn("couldn&#x27;t be opened in time", page)
        self.assertEqual(self.opened, ["stuck.png"])

    def test_while_several_are_stuck_no_more_are_tried_until_one_finishes(self):
        names = [f"stuck{i}.png" for i in range(messages._MAX_STUCK)]
        backup = self._backup(*names, "next.png", "later.png")
        self.stuck_on.update(names)
        page, _, _ = self._pdf_page(backup, [_msg(i, [_att(i, n)]) for i, n in enumerate(names)])
        self.assertEqual(page.count("couldn&#x27;t be opened in time"), messages._MAX_STUCK)

        page, writer, _ = self._pdf_page(backup, [_msg(10, [_att(10, "next.png")])])
        self.assertIn("[Image couldn&#x27;t be opened in time: next.png]", page)
        self.assertNotIn("next.png", self.opened, "a picture was tried while the converter was jammed")

        # Once they finish, pictures open again
        self._let_go()
        page, writer, _ = self._pdf_page(backup, [_msg(11, [_att(11, "later.png")])])
        self.assertIn('<img src="attachments/11.jpg"', page)
        self.assertEqual(writer.images_written, 1)

    def test_a_web_page_keeps_the_photo_when_its_preview_takes_too_long(self):
        heic = "IMG_0001.heic"
        path = os.path.join(self.src.name, heic)
        Image.new("RGB", (40, 30)).save(path, "PNG")  # the converter is stuck before it reads it
        backup = FakeBackup({f"Library/SMS/Attachments/{heic}": path})
        out = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, out, True)
        self.stuck_on.add(heic)
        writer = _HtmlAttachmentWriter(self.ext, backup)
        result = self.ext._export_html([_msg(1, [_att(1, heic, "image/heic")])], 7, out, "Mom", attachments=writer)
        with open(result["file"], encoding="utf-8") as f:
            page = f.read()
        self.assertIn("Preview couldn&#x27;t be opened in time", page)
        saved = [n for _, _, files in os.walk(out) for n in files]
        self.assertIn("1-IMG_0001.heic", saved, "the photo itself wasn't saved")
        self.assertFalse([n for n in saved if n.endswith(".jpg")], saved)
        self.assertIn('href="Mom%2C%20Jan%201%202026_attachments/1-IMG_0001.heic"', page)


if __name__ == "__main__":
    unittest.main()
