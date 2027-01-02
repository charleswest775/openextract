"""A copy of the generated test persona's backup with a photo edited on the iPhone and a hidden one, for
the end-to-end suite "photo-edits".

IMG_0001, 800 by 600, is cropped to a square of 400 and turned purple. As on an iPhone, the original stays where
it is, the edit is under Media/PhotoData/Mutations, and the library says the photo is edited. IMG_0004, which was
in Recently Deleted, is in Hidden instead.
"""

import io
import sqlite3
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

from PIL import Image, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent))
import whatsapp_backup as wb  # noqa: E402

UDID = "00008130-00E5D17EDF070001"
DOMAIN = "CameraRollDomain"
LIBRARY = "Media/PhotoData/Photos.sqlite"
PHOTO = "DCIM/100APPLE/IMG_0001.JPG"


def make_copy(source: Path, target: Path) -> Path:
    """``target``: ``source``, an unencrypted backup of the test persona, with the edit and the hidden photo."""
    def read(path: str) -> bytes:
        file_id = wb.file_id(DOMAIN, path)
        return (Path(source) / file_id[:2] / file_id).read_bytes()

    with Image.open(io.BytesIO(read(f"Media/{PHOTO}"))) as original:
        edit = ImageOps.colorize(ImageOps.grayscale(original.crop((200, 100, 600, 500))), (40, 0, 60), (240, 200, 255))
    out = io.BytesIO()
    edit.save(out, "JPEG", quality=90)
    with tempfile.TemporaryDirectory() as folder:
        library = Path(folder) / "Photos.sqlite"
        library.write_bytes(read(LIBRARY))
        conn = sqlite3.connect(library)
        conn.create_function("NSCoreDataTriggerUpdateAffectedObjectValue", -1, lambda *_: None)  # the iPhone's, which its triggers call
        columns = {c[1] for c in conn.execute("PRAGMA table_info(ZASSET)")}
        flag = "ZADJUSTMENTSSTATE" if "ZADJUSTMENTSSTATE" in columns else "ZHASADJUSTMENTS"
        conn.execute(f"UPDATE ZASSET SET {flag} = 2, ZWIDTH = 400, ZHEIGHT = 400 WHERE ZFILENAME = 'IMG_0001.JPG'")
        conn.execute("UPDATE ZASSET SET ZTRASHEDSTATE = 0, ZHIDDEN = 1 WHERE ZFILENAME = 'IMG_0004.JPG'")
        conn.commit()
        conn.execute("PRAGMA journal_mode = DELETE")
        conn.close()
        files = {(DOMAIN, LIBRARY): library.read_bytes(),
                 (DOMAIN, f"Media/PhotoData/Mutations/{PHOTO[:-4]}/Adjustments/FullSizeRender.jpg"): out.getvalue()}
    return wb.make_plain_copy(source, target, SimpleNamespace(files=files), udid=UDID, device_name="Edited photos")
