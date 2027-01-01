"""
Saving photos as JPEGs (export_photos, format "jpeg").

Windows opens an iPhone's HEIC photos only with an add-on from Microsoft, so a save can make
each one a JPEG. A photo that can't be made one is saved as it is: never left out. Saving again
into the folder knows the JPEGs that are there without making every one of them a second time.
"""

import io
import os
import sys
import tempfile
import threading
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.dirname(__file__))
import messages  # noqa: E402
import photos  # noqa: E402
from test_photo_save_names import _FakeBackup, _saved  # noqa: E402

FIRST = "Media/DCIM/100APPLE/IMG_0001.HEIC"
SECOND = "Media/DCIM/110APPLE/IMG_0001.HEIC"

_ORIENTATION, _MODEL, _EXIF_IFD, _DATE_TAKEN, _DATE_TAKEN_MS = 0x0112, 0x0110, 0x8769, 0x9003, 0x9291


def _heic(color="red", *, ms="123", size=(64, 48), mode="RGB", orientation=None, **save) -> bytes:
    """A HEIC as an iPhone takes one, or with ``ms`` None one without EXIF (a picture from the web)."""
    from PIL import Image
    if ms is not None:
        exif = Image.Exif()
        exif[_MODEL] = "iPhone 15 Pro"
        if orientation:
            exif[_ORIENTATION] = orientation
        details = exif.get_ifd(_EXIF_IFD)
        details[_DATE_TAKEN] = "2026:07:04 21:15:30"
        details[_DATE_TAKEN_MS] = ms
        save["exif"] = exif.tobytes()
    out = io.BytesIO()
    Image.new(mode, size, color).save(out, "HEIF", **save)
    return out.getvalue()


