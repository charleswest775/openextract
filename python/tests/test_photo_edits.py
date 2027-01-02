"""
Photos and videos edited on the iPhone are listed, shown and saved as they look there.

The iPhone leaves the original where it is (Media/DCIM/...) and keeps what it made of it at
Media/PhotoData/Mutations/<the original's path, no file type>/Adjustments/FullSizeRender.<type>. OpenExtract
showed and saved the original of every edited photo, and called one only in iCloud whose original was,
though its edit was in the backup (all four in the public iOS 15.3.1 backup). Saves of the whole library keep
the original beside the edit, and say why there are more files than photos.
"""

import base64
import hashlib
import io
import os
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import backup_files  # noqa: E402
from photos import LIBRARY, PhotoExtractor  # noqa: E402
from stats import StatsComputer  # noqa: E402

try:
    from PIL import Image
except ImportError:  # pragma: no cover - in requirements.txt
    Image = None

CPL = "PhotoData/CPLAssets/group12"
EDITS = "Media/PhotoData/Mutations"
ALBUM = "10"
SLOW_MOTION = 101

# Z_PK: (ZDIRECTORY, ZFILENAME, ZKIND, ZKINDSUBTYPE, edited, ZTRASHEDSTATE, ZHIDDEN, ZFAVORITE)
ASSETS = {
    1: ("100APPLE", "IMG_0001.HEIC", 0, 0, 1, 0, 0, 1),   # edited: the original and the edit
    2: ("101APPLE", "IMG_0001.HEIC", 0, 0, 1, 0, 0, 0),   # another photo of that name, edited too
    3: ("100APPLE", "IMG_0003.HEIC", 0, 0, 0, 0, 0, 0),   # an undone edit: its file stayed
    4: ("100APPLE", "IMG_0004.HEIC", 0, 2, 1, 0, 0, 0),   # an edited Live Photo: a picture and a moving part
    5: ("100APPLE", "IMG_0005.MOV", 1, 0, 1, 0, 0, 1),    # a trimmed video
    6: ("100APPLE", "IMG_0006.HEIC", 0, 0, 1, 0, 0, 0),   # edited, but the backup has only the recipe of that
    7: (CPL, "AAAA.HEIC", 0, 0, 1, 0, 0, 0),              # the original only in iCloud, the edit here
    8: (CPL, "BBBB.JPG", 0, 0, 1, 0, 0, 0),               # only a small version of the edit came
    9: ("100APPLE", "IMG_0009.HEIC", 0, 0, 0, 0, 0, 0),   # shares its edits' folder with 10, and isn't edited
    10: ("100APPLE", "IMG_0009.PNG", 0, 10, 1, 0, 0, 0),
    11: ("100APPLE", "IMG_0011.MOV", 1, SLOW_MOTION, 1, 0, 0, 0),  # slow motion, an edit with no file
    12: ("100APPLE", "IMG_0012.JPG", 0, 0, 1, 0, 1, 0),   # edited and hidden; an edit of the same type
    13: ("100APPLE", "IMG_0013.JPG", 0, 0, 1, 0, 0, 0),   # the edit is listed, but lost from the folder
    14: ("100APPLE", "IMG_0014.JPG", 0, 0, 1, 0, 0, 0),   # the original is, and the edit is there
    15: ("100APPLE", "IMG_0015.JPG", 0, 0, 0, 0, 0, 0),   # never edited
    16: ("100APPLE", "IMG_0016.JPG", 0, 0, 1, 1, 0, 0),   # edited, in Recently Deleted
    17: (CPL, "CCCC.JPG", 0, 0, 1, 0, 0, 0),              # only the edit is listed, and it's lost
}
IN_ALBUM = (1, 2, 5, 6, 15)
# None: listed, but not in the folder
FILES = {
    "Media/DCIM/100APPLE/IMG_0001.HEIC": b"original 1",
    f"{EDITS}/DCIM/100APPLE/IMG_0001/Adjustments/FullSizeRender.jpg": b"edit 1",
    f"{EDITS}/DCIM/100APPLE/IMG_0001/Adjustments/Adjustments.plist": b"recipe 1",
    "Media/DCIM/101APPLE/IMG_0001.HEIC": b"original 2",
    f"{EDITS}/DCIM/101APPLE/IMG_0001/Adjustments/FullSizeRender.jpg": b"edit 2",
    "Media/DCIM/100APPLE/IMG_0003.HEIC": b"original 3",
    f"{EDITS}/DCIM/100APPLE/IMG_0003/Adjustments/FullSizeRender.jpg": b"undone 3",
    "Media/DCIM/100APPLE/IMG_0004.HEIC": b"original 4",
    "Media/DCIM/100APPLE/IMG_0004.MOV": b"moving 4",
    f"{EDITS}/DCIM/100APPLE/IMG_0004/Adjustments/FullSizeRender.heic": b"edit 4",
    f"{EDITS}/DCIM/100APPLE/IMG_0004/Adjustments/FullSizeRender.mov": b"moving edit 4",
    "Media/DCIM/100APPLE/IMG_0005.MOV": b"original 5",
    f"{EDITS}/DCIM/100APPLE/IMG_0005/Adjustments/FullSizeRender.mov": b"edit 5",
    "Media/DCIM/100APPLE/IMG_0006.HEIC": b"original 6",
    f"{EDITS}/DCIM/100APPLE/IMG_0006/Adjustments/Adjustments.plist": b"recipe 6",
    f"{EDITS}/{CPL}/AAAA/Adjustments/FullSizeRender.jpg": b"edit 7",
    f"{EDITS}/{CPL}/BBBB/Adjustments/A089CEE0-5BFD-46BB-AA26-CA0FACA494D2.JPG": b"small 8",
    "Media/DCIM/100APPLE/IMG_0009.HEIC": b"original 9",
    "Media/DCIM/100APPLE/IMG_0009.PNG": b"original 10",
    f"{EDITS}/DCIM/100APPLE/IMG_0009/Adjustments/FullSizeRender.jpg": b"edit 10",
    "Media/DCIM/100APPLE/IMG_0011.MOV": b"original 11",
    "Media/DCIM/100APPLE/IMG_0012.JPG": b"original 12",
    f"{EDITS}/DCIM/100APPLE/IMG_0012/Adjustments/FullSizeRender.jpg": b"edit 12",
    "Media/DCIM/100APPLE/IMG_0013.JPG": b"original 13",
    f"{EDITS}/DCIM/100APPLE/IMG_0013/Adjustments/FullSizeRender.jpg": None,
    "Media/DCIM/100APPLE/IMG_0014.JPG": None,
    f"{EDITS}/DCIM/100APPLE/IMG_0014/Adjustments/FullSizeRender.jpg": b"edit 14",
    "Media/DCIM/100APPLE/IMG_0015.JPG": b"original 15",
    "Media/DCIM/100APPLE/IMG_0016.JPG": b"original 16",
    f"{EDITS}/DCIM/100APPLE/IMG_0016/Adjustments/FullSizeRender.jpg": b"edit 16",
    f"{EDITS}/{CPL}/CCCC/Adjustments/FullSizeRender.jpg": None,
}
# What All Photos shows of each, newest first; 8 is only in iCloud, 17 lost, 12 hidden and 16 deleted
SHOWN = {
    15: ("IMG_0015.JPG", b"original 15"), 14: ("IMG_0014.JPG", b"edit 14"), 13: ("IMG_0013.JPG", b"original 13"),
    11: ("IMG_0011.MOV", b"original 11"), 10: ("IMG_0009.jpg", b"edit 10"), 9: ("IMG_0009.HEIC", b"original 9"),
    7: ("AAAA.jpg", b"edit 7"), 6: ("IMG_0006.HEIC", b"original 6"), 5: ("IMG_0005.MOV", b"edit 5"),
    4: ("IMG_0004.HEIC", b"edit 4"), 3: ("IMG_0003.HEIC", b"original 3"), 2: ("IMG_0001.jpg", b"edit 2"),
    1: ("IMG_0001.jpg", b"edit 1"),
}
AS_TAKEN = {6, 13}  # edited, shown as they were taken: the backup hasn't got the edit


