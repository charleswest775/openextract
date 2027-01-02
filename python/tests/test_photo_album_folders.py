"""
Saving the whole library: all in one folder, a folder for each album, or by year and month.

Every save of the library made folders by year and month. People opened the folder they chose, saw "2019" to
"2026" and couldn't find anything, and someone asked for folders named for their albums (OE-407). One folder is
what the app offers first now. A folder an earlier save filled by month goes on that way: starting
again in one folder would copy the whole library a second time.
"""

import os
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.dirname(__file__))
import photos  # noqa: E402
from photos import LIBRARY, PhotoExtractor  # noqa: E402
from test_photo_save_as_jpeg import _heic  # noqa: E402
from test_photo_save_names import _FakeBackup, _saved  # noqa: E402

DAYS = 86400
FOLDER, ALBUM, SHARED, SMART = 4000, 2, 1505, 1507


class _Library(_FakeBackup):
    """``files``: name -> contents, one a month from March 2023, and ``albums``: (id, title, kind, the folder it's in, names)."""

    def __init__(self, root: str, files: dict, albums: list = (), hidden=(), edits=None):
        edits = edits or {}
        super().__init__(root, {f"Media/DCIM/100APPLE/{n}" if "/" not in n else n: c for n, c in files.items()})
        conn = sqlite3.connect(self.photos_db)
        for column in ("ZHIDDEN", "ZFAVORITE", "ZHASADJUSTMENTS"):
            conn.execute(f"ALTER TABLE ZASSET ADD COLUMN {column} INTEGER DEFAULT 0")
        conn.execute("UPDATE ZASSET SET ZDATECREATED = 700000000 + (Z_PK - 1) * ?", (31 * DAYS,))
        conn.execute("CREATE TABLE ZGENERICALBUM (Z_PK INTEGER PRIMARY KEY, ZTITLE VARCHAR, ZKIND INTEGER, "
                     "ZPARENTFOLDER INTEGER, Z_FOK_PARENTFOLDER INTEGER, ZTRASHEDSTATE INTEGER DEFAULT 0)")
        conn.execute("CREATE TABLE Z_30ASSETS (Z_30ALBUMS INTEGER, Z_3ASSETS INTEGER)")
        for place, (album, title, kind, parent, names) in enumerate(albums):
            conn.execute("INSERT INTO ZGENERICALBUM VALUES (?, ?, ?, ?, ?, 0)", (album, title, kind, parent, place))
            conn.executemany("INSERT INTO Z_30ASSETS SELECT ?, Z_PK FROM ZASSET WHERE ZFILENAME = ?", [(album, n) for n in names])
        conn.executemany("UPDATE ZASSET SET ZHIDDEN = 1 WHERE ZFILENAME = ?", [(n,) for n in hidden])
        for name, contents in edits.items():
            conn.execute("UPDATE ZASSET SET ZHASADJUSTMENTS = 1 WHERE ZFILENAME = ?", (name,))
            path = f"Media/PhotoData/Mutations/DCIM/100APPLE/{os.path.splitext(name)[0]}/Adjustments/FullSizeRender.heic"
            file_id = f"{len(self.files):02d}" + "e" * 38
            os.makedirs(os.path.join(root, file_id[:2]), exist_ok=True)
            with open(os.path.join(root, file_id[:2], file_id), "wb") as f:
                f.write(contents)
            self.files[path] = file_id
        conn.commit()
        conn.close()


class _Saves(unittest.TestCase):

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.out = os.path.join(self._tmp.name, "Desktop")
        self._backups = 0

    def backup(self, files: dict, albums: list = (), **more) -> _Library:
        self._backups += 1
        return _Library(os.path.join(self._tmp.name, f"backup {self._backups}"), files, albums, **more)

    def save(self, backup, structure="flat", folder="Photos", **options) -> dict:
        result = PhotoExtractor().export_photos(backup, self.out, {
            "album_id": LIBRARY, "folder_structure": structure, "folder": folder, "keep_months": structure == "flat",
            "export_originals_if_edited": True, **options})
        self.assertEqual((result.get("error"), result["errors"]), (None, 0))
        return result

    def tree(self) -> list:
        return sorted(os.path.relpath(os.path.join(parent, name), self.out).replace(os.sep, "/")
                      for parent, _, names in os.walk(self.out) for name in names)