@unittest.skipUnless(photos.HAS_HEIF, "needs pillow-heif")
class TestSaveAsJpeg(unittest.TestCase):

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.out = os.path.join(self._tmp.name, "out")
        self._backups = 0

    def save(self, files: dict, **options) -> dict:
        self._backups += 1
        backup = _FakeBackup(os.path.join(self._tmp.name, f"backup {self._backups}"), files)
        return photos.PhotoExtractor().export_photos(backup, self.out, {"format": "jpeg", **options})

    def names(self) -> list:
        return sorted(os.listdir(self.out))

    def open(self, name: str):
        from PIL import Image
        with Image.open(os.path.join(self.out, name)) as img:
            img.load()
            return img

    def counts(self, result: dict) -> tuple:
        return tuple(result[k] for k in ("exported", "already_there", "errors", "kept_heic"))

    # What the JPEG is

    def test_it_keeps_the_photos_colours(self):
        # An iPhone's photos are Display P3, and the JPEG had no profile: other programs took its
        # colours for sRGB and showed them duller. Any profile will do here.
        from PIL import ImageCms
        profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
        self.assertEqual(self.counts(self.save({FIRST: _heic(icc_profile=profile)})), (1, 0, 0, 0))
        self.assertEqual(self.names(), ["IMG_0001.jpg"])
        jpeg = self.open("IMG_0001.jpg")
        self.assertEqual((jpeg.format, jpeg.size, jpeg.info.get("icc_profile")), ("JPEG", (64, 48), profile))

    def test_a_cut_out_goes_onto_white(self):
        self.save({FIRST: _heic((255, 0, 0, 0), mode="RGBA")})
        self.assertTrue(all(v > 250 for v in self.open("IMG_0001.jpg").getpixel((30, 20))))

    def test_everything_else_is_copied_as_it_is(self):
        files = {"Media/DCIM/100APPLE/IMG_0002.JPG": b"a jpeg", "Media/DCIM/100APPLE/IMG_0003.PNG": b"a screenshot",
                 "Media/DCIM/100APPLE/IMG_0004.MOV": b"a video"}
        self.assertEqual(self.counts(self.save(files)), (3, 0, 0, 0))
        self.assertEqual(self.names(), ["IMG_0002.JPG", "IMG_0003.PNG", "IMG_0004.MOV"])
        self.assertEqual(_saved(self.out), sorted(files.values()))

    def test_originals_are_never_converted(self):
        heic = _heic()
        self.assertEqual(self.counts(self.save({FIRST: heic}, format="original")), (1, 0, 0, 0))
        self.assertEqual((self.names(), _saved(self.out)), (["IMG_0001.HEIC"], [heic]))

    # One that can't be made a JPEG

    def test_a_photo_that_cannot_be_converted_is_saved_as_it_is(self):
        # It was counted as failed, and wasn't in the folder at all
        result = self.save({FIRST: b"not a heic", "Media/DCIM/100APPLE/IMG_0002.HEIC": _heic()})
        self.assertEqual(self.counts(result), (2, 0, 0, 1))
        self.assertEqual(self.names(), ["IMG_0001.HEIC", "IMG_0002.jpg"])
        self.assertIn(b"not a heic", _saved(self.out))
        # and again: it's there, and still not a JPEG
        self.assertEqual(self.counts(self.save({FIRST: b"not a heic"})), (1, 1, 0, 1))
        self.assertEqual(len(self.names()), 2)

    def test_a_photo_cut_short_is_saved_as_it_is(self):
        # Its header can be read, so only converting it shows it's damaged
        heic = _heic(size=(640, 480), ms="5")
        cut = heic[:-len(heic) // 3]
        result = self.save({FIRST: cut})
        self.assertEqual((result["exported"], result["errors"]), (1, 0))
        if result["kept_heic"]:
            self.assertEqual((self.names(), _saved(self.out)), (["IMG_0001.HEIC"], [cut]))

    def test_a_photo_the_converter_gets_stuck_on_is_saved_as_it_is(self):
        over = threading.Event()
        self.addCleanup(messages._stuck.clear)
        self.addCleanup(messages._too_slow.clear)
        self.addCleanup(over.set)
        heic = _heic()
        with mock.patch.object(messages, "_CONVERT_TIMEOUT_S", 0.2), \
                mock.patch.object(photos._HeicAsJpeg, "_convert", lambda self: over.wait(30) and None):
            result = self.save({FIRST: heic})
        self.assertEqual(self.counts(result), (1, 0, 0, 1))
        self.assertEqual((self.names(), _saved(self.out)), (["IMG_0001.HEIC"], [heic]))

    def test_without_pillow_photos_are_saved_as_they_are(self):
        with mock.patch.object(photos, "HAS_PIL", False):
            self.assertEqual(self.counts(self.save({FIRST: b"a heic"})), (1, 0, 0, 1))
        self.assertEqual(self.names(), ["IMG_0001.HEIC"])

    # Saving again into the folder

    def test_saving_again_converts_nothing_and_adds_nothing(self):
        # A turned photo too: its size is the one it's shown with
        files = {FIRST: _heic(), "Media/DCIM/100APPLE/IMG_0002.HEIC": _heic("blue", ms="456", orientation=6)}
        self.save(files)
        before = (self.names(), _saved(self.out))
        with mock.patch.object(photos._HeicAsJpeg, "_convert", side_effect=AssertionError("converted again")):
            self.assertEqual(self.counts(self.save(files)), (2, 2, 0, 0))
        self.assertEqual((self.names(), _saved(self.out)), before)

    def test_a_later_version_writing_other_bytes_adds_no_second_copies(self):
        self.save({FIRST: _heic()}, jpeg_quality=90)
        self.assertEqual(self.counts(self.save({FIRST: _heic()}, jpeg_quality=70)), (1, 1, 0, 0))
        self.assertEqual(self.names(), ["IMG_0001.jpg"])

    def test_two_photos_of_one_name_a_moment_apart_are_both_saved(self):
        files = {FIRST: _heic("red", ms="100"), SECOND: _heic("blue", ms="200")}
        self.assertEqual(self.counts(self.save({FIRST: files[FIRST]})), (1, 0, 0, 0))
        self.assertEqual(self.counts(self.save(files)), (2, 1, 0, 0))
        self.assertEqual(self.names(), ["IMG_0001 (2).jpg", "IMG_0001.jpg"])
        reds = [self.open(name).getpixel((30, 20))[0] for name in self.names()]
        self.assertEqual([red > 128 for red in reds], [False, True])
        self.assertEqual(self.counts(self.save(files)), (2, 2, 0, 0))

    def test_two_of_one_photo_are_still_two_files(self):
        files = {FIRST: _heic(), SECOND: _heic()}
        self.assertEqual(self.counts(self.save(files)), (2, 0, 0, 0))
        self.assertEqual(self.counts(self.save(files)), (2, 2, 0, 0))
        self.assertEqual(len(self.names()), 2)

    def test_a_picture_without_a_camera_is_told_by_what_it_holds(self):
        # Two from the web, one size and one name: nothing but their pixels tells them apart
        files = {FIRST: _heic("red", ms=None), SECOND: _heic("blue", ms=None)}
        self.assertEqual(self.counts(self.save({FIRST: files[FIRST]})), (1, 0, 0, 0))
        self.assertEqual(self.counts(self.save(files)), (2, 1, 0, 0))
        self.assertEqual(self.counts(self.save(files)), (2, 2, 0, 0))
        self.assertEqual(len(self.names()), 2)

    def test_a_file_of_the_persons_own_is_left_alone(self):
        os.makedirs(self.out)
        with open(os.path.join(self.out, "IMG_0001.jpg"), "wb") as f:
            f.write(b"the person's own")
        self.assertEqual(self.counts(self.save({FIRST: _heic()})), (1, 0, 0, 0))
        self.assertEqual(self.names(), ["IMG_0001 (2).jpg", "IMG_0001.jpg"])
        self.assertIn(b"the person's own", _saved(self.out))

    def test_into_a_folder_of_originals_they_go_beside_them(self):
        heic = _heic()
        self.save({FIRST: heic}, format="original")
        self.assertEqual(self.counts(self.save({FIRST: heic})), (1, 0, 0, 0))
        self.assertEqual(self.names(), ["IMG_0001.HEIC", "IMG_0001.jpg"])


if __name__ == "__main__":
    unittest.main()
