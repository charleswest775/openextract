"""
A chat saved as a PDF: what a page can't show goes in a folder beside it.

Videos, recordings and documents used to be only a label in the PDF, and people
who saved a chat to keep one of them lost it. What must hold, for Messages and
WhatsApp alike:

  * each such file is copied as it is into "<the PDF's name>_attachments", and
    its place in the PDF names it; photos are in the PDF, and aren't copied;
  * with only words and photos there's no folder: one file, as before;
  * until the PDF is there the folder's name says it's unfinished, so a save
    that's cut short never leaves half a chat's files looking like all of them;
  * nothing that was there is written over, and a save that can't go on takes
    back what it copied;
  * a file that isn't in the backup, or can't be read, is said as such.

Electron prints the PDF and gives the folder its name (scripts/pdf-export.test.mjs).
"""

import os
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]
import messages  # noqa: E402
from messages import PdfFolder  # noqa: E402
from test_save_write_failures import MB, NO_ROOM, Saver, SmallDisk, stops  # noqa: E402

UNFINISHED = ".1a2b3c4d.partial"
NAME = "Mom, Jan 1 2026"
KINDS = {".mov": ("video/quicktime", "video"), ".opus": ("audio/ogg", "audio"), ".pdf": ("application/pdf", "document")}


class Chat(Saver):
    """A chat saved as a PDF: its page in ``staging``, the PDF's own folder ``out``."""

    def __init__(self, source, tmp):
        super().__init__(source, tmp)
        self.staging = tmp / "staging"
        self.staging.mkdir()
        self.folder = self.out / f"{NAME}_attachments"

    def send(self, name, data=None, **more):
        """``add``, for a file of any kind."""
        att = self.add(name, data, **more)
        mime, kind = KINDS.get(os.path.splitext(name)[1], (att["mime_type"], "image"))
        att["mime_type"] = mime
        self.chats[more.get("chat", 1)][-1]["message_type"] = kind if self.whatsapp else "normal"
        return att

    def pdf(self, unfinished="", chats=None, **more):
        """Save as the app does: one chat, or ``chats`` in one file."""
        beside = PdfFolder(str(self.out), unfinished)
        if chats:
            return self.extractor.export_conversations(
                self.backup, chats, {c: f"Person {c}" for c in chats}, {}, "pdf_source", str(self.staging),
                mode="merged", beside=beside, **more)
        return self.extractor.export_conversation(self.backup, 1, {}, "pdf_source", str(self.staging),
                                                  display_name="Mom", beside=beside, **more)

    def page(self, result):
        return Path(result.get("file") or result["files"][0]).read_text(encoding="utf-8")

    def names(self, folder=None):
        return sorted(p.name for p in (folder or self.folder).iterdir())


@pytest.fixture(params=["messages", "whatsapp"])
def chat(request, tmp_path):
    return Chat(request.param, tmp_path)


def test_videos_recordings_and_documents_go_in_a_folder_and_their_place_names_them(chat):
    chat.send("IMG_1.jpg", image="JPEG")
    chat.send("clip.mov", b"a video")
    chat.send("note.opus", b"a recording")
    chat.send("Venue shortlist.pdf", b"%PDF a document")
    result = chat.pdf()
    p = chat.prefix
    assert chat.names() == sorted([f"{p}2-clip.mov", f"{p}3-note.opus", f"{p}4-Venue shortlist.pdf"])
    assert (chat.folder / f"{p}4-Venue shortlist.pdf").read_bytes() == b"%PDF a document"
    assert result["media_folder"] == str(chat.folder)
    assert (result["failed_files"], result["files_not_in_backup"]) == (0, 0)
    page = chat.page(result)
    for name in chat.names():
        assert f'<div class="attachment-link">Saved as {name} in the “{NAME}_attachments” folder</div>' in page
    assert page.count("<img ") == 1 and page.count("Saved as") == 3, "the photo is on the page, and nowhere else"
    # Dated when they were sent, as the web page's are
    assert os.path.getmtime(chat.folder / f"{p}2-clip.mov") == pytest.approx(1767258120)  # 2026-01-01 09:02 UTC


def test_only_words_and_photos_is_one_file(chat):
    chat.send("IMG_1.jpg", image="JPEG")
    chat.chats[1].append({**chat.chats[1][0], "message_id": 9, "text": "hello", "has_attachments": False,
                          "message_type": "text", "attachments": []})
    result = chat.pdf(UNFINISHED)
    assert "media_folder" not in result
    assert list(chat.out.iterdir()) == []


def test_the_folder_is_called_unfinished_until_the_pdf_is_there(chat):
    chat.send("clip.mov", b"a video")
    result = chat.pdf(UNFINISHED)
    assert [p.name for p in chat.out.iterdir()] == [f"{NAME}_attachments{UNFINISHED}"]
    # The name it gets, in the answer and in the PDF
    assert result["media_folder"] == str(chat.folder)
    assert UNFINISHED not in chat.page(result)


