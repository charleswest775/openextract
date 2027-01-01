"""
The screens work while a save runs: between two files or messages of it, the engine answers what they ask for.

It does one thing at a time. During a save of all photos a click on a person showed nothing until the
save was over, minutes or hours later (Charles, 2027-01-01). Whatever is asked in the middle of a save, the
save must write the very same files, and the answers must be the ones given without it.
"""

import io
import json
import os
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
import export_progress  # noqa: E402
from rpc_contract_support import generated_backup, load_engine_module  # noqa: E402


class Engine:
    """The engine in this process. ``asked`` is sent in, a few at a time, at every step of a save."""

    def __init__(self, module, monkeypatch, tmp_path):
        self.out = io.StringIO()
        monkeypatch.setattr(module, "_rpc_out", self.out)
        monkeypatch.setattr(module, "_LOG_PATH", str(tmp_path / "engine.log"))
        monkeypatch.setattr(module, "_NEXT_WITHIN_SECONDS", 0)
        self.server = module.SidecarServer()
        self.steps = 0

    def call(self, method, **params):
        answer = self.server.handle_request({"id": 0, "method": method, "params": params})
        assert "error" not in answer, (method, answer)
        return answer["result"]

    def during(self, asked: list, save, each=2, once=False) -> dict:
        """``save()``, with ``asked`` (method, params) going round at every step, or only ``once``; {which of them: its answers}."""
        self.out.truncate(0)
        self.out.seek(0)
        self.steps = 0

        def step():
            for n in range(each if not once or self.steps * each < len(asked) else 0):
                i = (self.steps * each + n) % len(asked)
                method, params = asked[i]
                self.server._requests.put(json.dumps({"id": f"{i}", "method": method, "params": params}))
            self.steps += 1
            self.server._answer_meanwhile()

        export_progress.between_steps(step)
        try:
            save()
        finally:
            export_progress.between_steps()
        answers: dict = {}
        for line in self.out.getvalue().splitlines():
            message = json.loads(line)
            if "id" in message:
                assert "error" not in message, (asked[int(message["id"])], message)
                answers.setdefault(int(message["id"]), []).append(message["result"])
        return answers


@pytest.fixture(scope="module")
def module():
    return load_engine_module()


@pytest.fixture(params=["maren-ios26-plain", "maren-ios26-encrypted"])
def phone(request, module, monkeypatch, tmp_path):
    item, folder = generated_backup(f"syn-{request.param}" if not request.param.startswith("syn-") else request.param)
    engine = Engine(module, monkeypatch, tmp_path)
    opened = engine.call("open_backup", udid=folder.name, password=item.password, backup_dir=str(folder))
    assert opened["status"] == "open"
    engine.udid = folder.name
    yield engine
    engine.server.backup_manager.close_backup(folder.name)


def tree(folder: Path) -> dict:
    return {p.relative_to(folder).as_posix(): p.read_bytes() for p in sorted(folder.rglob("*")) if p.is_file()}


def asked_of(engine) -> list:
    """What every screen asks for, as (method, params)."""
    u = {"udid": engine.udid}
    chats = engine.call("list_conversations", **u)["conversations"]
    biggest = max(chats, key=lambda c: c["message_count"])["chat_id"]
    photos = engine.call("list_photos", offset=0, limit=40, **u)["photos"]
    asked = [
        ("list_conversations", u), ("get_messages", {**u, "chat_id": biggest, "offset": 0, "limit": 50}),
        ("get_messages", {**u, "chat_id": chats[-1]["chat_id"], "offset": 0, "limit": 50}), ("search_messages", {**u, "query": "the"}),
        ("list_photos", {**u, "offset": 0, "limit": 100}), ("list_albums", u), ("list_photo_people", u),
        ("list_voicemails", {**u, "include_deleted": True}), ("list_calls", {**u, "offset": 0, "limit": 100}), ("list_contacts", u),
        ("list_notes", u), ("get_backup_stats", u), ("list_calendars", u), ("check_voicemail", u),
        ("list_chat_media", {**u, "source": "messages", "chat_id": biggest}),
        *(("get_photo_thumbnail", {**u, "file_hash": p["file_hash"], "size": 200}) for p in photos[::8]),
        *(("get_photo", {**u, "file_hash": p["file_hash"]}) for p in photos[1::20]),
    ]
    whatsapp = engine.call("list_whatsapp_chats", **u).get("conversations") or []
    if whatsapp:
        asked += [("list_whatsapp_chats", u), ("get_whatsapp_messages", {**u, "chat_id": whatsapp[0]["chat_id"], "offset": 0, "limit": 50}),
                  ("search_whatsapp_messages", {**u, "query": "a"})]
    return asked


def saves_of(engine) -> dict:
    """Every save with more than a step to it, by name: (method, params)."""
    u = {"udid": engine.udid}
    chats = [c["chat_id"] for c in engine.call("list_conversations", **u)["conversations"]]
    whatsapp = [c["chat_id"] for c in engine.call("list_whatsapp_chats", **u).get("conversations") or []]
    calls = [c["call_id"] for c in engine.call("list_calls", offset=0, limit=50, **u)["calls"]]
    voicemails = [v["id"] for v in engine.call("list_voicemails", include_deleted=True, **u)["voicemails"]]
    saves = {
        "photos": ("export_photos", {"options": {"album_id": "__library__", "folder_structure": "by_album", "folder": "Photos", "format": "jpeg"}}),
        "messages, a page each": ("export_conversations", {"chat_ids": chats, "format": "html", "mode": "separate"}),
        "messages, one spreadsheet": ("export_conversations", {"chat_ids": chats, "format": "csv", "mode": "merged"}),
        "pictures of chats": ("save_chat_pictures", {"chat_ids": chats}),
        "a person": ("export_person", {"format": "html", "display_name": "Someone", "chat_ids": chats[:3], "call_ids": calls, "voicemail_ids": voicemails}),
        "voicemails": ("export_voicemails", {}),
        "notes": ("export_notes", {"format": "html"}),
    }
    if whatsapp:
        saves["whatsapp"] = ("export_whatsapp_chats", {"chat_ids": whatsapp, "format": "html", "mode": "separate"})
    if (engine.call("list_voice_memos", **u).get("recordings") or engine.call("list_voice_memos", **u).get("memos")):
        saves["voice memos"] = ("export_voice_memos", {})
    return saves