FILES = {"A.JPG": b"a", "B.JPG": b"b", "C.JPG": b"c", "D.MOV": b"d"}


class TestAlbumFolders(_Saves):

    def by_album(self, backup, **options) -> dict:
        return self.save(backup, "by_album", "Photos by album", **options)

    def test_a_folder_for_each_album_and_one_for_the_rest(self):
        result = self.by_album(self.backup(FILES, [(1, "Yellowstone 2025", ALBUM, None, ["A.JPG", "D.MOV"]),
                                                   (2, "Mom", ALBUM, None, ["B.JPG"])]))
        self.assertEqual(self.tree(), ["Photos by album/Mom/B.JPG", "Photos by album/Not in an album/C.JPG",
                                       "Photos by album/Yellowstone 2025/A.JPG", "Photos by album/Yellowstone 2025/D.MOV"])
        self.assertEqual(result["folders"], ["Mom", "Not in an album", "Yellowstone 2025"])
        self.assertEqual((result["exported"], result["in_several"], result["folder_is_new"]), (4, 0, True))

    def test_a_photo_in_two_albums_is_in_both_and_counts_once(self):
        backup = self.backup(FILES, [(1, "Trip", ALBUM, None, ["A.JPG", "B.JPG"]), (2, "Best", ALBUM, None, ["A.JPG"])])
        result = self.by_album(backup)
        self.assertEqual([p for p in self.tree() if p.endswith("A.JPG")], ["Photos by album/Best/A.JPG", "Photos by album/Trip/A.JPG"])
        self.assertEqual((result["exported"], result["already_there"], result["in_several"]), (4, 0, 1))
        # Again: nothing is copied. With one of the two copies gone, that one is, and the photo isn't "already there"
        self.assertEqual(self.by_album(backup)["already_there"], 4)
        os.remove(os.path.join(self.out, "Photos by album", "Best", "A.JPG"))
        before = len(self.tree())
        self.assertEqual(self.by_album(backup)["already_there"], 3)
        self.assertEqual(len(self.tree()), before + 1)

    def test_albums_in_folders_stay_in_them(self):
        albums = [(1, "Trips", FOLDER, None, []), (2, "Europe", FOLDER, 1, []), (3, "Italy", ALBUM, 2, ["A.JPG"]), (4, "Coast", ALBUM, 1, ["B.JPG"])]
        self.by_album(self.backup(FILES, albums))
        self.assertEqual(self.tree()[1:], ["Photos by album/Not in an album/D.MOV", "Photos by album/Trips/Coast/B.JPG",
                                           "Photos by album/Trips/Europe/Italy/A.JPG"])

    def test_albums_of_one_name_get_a_folder_each(self):
        # Macs and Windows don't tell "Trip" from "trip", and neither may be the folder for the rest
        albums = [(1, "Trip", ALBUM, None, ["A.JPG"]), (2, "trip", ALBUM, None, ["B.JPG"]), (3, "Not in an album", ALBUM, None, ["C.JPG"])]
        self.by_album(self.backup(FILES, albums))
        self.assertEqual(self.tree(), ["Photos by album/Not in an album (2)/C.JPG", "Photos by album/Not in an album/D.MOV",
                                       "Photos by album/Trip/A.JPG", "Photos by album/trip (2)/B.JPG"])

    def test_names_a_computer_cannot_use(self):
        albums = [(1, "Mom/Dad: 50th?", ALBUM, None, ["A.JPG"]), (2, "CON", ALBUM, None, ["B.JPG"]), (3, "..", ALBUM, None, ["C.JPG"]),
                  (4, "long " * 40, ALBUM, None, ["D.MOV"])]
        folders = self.by_album(self.backup(FILES, albums))["folders"]
        self.assertEqual(folders[:3], ["Album", "Mom Dad 50th", "_CON"])
        self.assertTrue(folders[3].startswith("long long") and len(folders[3]) <= 50)

    def test_shared_albums_have_a_folder_and_empty_ones_do_not(self):
        albums = [(1, "Empty", ALBUM, None, []), (2, "Family", SHARED, None, ["A.JPG"])]
        self.assertEqual(self.by_album(self.backup(FILES, albums))["folders"], ["Family", "Not in an album"])

    def test_hidden_photos_only_when_they_are_saved(self):
        backup = self.backup(FILES, [(1, "Trip", ALBUM, None, ["A.JPG", "B.JPG"])], hidden=["A.JPG"])
        self.by_album(backup, album_id=None)
        self.assertEqual([p for p in self.tree() if "/Trip/" in p], ["Photos by album/Trip/B.JPG"])
        self.by_album(backup)
        self.assertEqual([p for p in self.tree() if "/Trip/" in p], ["Photos by album/Trip/A.JPG", "Photos by album/Trip/B.JPG"])

    def test_a_folder_of_that_name_with_other_things_in_it_is_left_alone(self):
        os.makedirs(os.path.join(self.out, "Photos by album", "Trip"))
        with open(os.path.join(self.out, "Photos by album", "Trip", "A.JPG"), "wb") as f:
            f.write(b"the person's own")
        result = self.by_album(self.backup(FILES, [(1, "Trip", ALBUM, None, ["A.JPG"])]))
        self.assertEqual(os.path.basename(result["folder"]), "Photos by album (2)")

    def test_two_photos_of_one_name_in_one_album(self):
        files = {"Media/DCIM/100APPLE/IMG_0001.JPG": b"first", "Media/DCIM/101APPLE/IMG_0001.JPG": b"second"}
        self.by_album(self.backup(files, [(1, "Trip", ALBUM, None, ["IMG_0001.JPG"])]))
        self.assertEqual(self.tree(), ["Photos by album/Trip/IMG_0001 (2).JPG", "Photos by album/Trip/IMG_0001.JPG"])

    def test_two_albums_of_one_name_keep_their_folders_when_the_iphone_orders_them_otherwise(self):
        trips = [(1, "Trip", ALBUM, None, ["A.JPG"]), (2, "Trip", ALBUM, None, ["B.JPG"])]
        self.by_album(self.backup(FILES, trips))
        before = self.tree()
        self.assertEqual(self.by_album(self.backup(FILES, trips[::-1]))["already_there"], 4)
        self.assertEqual(self.tree(), before)
        self.assertIn("Photos by album/Trip (2)/B.JPG", before)

    def test_photos_without_an_id_are_only_in_their_own_albums(self):
        backup = self.backup(FILES, [(1, "Trip", ALBUM, None, ["A.JPG"]), (2, "Mom", ALBUM, None, ["B.JPG", "B.JPG"])])
        conn = sqlite3.connect(backup.photos_db)
        conn.execute("UPDATE ZASSET SET ZUUID = NULL")
        conn.commit()
        conn.close()
        self.assertEqual(self.by_album(backup)["in_several"], 0)
        self.assertEqual(self.tree(), ["Photos by album/Mom/B.JPG", "Photos by album/Not in an album/C.JPG",
                                       "Photos by album/Not in an album/D.MOV", "Photos by album/Trip/A.JPG"])

    def test_an_emoji_the_computer_does_not_know(self):
        # A Mac refuses a file name with one that's newer than itself: every photo of that album failed
        albums = [(1, "Trip \U0001faff", ALBUM, None, ["A.JPG"]), (2, "\U0001faff", ALBUM, None, ["B.JPG"]), (3, "Mom \u2764\ufe0f", ALBUM, None, ["C.JPG"])]
        self.assertEqual(self.by_album(self.backup(FILES, albums))["folders"], ["Album", "Mom \u2764\ufe0f", "Not in an album", "Trip"])

    def test_long_names_in_folders_in_folders_are_cut_shorter(self):
        name = "A very long name for a folder of albums, really"
        albums = [(n, name, FOLDER if n < 5 else ALBUM, n - 1 or None, ["A.JPG"] if n == 5 else []) for n in range(1, 6)]
        longest = max(self.by_album(self.backup(FILES, albums))["folders"], key=len)
        self.assertEqual((longest.count("/"), len(longest) < 150), (4, True))

    def test_without_albums_everything_is_in_the_folder_for_the_rest(self):
        self.assertEqual(self.by_album(self.backup(FILES))["folders"], ["Not in an album"])


