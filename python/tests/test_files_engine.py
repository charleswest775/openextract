"""The engine's Files calls (python/files_app.py): the list, a copy to open, and the saves.

test_rpc_contract.py runs the same calls through the engine's JSON-RPC, plain and encrypted.
"""

import os
import sys
from datetime import datetime
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parent))
import files_backup as fb  # noqa: E402
import files_app  # noqa: E402
import whatsapp_backup as wb  # noqa: E402

pytestmark = pytest.mark.skipif(fb.library_problem() is not None, reason=str(fb.library_problem()))


def _open(folder, password=None):
    from ios_backup_core.backup import open_local_backup
    return open_local_backup(str(folder), password=password)


@pytest.fixture
def backup(tmp_path):
    accessor = _open(fb.make_encrypted(tmp_path / "backup", fb.build()), fb.PASSWORD)
    yield accessor
    accessor.cleanup()


@pytest.fixture
def engine():
    return files_app.FilesExtractor()


def _tree(folder):
    return sorted(p.relative_to(folder).as_posix() for p in Path(folder).rglob("*") if p.is_file())


def test_save_all_keeps_the_iphones_folders_and_dates(engine, backup, tmp_path):
    seen = []
    result = engine.export_files(backup, str(tmp_path / "out"), on_progress=lambda *a: seen.append(a))
    folder = Path(result["path"])
    assert folder == tmp_path / "out" / "Files"
    assert (result["count"], result["failed"], result["unreadable"], result["missing_from_folder"],
            result["recently_deleted"]) == (len(fb.LISTED), 0, 0, 0, 1)
    assert _tree(folder) == sorted([
        "empty.txt", "Lease agreement.pdf", "Downloads/50%_off_ June_ (1).txt", "Downloads/Parking permit.pdf",
        "Downloads/setup.exe", "Trips/Budget.csv", "Trips/Lisbon/Itinerary.txt", "Trips/Lisbon/itinerary (2).txt",
        "Trips/Lisbon/README", "Recently Deleted/Old drafts/Draft 1.txt",
    ])
    lease = folder / "Lease agreement.pdf"
    assert lease.read_bytes() == fb.CONTENTS["Lease agreement.pdf"]
    assert datetime.fromtimestamp(lease.stat().st_mtime, fb.MODIFIED.tzinfo) == fb.MODIFIED
    assert not os.access(lease, os.X_OK) or os.name == "nt"
    assert seen[0] == (0, len(fb.LISTED), 0) and seen[-1] == (len(fb.LISTED), len(fb.LISTED), 0)
    # Again: a second folder, and the first is as it was
    before = _tree(folder)
    assert Path(engine.export_files(backup, str(tmp_path / "out"))["path"]).name == "Files (2)"
    assert _tree(folder) == before


def test_saving_what_the_screen_shows(engine, backup, tmp_path):
    ids = [fb.file_id("Trips/Budget.csv"), fb.file_id("Trips/Lisbon/README")]
    result = engine.export_files(backup, str(tmp_path), file_ids=ids, in_folder=True)
    assert _tree(tmp_path / "Files") == ["Trips/Budget.csv", "Trips/Lisbon/README"] and result["count"] == 2


def test_saving_one_file_goes_straight_into_the_folder(engine, backup, tmp_path):
    out = tmp_path / "out"
    out.mkdir()
    (out / "Budget.csv").write_text("someone's own file")
    result = engine.export_files(backup, str(out), file_ids=[fb.file_id("Trips/Budget.csv")])
    assert Path(result["path"]) == out / "Budget (2).csv"
    assert (out / "Budget.csv").read_text() == "someone's own file"
    # Saved again, it's already there: no third copy
    assert Path(engine.export_files(backup, str(out), file_ids=[fb.file_id("Trips/Budget.csv")])["path"]) == out / "Budget (2).csv"


@pytest.mark.parametrize("ids", [[], ["nope"], [None, 3], [wb.file_id("AppDomain-com.example.player", "Documents/Movie.txt")]])
def test_only_listed_files_are_saved(engine, backup, tmp_path, ids):
    assert engine.export_files(backup, str(tmp_path / "out"), file_ids=ids) == {"error": files_app.NOT_FOUND}
    assert not (tmp_path / "out").exists()


def test_a_copy_to_open(engine, backup):
    got = engine.get_file(backup, fb.file_id("Lease agreement.pdf"))
    assert Path(got["path"]).read_bytes() == fb.CONTENTS["Lease agreement.pdf"]
    assert (got["filename"], got["openable"], got["size"]) == ("Lease agreement.pdf", True, len(fb.CONTENTS["Lease agreement.pdf"]))
    assert not str(got["path"]).startswith(backup.backup_dir)
    assert engine.get_file(backup, fb.file_id("Downloads/setup.exe"))["openable"] is False  # a program: only shown
    for wrong in ("nope", None, 7, ["x"]):
        assert engine.get_file(backup, wrong) == {"error": files_app.NOT_FOUND}


def test_one_missing_file_is_counted_and_the_rest_are_saved(engine, tmp_path):
    folder = fb.make_encrypted(tmp_path / "backup", fb.build())
    gone = fb.file_id("Lease agreement.pdf")
    (folder / gone[:2] / gone).unlink()
    backup = _open(folder, fb.PASSWORD)
    try:
        result = engine.export_files(backup, str(tmp_path / "out"))
        assert (result["count"], result["missing_from_folder"]) == (len(fb.LISTED) - 1, 1)
        alone = engine.export_files(backup, str(tmp_path / "one"), file_ids=[gone], in_folder=True)
        assert alone == {"error": files_app.MISSING_FROM_FOLDER, "empty_reason": "missing_from_folder"}
        assert not (tmp_path / "one" / "Files").exists()
        assert engine.get_file(backup, gone) == alone
    finally:
        backup.cleanup()


def test_nothing_in_files(engine, tmp_path):
    backup = _open(wb.make_minimal_plain(tmp_path / "backup", {("HomeDomain", "x"): b"x"}))
    assert engine.list_files(backup) == {"files": [], "empty_reason": "no_files"}
    assert engine.export_files(backup, str(tmp_path / "out")) == {"error": files_app.NOTHING_TO_SAVE, "empty_reason": "no_files"}
    assert not (tmp_path / "out").exists()


@pytest.mark.parametrize("name, safe", [
    ("..", "Untitled"), ("a/../../b.txt", "b.txt"), ("..\\..\\x.txt", "x.txt"), ("CON.txt", "_CON.txt"),
    ("Report.", "Report"), ("Plan\u202efdp.exe", "Planfdp.exe"), ("Été.pdf", "Été.pdf"),
])
def test_names_are_safe_everywhere(name, safe):
    assert files_app.safe_name(name) == safe


def test_a_folder_named_dot_dot_stays_inside(engine, tmp_path):
    backup = _open(wb.make_minimal_plain(tmp_path / "backup", {(fb.DOMAIN, f"{fb.STORAGE}/../../out.txt"): b"x"}))
    result = engine.export_files(backup, str(tmp_path / "out"))
    assert all(Path(f).resolve().is_relative_to((tmp_path / "out" / "Files").resolve()) for f in result["files"])