def test_every_save_writes_the_same_files_whatever_is_asked_meanwhile(phone, tmp_path):
    asked = asked_of(phone)
    # The second time: a thumbnail kept from the first is given without its size
    alone = [[json.dumps(phone.call(m, **p), sort_keys=True) for _ in range(2)][1] for m, p in asked]
    for name, (method, params) in saves_of(phone).items():
        def save(where):
            (tmp_path / where).mkdir()
            return phone.call(method, udid=phone.udid, output_dir=str(tmp_path / where), **params)

        first, second = save(f"{name} 1"), save(f"{name} 2")
        answers = phone.during(asked, lambda: save(f"{name} 3"))
        one, two, three = (tree(tmp_path / f"{name} {n}") for n in (1, 2, 3))
        assert one and list(three) == list(one), name
        # What's different each time anyway, such as the time a page was made
        changing = {path for path in one if one[path] != two.get(path)}
        assert [p for p in one if p not in changing and one[p] != three[p]] == [], name
        assert first.get("errors") == second.get("errors")
        assert phone.steps > 1 and answers, name
        wrong = [asked[i] for i, results in answers.items() if any(json.dumps(r, sort_keys=True) != alone[i] for r in results)]
        assert wrong == [], name


def test_a_photo_opened_during_a_save_stays(phone, tmp_path):
    """From an encrypted backup it's a decrypted copy, and a save deletes each copy once it has saved it."""
    photos = phone.call("list_photos", udid=phone.udid, offset=0, limit=200)["photos"]
    asked = [("get_photo_path", {"udid": phone.udid, "file_hash": p["file_hash"]}) for p in photos[-3:]]
    answers = phone.during(asked, lambda: phone.call("export_photos", udid=phone.udid, output_dir=str(tmp_path / "out"), options={}), each=1, once=True)
    paths = {r["path"] for results in answers.values() for r in results}
    assert len(paths) == 3 and all(os.path.isfile(p) for p in paths)


def test_what_isnt_for_a_screen_waits_for_the_save_and_nothing_is_lost(module, monkeypatch, tmp_path):
    engine = Engine(module, monkeypatch, tmp_path)
    done = []

    def long_save(params):
        progress = export_progress.ExportProgress(None, 3)
        for n in range(3):
            progress.update(n, 0)
            done.append(f"file {n}")
        return "saved"

    engine.server.methods.update({
        "export_photos": long_save, "list_photos": lambda p: done.append("list_photos") or "listed",
        "open_backup": lambda p: done.append("open_backup") or "opened", "export_notes": lambda p: done.append("export_notes") or "saved",
    })
    lines = [{"id": 1, "method": "export_photos"}, {"id": 2, "method": "open_backup"}, {"id": 3, "method": "list_photos"},
             {"id": 4, "method": "export_notes"}, {"id": 5, "method": "list_photos"}]
    monkeypatch.setattr(sys, "stdin", io.StringIO("".join(json.dumps(r) + "\n" for r in lines) + "not json\n"))
    # All of them are there before the save's first step
    monkeypatch.setattr(module.threading, "Thread", lambda target, **_: type("Now", (), {"start": staticmethod(target)}))
    engine.server.run()
    assert done == ["list_photos", "list_photos", "file 0", "file 1", "file 2", "open_backup", "export_notes"]
    sent = [json.loads(line) for line in engine.out.getvalue().splitlines()][1:]
    # Each one answered out of turn is announced first, for the app to time it and not the save
    assert [(m.get("method"), m["params"]["id"]) if "params" in m else m["id"] for m in sent] == \
        [("engine.on", 3), 3, ("engine.on", 5), 5, 1, 2, 4, None]


def test_a_save_goes_on_however_much_is_asked(module, monkeypatch, tmp_path):
    engine = Engine(module, monkeypatch, tmp_path)
    monkeypatch.setattr(module, "_MEANWHILE_SECONDS", 0.05)
    asked = []

    def list_photos(params):
        asked.append(1)
        engine.server._requests.put(json.dumps({"id": 1, "method": "list_photos"}))  # always one more
        return "listed"

    engine.server.methods["list_photos"] = list_photos
    engine.server._requests.put(json.dumps({"id": 1, "method": "list_photos"}))
    engine.server._answer_meanwhile()
    assert asked and not engine.server._requests.empty()


def test_only_reading_is_for_a_screen(module, monkeypatch, tmp_path):
    """Every method is one or the other on purpose: one that writes, or opens a backup, mustn't run inside a save."""
    methods = Engine(module, monkeypatch, tmp_path).server.methods
    waits = {m for m in methods if not module._is_for_a_screen({"method": m})}
    assert waits == {m for m in methods if m.startswith(("export_", "save_", "write_", "backup."))} | {
        "open_backup", "validate_password", "check_backup_files", "plan_pdf_parts"}