class TestOneFolder(_Saves):

    def test_all_of_them_in_a_new_folder(self):
        result = self.save(self.backup(FILES))
        self.assertEqual(self.tree(), ["Photos/A.JPG", "Photos/B.JPG", "Photos/C.JPG", "Photos/D.MOV"])
        self.assertEqual((result["folders"], result["folder_is_new"], result.get("kept_months")), ([], True, None))

    def test_a_library_saved_by_month_before_goes_on_that_way(self):
        backup = self.backup(FILES)
        self.save(backup, "by_date", None)
        before = self.tree()
        more = self.save(self.backup({**FILES, "E.JPG": b"e"}))
        self.assertEqual((more["exported"], more["already_there"], more["kept_months"]), (5, 4, True))
        self.assertEqual([p for p in self.tree() if p not in before], ["2023/07/E.JPG"])
        self.assertNotIn("folder", more)

    @unittest.skipUnless(photos.HAS_HEIF, "needs pillow-heif")
    def test_a_few_new_heics_do_not_start_the_library_again(self):
        # Going by the HEICs alone, a library of JPEGs saved before was copied whole a second time
        self.save(self.backup(FILES), "by_date", None)
        more = self.save(self.backup({**FILES, "E.HEIC": _heic("red"), "F.HEIC": _heic("blue", ms="9")}))
        self.assertEqual((more["already_there"], more["kept_months"], len(self.tree())), (4, True, 6))

    @unittest.skipUnless(photos.HAS_HEIF, "needs pillow-heif")
    def test_a_library_an_earlier_version_saved_as_it_was_taken(self):
        # Up to 0.27.7 an edited photo was saved as it was taken. With the newest all edited, none was known again
        names = [f"IMG_{n:04d}.HEIC" for n in range(1, 31)]
        files = {n: _heic((8 * i + 8, 0, 0), ms=str(i + 1)) for i, n in enumerate(names)}
        edits = {n: _heic((0, 8 * i + 8, 0), ms=str(i + 1)) for i, n in enumerate(names)}
        for structure, folder in (("by_date", None), ("flat", "Photos")):
            with self.subTest(structure):
                self.out = os.path.join(self._tmp.name, structure)
                self.save(self.backup(files), structure, folder, export_originals_if_edited=False)
                result = self.save(self.backup(files, edits=edits))
                # Each edit beside its photo, which is the original: not copied again under another name
                self.assertEqual((result["exported"], result["originals"], len(self.tree())), (30, 30, 60))
                self.assertFalse([p for p in self.tree() if "Photos (2)" in p or "(original)" in p])

    def test_a_few_photos_saved_by_month_before_are_not_a_library(self):
        # Up to 0.27.7 photos picked by hand went into month folders too
        self.save(self.backup({"A.JPG": b"a"}), "by_date", None)
        result = self.save(self.backup(FILES))
        self.assertIsNone(result.get("kept_months"))
        self.assertEqual(self.tree(), ["2023/03/A.JPG", "Photos/A.JPG", "Photos/B.JPG", "Photos/C.JPG", "Photos/D.MOV"])

    def test_another_iphones_library_by_month_is_not_this_one(self):
        self.save(self.backup({name: contents + b" of another" for name, contents in FILES.items()}), "by_date", None)
        self.assertIsNone(self.save(self.backup(FILES)).get("kept_months"))

    def test_a_folder_for_each_album_is_made_even_beside_month_folders(self):
        backup = self.backup(FILES, [(1, "Trip", ALBUM, None, ["A.JPG"])])
        self.save(backup, "by_date", None)
        self.assertEqual(self.save(backup, "by_album", "Photos by album")["folders"], ["Not in an album", "Trip"])