@pytest.mark.parametrize("there", [f"{NAME}.pdf", f"{NAME}_attachments"])
def test_a_name_thats_taken_is_left_alone_and_the_pdf_and_folder_still_match(chat, there):
    (chat.out / there).mkdir()
    (chat.out / there / "mine.txt").write_text("mine")
    chat.send("clip.mov", b"a video")
    result = chat.pdf()
    assert Path(result["file"]).stem == f"{NAME} (2)"
    assert Path(result["media_folder"]).name == f"{NAME} (2)_attachments"
    assert f"“{NAME} (2)_attachments” folder" in chat.page(result)
    assert chat.names(chat.out / there) == ["mine.txt"]


def test_a_file_that_isnt_there_or_cant_be_read_is_said_as_such_and_counted_once(chat):
    chat.send("gone.mov", in_backup=False)
    chat.send("bad.opus", in_backup=False, available=True)  # the backup lists it, but it can't be had
    chat.chats[1].append(chat.chats[1][0])
    result = chat.pdf()
    page = chat.page(result)
    assert "Video not in this backup: gone.mov" in page
    assert "couldn&#x27;t be read: bad.opus" in page
    assert "Saved as" not in page
    assert (result["failed_files"], result["files_not_in_backup"]) == (1, 1)
    assert "media_folder" not in result and list(chat.out.iterdir()) == []


def test_a_photo_that_cant_be_drawn_is_saved_beside_it_like_any_other_file(chat):
    chat.send("odd.jpg", b"not a picture this computer can open")
    result = chat.pdf()
    assert chat.names() == [f"{chat.prefix}1-odd.jpg"]
    page = chat.page(result)
    assert f"{chat.image_word}: odd.jpg" in page and "couldn" not in page and "Saved as" in page
    assert result["failed_files"] == 0


def test_everything_in_one_file_has_one_folder(chat):
    chat.send("clip.mov", b"a video", chat=1)
    chat.send("clip.mov", b"another", chat=2)
    result = chat.pdf(chats=[1, 2])
    name = "all_whatsapp_chats" if chat.whatsapp else "all_conversations"
    assert result["media_folder"] == str(chat.out / f"{name}_attachments")
    assert chat.names(chat.out / f"{name}_attachments") == [f"{chat.prefix}1-clip.mov", f"{chat.prefix}2-clip.mov"]


def test_each_pdf_of_a_chat_split_by_year_has_its_own_folder(chat):
    chat.send("old.mov", b"a video")
    chat.send("new.mov", b"a video")
    chat.chats[1][0]["date"] = "2024-06-01T12:00:00+00:00"
    for year, file in (("2024", "1-old.mov"), ("2026", "2-new.mov")):
        result = chat.pdf(part={"from": f"{year}-01", "to": f"{year}-12", "label": year, "undated": False, "messages": 1})
        folder = Path(result["media_folder"])
        assert folder.name == f"{Path(result['file']).stem}_attachments" and year in folder.name
        assert chat.names(folder) == [chat.prefix + file]


def test_a_file_sent_twice_is_copied_once(chat):
    chat.send("clip.mov", b"a video")
    chat.chats[1].append(chat.chats[1][0])
    assert chat.page(chat.pdf()).count("Saved as") == 2
    assert len(chat.names()) == 1


def test_no_room_where_its_being_saved_stops_it_and_takes_back_what_it_copied(chat, monkeypatch):
    for n in range(4):
        chat.send(f"clip{n}.mov", os.urandom(MB))
    (chat.out / "mine.txt").write_text("mine")
    SmallDisk(monkeypatch, chat.out, int(2.7 * MB))
    # The chosen folder is full, not this computer, where the page is made
    stops(NO_ROOM, lambda: chat.pdf(UNFINISHED))
    assert chat.names(chat.out) == ["mine.txt"]


def test_a_folder_taken_away_while_it_copies_isnt_made_again(chat, monkeypatch):
    """The app gave up waiting and removed it, or its drive was unplugged: the files in it before are gone too."""
    for n in range(3):
        chat.send(f"clip{n}.mov", b"a video")
    copy, copied = messages.copy_whole, []

    def copy_then_lose(src, dest):
        copy(src, dest)
        copied.append(dest)
        for path in copied:
            os.remove(path)
        os.rmdir(os.path.dirname(dest))

    monkeypatch.setattr(messages, "copy_whole", copy_then_lose)
    stops("The save couldn't finish", lambda: chat.pdf(UNFINISHED))
    assert len(copied) == 1 and list(chat.out.iterdir()) == []