class _FakeBackup:
    udid = "test-udid"

    def __init__(self, root: str, encrypted: bool):
        self.backup_dir = root
        self.encrypted = encrypted
        self.files = {}
        for path, contents in FILES.items():
            self.put(path, contents)
        self.photos_db = os.path.join(root, "Photos.sqlite")
        conn = sqlite3.connect(self.photos_db)
        conn.executescript(
            """
            CREATE TABLE ZASSET (Z_PK INTEGER PRIMARY KEY, ZUUID VARCHAR, ZDIRECTORY VARCHAR, ZFILENAME VARCHAR,
                                 ZKIND INTEGER, ZKINDSUBTYPE INTEGER, ZHASADJUSTMENTS INTEGER, ZTRASHEDSTATE INTEGER,
                                 ZHIDDEN INTEGER, ZFAVORITE INTEGER, ZDATECREATED TIMESTAMP);
            CREATE TABLE ZGENERICALBUM (Z_PK INTEGER PRIMARY KEY, ZTITLE VARCHAR, ZKIND INTEGER);
            CREATE TABLE Z_PRIMARYKEY (Z_ENT INTEGER PRIMARY KEY, Z_NAME VARCHAR, Z_SUPER INTEGER, Z_MAX INTEGER);
            CREATE TABLE Z_33ASSETS (Z_33ALBUMS INTEGER, Z_3ASSETS INTEGER, Z_FOK_3ASSETS INTEGER);
            INSERT INTO Z_PRIMARYKEY VALUES (33, 'GenericAlbum', 0, 10);
            INSERT INTO ZGENERICALBUM VALUES (10, 'Trip', 2);
            """
        )
        conn.executemany("INSERT INTO ZASSET VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                         [(pk, f"UUID-{pk}", *row, 700000000 + pk) for pk, row in ASSETS.items()])
        conn.executemany("INSERT INTO Z_33ASSETS VALUES (10, ?, 0)", [(pk,) for pk in IN_ALBUM])
        conn.commit()
        conn.close()

    def put(self, path, contents):
        file_id = self.files[path] = hashlib.sha1(f"CameraRollDomain-{path}".encode()).hexdigest()
        if contents is not None:
            os.makedirs(os.path.join(self.backup_dir, file_id[:2]), exist_ok=True)
            with open(os.path.join(self.backup_dir, file_id[:2], file_id), "wb") as f:
                f.write(contents)

    def get_file(self, relative_path, domain="HomeDomain"):
        if domain != "CameraRollDomain":
            return None
        if relative_path == "Media/PhotoData/Photos.sqlite":
            return self.photos_db if os.path.exists(self.photos_db) else None
        file_id = self.files.get(relative_path)
        path = os.path.join(self.backup_dir, file_id[:2], file_id) if file_id else None
        return path if path and os.path.isfile(path) else None

    def list_files(self, domain=None, path_like=None):
        prefix = (path_like or "%").rstrip("%")
        return [{"hash": h, "domain": "CameraRollDomain", "path": p} for p, h in self.files.items() if p.startswith(prefix)]

    def get_manifest_db(self):
        return None

    def _lookup_file_hash(self, relative_path, _domain):
        return self.files.get(relative_path)

    def sql(self, *statements):
        conn = sqlite3.connect(self.photos_db)
        for statement in statements:
            conn.execute(statement)
        conn.commit()
        conn.close()


class _Edits:
    encrypted: bool

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.backup = _FakeBackup(os.path.join(self._tmp.name, "backup"), self.encrypted)
        self.photos = PhotoExtractor()
        self.out = os.path.join(self._tmp.name, "out")

    def contents(self, file_hash: str) -> bytes:
        with open(self.photos._resolve_file(self.backup, file_hash), "rb") as f:
            return f.read()

    def listed(self, **which) -> dict:
        """{Z_PK: (file name, what its file holds)}, as the screen shows them."""
        return {int(p["uuid"][5:]): (p["filename"], self.contents(p["file_hash"]))
                for p in self.photos.list_photos(self.backup, 0, 100, **which)["photos"]}

    def save(self, **options) -> dict:
        return self.photos.export_photos(self.backup, self.out, options)

    def on_disk(self) -> dict:
        found = {}
        for folder, _, names in os.walk(self.out):
            for name in names:
                with open(os.path.join(folder, name), "rb") as f:
                    found[os.path.relpath(os.path.join(folder, name), self.out).replace(os.sep, "/")] = f.read()
        return found

    # ── Shown ──

    def test_each_is_listed_as_it_looks_on_the_iphone(self):
        self.assertEqual(self.listed(), SHOWN)
        self.assertEqual(self.listed(album_id="__hidden__"), {12: ("IMG_0012.JPG", b"edit 12")})

    def test_the_counts_are_what_is_listed(self):
        page = self.photos.list_photos(self.backup, 0, 1)
        # 8 is only in iCloud, 17's edit was all there was and the folder hasn't got it
        self.assertEqual((page["in_backup"], page["not_in_backup"], page["missing_from_folder"], page["edits_not_in_backup"]),
                         (len(SHOWN), 1, 1, len(AS_TAKEN)))
        self.assertEqual(sum(page["kinds"].values()), len(SHOWN))
        self.assertEqual(self.photos.list_photos(self.backup, 0, 1, album_id=ALBUM)["edits_not_in_backup"], 1)
        self.assertEqual(self.photos.list_photos(self.backup, 0, 1, date_to=978307200 + 700000006)["edits_not_in_backup"], 0)
        overview = StatsComputer(self.photos).compute(self.backup, {})["overview"]
        self.assertEqual((overview["photos_in_backup"], overview["hidden_photos_in_backup"]), (len(SHOWN), 1))

    def test_an_undone_edit_shows_the_original(self):
        self.backup.sql("UPDATE ZASSET SET ZHASADJUSTMENTS = 0 WHERE Z_PK = 1")
        self.assertEqual(self.listed()[1], ("IMG_0001.HEIC", b"original 1"))

    def test_an_edit_two_edited_photos_could_own_is_shown_for_neither(self):
        self.backup.sql("UPDATE ZASSET SET ZHASADJUSTMENTS = 1 WHERE Z_PK = 9")
        listed = self.listed()
        self.assertEqual((listed[9], listed[10]), (("IMG_0009.HEIC", b"original 9"), ("IMG_0009.PNG", b"original 10")))

    def test_ios_26_records_edits_in_another_column(self):
        # 2 is the person's own edit, 3 the camera's; a column left empty is not edited
        self.backup.sql("ALTER TABLE ZASSET RENAME COLUMN ZHASADJUSTMENTS TO ZADJUSTMENTSSTATE",
                        "UPDATE ZASSET SET ZADJUSTMENTSSTATE = CASE WHEN ZADJUSTMENTSSTATE THEN 2 + Z_PK % 2 END")
        self.assertEqual(self.listed(), SHOWN)

    def test_a_library_that_records_no_edits_shows_the_originals(self):
        self.backup.sql("ALTER TABLE ZASSET RENAME COLUMN ZHASADJUSTMENTS TO ZUNKNOWN")
        listed = self.listed()
        self.assertEqual((listed[1], listed[5]), (("IMG_0001.HEIC", b"original 1"), ("IMG_0005.MOV", b"original 5")))

    def test_the_details_say_the_same_as_the_list(self):
        for photo in self.photos.list_photos(self.backup, 0, 100)["photos"]:
            details = self.photos.get_photo_metadata(self.backup, photo["uuid"])
            self.assertEqual([details[key] for key in ("file_hash", "filename")], [photo[key] for key in ("file_hash", "filename")])

    @unittest.skipIf(Image is None, "Pillow is needed")
    def test_the_grid_has_the_iphones_thumbnail_of_an_edit(self):
        buf = io.BytesIO()
        Image.new("RGB", (480, 360), (20, 30, 200)).save(buf, "JPEG")
        for photo in ("DCIM/100APPLE/IMG_0001.HEIC", "DCIM/100APPLE/IMG_0005.MOV", f"{CPL}/AAAA.HEIC"):
            self.backup.put(f"Media/PhotoData/Thumbnails/V2/{photo}/5005.JPG", buf.getvalue())
        hashes = {int(p["uuid"][5:]): p["file_hash"] for p in self.photos.list_photos(self.backup, 0, 100)["photos"]}
        for pk in (1, 5, 7):
            thumb = self.photos.get_thumbnail(self.backup, hashes[pk], 200)
            self.assertEqual(Image.open(io.BytesIO(base64.b64decode(thumb["data"]))).size, (200, 150), pk)

    def test_a_trimmed_video_opens_under_its_own_name(self):
        photo = next(p for p in self.photos.list_photos(self.backup, 0, 100)["photos"] if p["uuid"] == "UUID-5")
        self.photos._name_in_backup = lambda backup, file_hash: next(p for p, h in backup.files.items() if file_hash in (h, f"dcim:{p}"))
        opened = self.photos.get_file_for_app(self.backup, photo["file_hash"])
        self.assertEqual((opened["filename"], opened["openable"]), ("IMG_0005.MOV", True))
        with open(opened["path"], "rb") as f:
            self.assertEqual(f.read(), b"edit 5")

    def test_an_edit_lost_from_the_folder_is_a_lost_photo_in_the_banner(self):
        folder = f"{EDITS}/DCIM/100APPLE/IMG_0013/Adjustments"
        self.assertEqual(backup_files._area("CameraRollDomain", f"{folder}/FullSizeRender.jpg"), "photos")
        self.assertEqual(backup_files._area("CameraRollDomain", f"{folder}/Adjustments.plist"), "other")

    # ── Saved ──

    def test_a_save_of_some_writes_each_as_it_looks_and_nothing_more(self):
        result = self.save(album_id=ALBUM, folder="Trip")
        self.assertEqual(self.on_disk(), {
            "Trip/IMG_0015.JPG": b"original 15", "Trip/IMG_0006.HEIC": b"original 6", "Trip/IMG_0005.MOV": b"edit 5",
            "Trip/IMG_0001.jpg": b"edit 2", "Trip/IMG_0001 (2).jpg": b"edit 1"})  # two photos of one name both come
        self.assertEqual([result[k] for k in ("exported", "originals", "edits_not_in_backup", "errors")], [5, 0, 1, 0])

    def test_a_save_of_everything_keeps_the_originals_beside_the_edits(self):
        result = self.save(album_id=LIBRARY, export_originals_if_edited=True)
        everything = {**SHOWN, 12: ("IMG_0012.JPG", b"edit 12")}
        names = {**{pk: name for pk, (name, _) in everything.items()}, 1: "IMG_0001 (2).jpg"}
        originals = {
            "IMG_0001 (original).HEIC": b"original 2", "IMG_0001 (2) (original).HEIC": b"original 1",
            "IMG_0004 (original).HEIC": b"original 4", "IMG_0005 (original).MOV": b"original 5",
            "IMG_0012 (original).JPG": b"original 12",
            # IMG_0009.HEIC, which wasn't edited, is beside it under its own name
            "IMG_0009 (original).PNG": b"original 10"}
        self.assertEqual(self.on_disk(), {**{names[pk]: data for pk, (_, data) in everything.items()}, **originals})
        # 7's original is only in iCloud and 14's is lost from the folder, so they aren't counted
        self.assertEqual([result[k] for k in ("exported", "originals", "originals_not_copied", "edits_not_in_backup", "errors")],
                         [len(everything), len(originals), 0, len(AS_TAKEN), 0])
        self.assertEqual(result["exported"] + result["originals"], len(self.on_disk()))

    def test_saving_everything_again_adds_nothing(self):
        for structure in ("flat", "by_date"):
            first = self.save(album_id=LIBRARY, export_originals_if_edited=True, folder_structure=structure)
            before = self.on_disk()
            again = self.save(album_id=LIBRARY, export_originals_if_edited=True, folder_structure=structure)
            self.assertEqual(self.on_disk(), before)
            self.assertEqual((again["already_there"], again["originals"]), (first["exported"], first["originals"]))

    def test_nothing_in_the_folder_is_replaced(self):
        # Saved before by a version that took the originals, and a file of their own
        os.makedirs(self.out)
        mine = {"IMG_0004.HEIC": b"original 4", "IMG_0004 (original).HEIC": b"their own picture", "IMG_0001.jpg": b"another"}
        for name, data in mine.items():
            with open(os.path.join(self.out, name), "wb") as f:
                f.write(data)
        result = self.save(album_id=LIBRARY, export_originals_if_edited=True)
        now = self.on_disk()
        self.assertEqual({name: now[name] for name in mine}, mine)
        # 4's original is the one saved before, so there's no second copy of it
        self.assertEqual((now["IMG_0004 (2).HEIC"], [n for n, data in now.items() if data == b"original 4"]), (b"edit 4", ["IMG_0004.HEIC"]))
        self.assertEqual(result["exported"] + result["originals"], len(now) - len(mine) + 1)

    def test_an_original_that_cant_be_copied_is_said_and_its_edit_still_counts(self):
        there = self.photos._source_to_save
        original = self.backup.files["Media/DCIM/100APPLE/IMG_0004.HEIC"]
        self.photos._source_to_save = lambda backup, h: None if h in (original, "dcim:Media/DCIM/100APPLE/IMG_0004.HEIC") else there(backup, h)
        result = self.save(album_id=LIBRARY, export_originals_if_edited=True)
        self.assertEqual((result["errors"], result["originals_not_copied"]), (0, 1))
        self.assertEqual(result["exported"] + result["originals"], len(self.on_disk()))

    def test_photos_picked_by_hand_are_saved_as_they_look(self):
        result = self.save(uuids=["UUID-1", "UUID-6"])
        self.assertEqual(self.on_disk(), {"IMG_0001.jpg": b"edit 1", "IMG_0006.HEIC": b"original 6"})
        self.assertEqual((result["exported"], result["edits_not_in_backup"]), (2, 1))

    # ── An album and the favorites in it ──

    def test_favorites_in_an_album(self):
        page = self.photos.list_photos(self.backup, 0, 100, album_id=ALBUM, favorites=True)
        self.assertEqual([p["uuid"] for p in page["photos"]], ["UUID-5", "UUID-1"])
        self.assertEqual((page["total"], page["in_backup"], page["kinds"]), (2, 2, {"video": 1, "photo": 1}))
        dated = self.photos.list_photos(self.backup, 0, 100, album_id=ALBUM, favorites=True, date_to=978307200 + 700000005)
        self.assertEqual([p["uuid"] for p in dated["photos"]], ["UUID-1"])
        self.assertEqual(self.save(album_id=ALBUM, favorites=True, kind="video")["exported"], 1)
        self.assertEqual(self.on_disk(), {"IMG_0005.MOV": b"edit 5"})


class TestEditsUnencrypted(_Edits, unittest.TestCase):
    encrypted = False


class TestEditsEncrypted(_Edits, unittest.TestCase):
    encrypted = True


if __name__ == "__main__":
    unittest.main()