@unittest.skipUnless(photos.HAS_HEIF, "needs pillow-heif")
class TestEditedPhotosAsJpegs(_Saves):

    def test_a_photo_edited_since_is_saved_beside_the_one_before(self):
        # The edit has the date, the camera and the size the photo had. Known by those, it was taken for the photo
        # saved before, and left out without a word
        before = {"A.HEIC": _heic("red"), "B.JPG": b"b"}
        self.save(self.backup(before), format="jpeg")
        result = self.save(self.backup(before, edits={"A.HEIC": _heic("green")}), format="jpeg")
        self.assertEqual((result["exported"], result["already_there"], result["originals"]), (2, 1, 1))
        self.assertEqual(self.tree(), ["Photos/A (2).jpg", "Photos/A.jpg", "Photos/B.JPG"])
        # And undone again: the photo as it was is there
        self.assertEqual(self.save(self.backup(before), format="jpeg")["already_there"], 2)

    def test_a_jpeg_called_heic_is_copied_as_it_is(self):
        # Made again, it lay on its side: nothing had turned it, and it no longer said that it's turned
        import io
        from PIL import Image
        exif = Image.Exif()
        exif[0x0112] = 6
        out = io.BytesIO()
        Image.new("RGB", (64, 48), "red").save(out, "JPEG", exif=exif.tobytes())
        backup = self.backup({"A.HEIC": out.getvalue()})
        self.assertEqual(self.save(backup, format="jpeg")["kept_heic"], 0)
        self.assertEqual((self.tree(), _saved(self.out)), (["Photos/A.jpg"], [out.getvalue()]))
        self.assertEqual(self.save(backup, format="jpeg")["already_there"], 1)

    def test_a_jpeg_cut_short_is_not_the_photo(self):
        backup = self.backup({"A.HEIC": _heic("red", size=(640, 480)), "B.JPG": b"b"})
        self.save(backup, format="jpeg")
        saved = os.path.join(self.out, "Photos", "A.jpg")
        with open(saved, "r+b") as f:
            f.truncate(os.path.getsize(saved) // 2)
        self.assertEqual(self.save(backup, format="jpeg")["already_there"], 1)
        self.assertEqual(self.tree(), ["Photos/A (2).jpg", "Photos/A.jpg", "Photos/B.JPG"])

    def test_its_original_is_a_jpeg_too(self):
        backup = self.backup({"A.HEIC": _heic("red")}, edits={"A.HEIC": _heic("green")})
        result = self.save(backup, format="jpeg")
        self.assertEqual((self.tree(), result["kept_heic"]), (["Photos/A (original).jpg", "Photos/A.jpg"], 0))
        from PIL import Image
        with Image.open(os.path.join(self.out, "Photos", "A (original).jpg")) as img:
            self.assertGreater(img.getpixel((30, 20))[0], 128)
        again = self.save(backup, format="jpeg")
        self.assertEqual((again["already_there"], len(self.tree())), (1, 2))

    def test_an_original_that_cannot_be_converted_is_said(self):
        backup = self.backup({"A.HEIC": b"not a heic"}, edits={"A.HEIC": _heic("green")})
        result = self.save(backup, format="jpeg")
        self.assertEqual((self.tree(), result["kept_heic"]), (["Photos/A (original).HEIC", "Photos/A.jpg"], 1))

    def test_originals_saved_by_month_are_not_added_to_with_jpegs(self):
        backup = self.backup({"A.HEIC": _heic("red"), "B.JPG": b"b", "C.JPG": b"c"})
        self.save(backup, "by_date", None)
        self.assertIsNone(self.save(backup, folder="Photos (JPEG)", format="jpeg").get("kept_months"))
        self.assertIn("Photos (JPEG)/A.jpg", self.tree())

    def test_in_an_album_each(self):
        backup = self.backup({"A.HEIC": _heic("red")}, [(1, "Trip", ALBUM, None, ["A.HEIC"]), (2, "Best", ALBUM, None, ["A.HEIC"])],
                             edits={"A.HEIC": _heic("green")})
        result = self.save(backup, "by_album", "Photos by album (JPEG)", format="jpeg")
        self.assertEqual(self.tree(), [f"Photos by album (JPEG)/{a}/A{o}.jpg" for a in ("Best", "Trip") for o in (" (original)", "")])
        self.assertEqual((result["originals"], result["in_several"], len(set(_saved(self.out)))), (1, 1, 2))


if __name__ == "__main__":
    unittest.main()
