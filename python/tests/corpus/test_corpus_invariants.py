"""Invariants that must hold for every backup in the corpus.

Each test compares what the sidecar returns over JSON-RPC with the raw SQLite
data, read independently by ``raw_backup.RawBackup``. The tests don't need to
know what's *in* a backup: they check that nothing is silently dropped, that
screens agree with each other, and that no value is impossible.
"""

import base64
import hashlib
import os
import shutil
import unicodedata
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from corpus.facts import parse_iso
from corpus_runtime import ItemContext
from sidecar_client import SidecarClient, SidecarError

pytestmark = pytest.mark.corpus

SMS = ("HomeDomain", "Library/SMS/sms.db")
ADDRESS_BOOK = ("HomeDomain", "Library/AddressBook/AddressBook.sqlitedb")
CALL_HISTORY = ("HomeDomain", "Library/CallHistoryDB/CallHistory.storedata")
NOTE_STORE = ("AppDomainGroup-group.com.apple.notes", "NoteStore.sqlite")
PHOTOS = ("CameraRollDomain", "Media/PhotoData/Photos.sqlite")
VOICEMAIL = ("HomeDomain", "Library/Voicemail/voicemail.db")
SAFARI = ("HomeDomain", "Library/Safari/History.db")
WHATSAPP = ("AppDomainGroup-group.net.whatsapp.WhatsApp.shared", "ChatStorage.sqlite")
PODCASTS = ("AppDomainGroup-243LU875E5.groups.com.apple.podcasts", "Documents/MTLibrary.sqlite")
CALENDAR = ("HomeDomain", "Library/Calendar/Calendar.sqlitedb")
# Voice Memos' database: the app group's on current iOS, MediaDomain's on iOS 12 to 16 (see _voice_memos_db).
VOICE_MEMOS = ("AppDomainGroup-group.com.apple.VoiceMemos.shared", "Recordings/CloudRecordings.db")
VOICE_MEMOS_MEDIA = ("MediaDomain", "Media/Recordings/CloudRecordings.db")
# ZGENERICALBUM kinds the Photos app keeps for itself and never shows: the progress-sync,
# progress-ota-restore and progress-fs-import albums, and the library's root folders.
PHOTOS_INTERNAL_ALBUM_KINDS = {3571, 3572, 3573, 3998, 3999}

EARLIEST = datetime(2007, 6, 29, tzinfo=timezone.utc)  # first iPhone
ATTACHMENT_SAMPLE = 200
TEXT_RESIDUE = ("￼", "streamtyped", "NSAttributedString", "NSMutableString", "__kIM")
READ_ONLY_COPY_LIMIT = 256 * 1024 * 1024  # bigger backups take too long to copy


def _latest(ctx) -> datetime:
    return (ctx.backup_date or datetime.now(timezone.utc)) + timedelta(days=1)


def _sample(values, limit=5):
    values = list(values)
    return f"{values[:limit]}{' …' if len(values) > limit else ''} ({len(values)} total)"


def _readable(text: str) -> str:
    """Text without hidden characters: Teams fills ZADDRESS with control characters around the name."""
    kept = "".join(
        c for c in text
        if c == "‍" or (unicodedata.category(c) not in ("Cc", "Cf", "Co", "Cs", "Cn") and c != "�")
    )
    return " ".join(kept.split())


# ── opening the backup ───────────────────────────────────────────────────────


def test_backup_is_listed(ctx):
    listed = ctx.client.call("list_backups", {"path": str(ctx.item.unpack_dir())})
    backups = [b for b in listed.get("backups", []) if b.get("udid") == ctx.udid]
    assert backups, f"list_backups didn't find {ctx.udid}: {listed}"
    info = backups[0]
    assert info.get("product_version") == ctx.item.ios
    if ctx.item.product_type:
        assert info.get("product_type") == ctx.item.product_type
    assert bool(info.get("encrypted")) == ctx.item.encrypted
    # Every corpus backup is complete, so none may be marked "Didn't finish" (OE-31).
    assert info.get("unfinished") is False, f"complete backup marked unfinished: {info.get('unfinished_signs')}"


def test_password_handling(ctx):
    if not ctx.item.encrypted:
        pytest.skip("not encrypted")
    params = {"udid": ctx.udid, "backup_dir": str(ctx.backup_dir)}
    with SidecarClient() as fresh:
        assert fresh.call("open_backup", params).get("status") == "password_required"
        wrong = fresh.call("validate_password", {**params, "password": "definitely-not-the-password"})
        assert wrong.get("valid") is False and wrong.get("error")
        if ctx.item.password:
            assert fresh.call("validate_password", {**params, "password": ctx.item.password}).get("valid") is True
        assert not fresh.protocol_errors


def test_backup_opens(ctx):
    ctx.require_open()
    assert ctx.open_result["status"] == "open"


def test_every_listed_file_is_in_the_folder(ctx):
    # A finished backup has every file it lists, so the app's "files missing from this backup's
    # folder" strip never shows for one (OE-102 was a folder that didn't).
    ctx.require_open()
    result = ctx.rpc("check_backup_files")
    assert result["listed"] > 0, result
    assert result["missing"] == 0, result


# ── nothing reports an error for data that exists ───────────────────────────


def test_no_extractor_errors(ctx):
    ctx.require_open()
    raw = ctx.raw
    checks = [
        ("list_conversations", lambda: ctx.conversations_result, SMS),
        ("list_calls", lambda: ctx.calls_result, CALL_HISTORY),
        ("list_photos", lambda: ctx.photos_result, PHOTOS),
        ("list_albums", lambda: ctx.albums_result, PHOTOS),
        ("list_notes", lambda: ctx.notes_result, NOTE_STORE),
        ("list_voicemails", lambda: ctx.voicemails_result, VOICEMAIL),
        ("list_browser_history", lambda: ctx.browser_result, SAFARI),
        ("list_whatsapp_chats", lambda: ctx.whatsapp_result, WHATSAPP),
        ("list_podcasts", lambda: ctx.podcasts_result, PODCASTS),
        ("list_podcast_episodes", lambda: ctx.podcast_episodes_result, PODCASTS),
        ("list_voice_memos", lambda: ctx.voice_memos_result, VOICE_MEMOS),
        ("list_calendars", lambda: ctx.calendars_result, CALENDAR),
        ("list_calendar_events", lambda: ctx.calendar_events_result, CALENDAR),
    ]
    problems = []
    for method, fetch, (domain, path) in checks:
        # An empty photo library legitimately falls back to the DCIM scan.
        if method == "list_photos":
            present = _has_photo_assets(ctx)
        elif method == "list_voice_memos":
            present = raw.has_file(*VOICE_MEMOS) or raw.has_file(*VOICE_MEMOS_MEDIA)
        else:
            present = raw.has_file(domain, path)
        try:
            result = fetch()
        except SidecarError as e:
            problems.append(f"{method} raised {e}")
            continue
        error = result.get("error") or result.get("fallback_reason")
        if error and present:
            problems.append(f"{method} reported {error!r} although {domain}/{path} is in the backup")
    stats_errors = ctx.stats.get("errors") or []
    if stats_errors:
        problems.append(f"get_backup_stats reported errors: {stats_errors}")
    assert not problems, "\n".join(problems)


# ── messages ─────────────────────────────────────────────────────────────────


def test_conversations_match_sms_db(ctx):
    ctx.require_open()
    rows = ctx.raw.query(*SMS, """
        SELECT cmj.chat_id, COUNT(DISTINCT cmj.message_id) AS n
        FROM chat_message_join cmj
        JOIN chat c ON c.ROWID = cmj.chat_id
        JOIN message m ON m.ROWID = cmj.message_id
        GROUP BY cmj.chat_id
    """)
    if rows is None:
        pytest.skip("no sms.db in this backup")
    expected = {r["chat_id"]: r["n"] for r in rows}
    listed = {c["chat_id"]: c["row_count"] for c in ctx.conversations}
    assert set(listed) == set(expected), (
        f"missing chats {sorted(set(expected) - set(listed))}, unexpected chats {sorted(set(listed) - set(expected))}"
    )
    wrong = {cid: (listed[cid], n) for cid, n in expected.items() if listed[cid] != n}
    assert not wrong, f"row_count differs from sms.db for chats (listed, actual): {wrong}"


def test_a_conversation_counts_the_messages_it_shows(ctx):
    """The list's number, the open conversation's and the messages themselves, as People counts
    them: no reactions, and nothing no screen shows (message_counts.py)."""
    ctx.require_open()
    if not ctx.conversations:
        pytest.skip("no conversations")
    wrong = {}
    for conv in ctx.conversations:
        page = ctx.message_pages[conv["chat_id"]]
        shown = sum(not m["is_reaction"] for m in page["messages"])
        if not conv["message_count"] == page["message_total"] == shown:
            wrong[conv["chat_id"]] = (conv["message_count"], page["message_total"], shown)
    assert not wrong, f"chats whose number of messages differs (in the list, when open, shown): {_sample(list(wrong.items()))}"


def test_no_plain_message_dropped(ctx):
    ctx.require_open()
    conn = ctx.raw.connect(*SMS)
    if conn is None:
        pytest.skip("no sms.db in this backup")
    has_balloon = "balloon_bundle_id" in ctx.raw.columns(conn, "message")
    balloon = "m.balloon_bundle_id" if has_balloon else "NULL"
    problems = []
    for chat_id, page in ctx.message_pages.items():
        rows = conn.execute(
            f"SELECT DISTINCT m.ROWID AS id, {balloon} AS balloon FROM chat_message_join cmj "
            "JOIN message m ON m.ROWID = cmj.message_id WHERE cmj.chat_id = ?",
            (chat_id,),
        ).fetchall()
        sql_ids = {r["id"] for r in rows}
        ids = [m["message_id"] for m in page["messages"]]
        if len(ids) != len(set(ids)):
            problems.append(f"chat {chat_id}: duplicate message ids across pages")
        if page["total"] != len(sql_ids):
            problems.append(f"chat {chat_id}: total {page['total']} but sms.db has {len(sql_ids)}")
        dropped = [r["id"] for r in rows if r["id"] not in set(ids) and not r["balloon"]]
        if dropped:
            problems.append(f"chat {chat_id}: plain messages missing from get_messages: {_sample(dropped)}")
        extra = set(ids) - sql_ids
        if extra:
            problems.append(f"chat {chat_id}: messages not in this chat: {_sample(extra)}")
    conn.close()
    assert not problems, "\n".join(problems)


def test_message_fields_are_sane(ctx):
    ctx.require_open()
    latest = _latest(ctx)
    bad_dates, bad_senders, residue = [], [], []
    for m in ctx.messages:
        when = parse_iso(m.get("date"))
        if when is None or not EARLIEST <= when <= latest:
            bad_dates.append((m["message_id"], m.get("date")))
        if m.get("is_from_me"):
            if m.get("sender") != "me":
                bad_senders.append(m["message_id"])
        elif not (m.get("sender") or "").strip():
            bad_senders.append(m["message_id"])
        if any(token in (m.get("text") or "") for token in TEXT_RESIDUE):
            residue.append(m["message_id"])
    assert not bad_dates, f"messages with missing or impossible dates: {_sample(bad_dates)}"
    assert not bad_senders, f"messages without a sender: {_sample(bad_senders)}"
    assert not residue, f"message text with attributedBody/typedstream residue: {_sample(residue)}"


def _relative_attachment_path(filename: str) -> str:
    for prefix in ("~/", "/private/var/mobile/", "/var/mobile/"):
        if filename.startswith(prefix):
            return filename[len(prefix):]
    return filename


def test_attachments_resolve_or_are_really_missing(ctx):
    ctx.require_open()
    attachments = [a for m in ctx.messages for a in m.get("attachments") or []]
    if not attachments:
        pytest.skip("no message attachments in this backup")
    problems = []
    for attachment in attachments[:ATTACHMENT_SAMPLE]:
        result = ctx.rpc("get_attachment", attachment_id=attachment["attachment_id"])
        relative = _relative_attachment_path(attachment.get("filename") or "")
        in_backup = bool(relative) and (ctx.raw.has_file("MediaDomain", relative)
                                        or ctx.raw.has_file("HomeDomain", relative))
        # get_messages says so up front (a public backup's folder holds every file it lists)
        if "available" in attachment and attachment["available"] is not in_backup:
            problems.append(f"attachment {attachment['attachment_id']}: get_messages says available="
                            f"{attachment['available']!r} but the file is {'' if in_backup else 'not '}in the backup")
        if "data" in result:
            if not result["data"] or not base64.b64decode(result["data"]):
                problems.append(f"attachment {attachment['attachment_id']}: empty data")
            continue
        if result.get("too_large"):
            # Too big to send in one answer: the app opens a copy instead (as_file)
            if not (isinstance(result.get("size"), int) and result["size"] > 0):
                problems.append(f"attachment {attachment['attachment_id']}: too_large without a size: {result}")
            continue
        error = result.get("error")
        if in_backup:
            problems.append(f"attachment {attachment['attachment_id']}: reported {error!r} but the file is in the backup")
        elif result.get("empty_reason") != "not_in_backup":
            problems.append(f"attachment {attachment['attachment_id']}: a file not in the backup should say "
                            f"empty_reason 'not_in_backup', not {result}")
    assert not problems, "\n".join(problems)


# ── other data types ─────────────────────────────────────────────────────────


def test_every_call_record_listed(ctx):
    ctx.require_open()
    rows = ctx.raw.query(*CALL_HISTORY, "SELECT Z_PK FROM ZCALLRECORD")
    if rows is None:
        pytest.skip("no CallHistory.storedata in this backup")
    result = ctx.calls_result
    calls = result.get("calls", [])
    assert result.get("total") == len(calls), "list_calls total doesn't match the number of calls returned"
    listed = {c["call_id"] for c in calls}
    missing = {r["Z_PK"] for r in rows} - listed
    assert not missing, f"call records missing from list_calls: {_sample(sorted(missing))}"


def test_calls_agree_with_call_history(ctx):
    """Address, direction, FaceTime audio/video and answered status follow the raw ZCALLRECORD row."""
    ctx.require_open()
    conn = ctx.raw.connect(*CALL_HISTORY)
    if conn is None:
        pytest.skip("no CallHistory.storedata in this backup")
    rows = {r["Z_PK"]: r for r in conn.execute(
        "SELECT Z_PK, ZADDRESS, ZORIGINATED, ZANSWERED, ZDURATION, ZCALLTYPE, ZSERVICE_PROVIDER FROM ZCALLRECORD"
    )}
    conn.close()
    problems = []
    for call in ctx.result_or_empty("calls_result").get("calls", []):
        row = rows.get(call["call_id"])
        if row is None:
            continue  # FaceTime-from-Messages and voicemail entries have string ids
        # Before iOS 17 ZADDRESS is a BLOB of UTF-8; short codes are INTEGERs.
        raw = row["ZADDRESS"]
        address = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else ("" if raw is None else str(raw))
        if call["address"] != _readable(address):
            problems.append(f"call {row['Z_PK']}: address {call['address']!r}, ZADDRESS holds {address!r}")
        if call["contact_name"] != _readable(call["contact_name"]):
            problems.append(f"call {row['Z_PK']}: contact name has hidden characters: {call['contact_name']!r}")
        if row["ZORIGINATED"] is not None:
            direction = "outgoing" if row["ZORIGINATED"] else "incoming"
            if call["direction"] != direction:
                problems.append(f"call {row['Z_PK']}: direction {call['direction']}, ZORIGINATED says {direction}")
        connected = (row["ZDURATION"] or 0) > 0
        if connected and call["status"] != "answered":
            problems.append(f"call {row['Z_PK']}: lasted {row['ZDURATION']:.0f}s but status is {call['status']}")
        if "facetime" in (row["ZSERVICE_PROVIDER"] or "").lower() and row["ZCALLTYPE"] in (8, 16):
            app = "FaceTime Video" if row["ZCALLTYPE"] == 8 else "FaceTime Audio"
            if call["app"] != app:
                problems.append(f"call {row['Z_PK']}: app {call['app']}, ZCALLTYPE {row['ZCALLTYPE']} means {app}")
    assert not problems, "\n".join(problems[:20])


def test_contacts_match_address_book(ctx):
    ctx.require_open()
    rows = ctx.raw.query(*ADDRESS_BOOK, "SELECT ROWID FROM ABPerson")
    if rows is None:
        pytest.skip("no AddressBook.sqlitedb in this backup")
    expected = {r["ROWID"] for r in rows}
    listed = {c["id"] for c in ctx.contacts}
    assert listed == expected, f"missing {_sample(sorted(expected - listed))}, unexpected {_sample(sorted(listed - expected))}"


def test_every_note_listed_with_its_dates(ctx):
    ctx.require_open()
    conn = ctx.raw.connect(*NOTE_STORE)
    if conn is None:
        pytest.skip("no NoteStore.sqlite in this backup")
    columns = ctx.raw.columns(conn, "ZICCLOUDSYNCINGOBJECT")
    created_cols = [c for c in ("ZCREATIONDATE3", "ZCREATIONDATE2", "ZCREATIONDATE1", "ZCREATIONDATE") if c in columns]
    created = f"COALESCE({', '.join(created_cols)})" if created_cols else "NULL"
    rows = conn.execute(f"SELECT Z_PK, {created} AS created FROM ZICCLOUDSYNCINGOBJECT WHERE ZTITLE1 IS NOT NULL").fetchall()
    conn.close()
    notes = {n["note_id"]: n for n in ctx.notes_result.get("notes", [])}
    missing = [r["Z_PK"] for r in rows if r["Z_PK"] not in notes]
    assert not missing, f"notes missing from list_notes: {_sample(missing)}"
    undated = [r["Z_PK"] for r in rows if r["created"] and not notes[r["Z_PK"]].get("created")]
    assert not undated, f"notes with a creation date in NoteStore but none in list_notes: {_sample(undated)}"


def _asset_table(raw, conn):
    tables = raw.tables(conn)
    return "ZASSET" if "ZASSET" in tables else "ZGENERICASSET"


def _has_photo_assets(ctx) -> bool:
    conn = ctx.raw.connect(*PHOTOS)
    if conn is None:
        return False
    try:
        return bool(conn.execute(f"SELECT EXISTS (SELECT 1 FROM {_asset_table(ctx.raw, conn)})").fetchone()[0])
    finally:
        conn.close()


def _photo_rows(ctx):
    """All Photos' assets as (uuid, has_date, original_in_backup): not trashed, and not hidden, as on the iPhone."""
    conn = ctx.raw.connect(*PHOTOS)
    if conn is None:
        pytest.skip("no Photos.sqlite in this backup")
    table = _asset_table(ctx.raw, conn)
    columns = ctx.raw.columns(conn, table)
    conditions = [c for c, column in (("ZTRASHEDSTATE = 0", "ZTRASHEDSTATE"), ("COALESCE(ZHIDDEN, 0) = 0", "ZHIDDEN"))
                  if column in columns]
    where = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    rows = conn.execute(f"SELECT ZUUID, ZDATECREATED, ZDIRECTORY, ZFILENAME FROM {table} {where}").fetchall()
    conn.close()
    out = []
    for r in rows:
        directory, filename = (r["ZDIRECTORY"] or "").strip("/"), r["ZFILENAME"] or ""
        candidates = [f"Media/{directory}/{filename}", f"Media/DCIM/{directory}/{filename}"]
        in_backup = bool(directory and filename) and any(ctx.raw.has_file("CameraRollDomain", c) for c in candidates)
        out.append((r["ZUUID"], r["ZDATECREATED"] is not None, in_backup))
    return out


def test_every_photo_listed(ctx):
    """Every asset whose original is in the backup is listed once, with its date."""
    ctx.require_open()
    rows = _photo_rows(ctx)
    if not rows:
        pytest.skip("Photos.sqlite has no assets")
    result = ctx.photos_result
    assert result.get("source") == "photos_sqlite", (
        f"list_photos used {result.get('source')!r} although Photos.sqlite is in the backup"
    )
    photos = {p.get("uuid"): p for p in result.get("photos", [])}
    assert len(photos) == len(result.get("photos", [])), "duplicate photos across pages"
    missing = [uuid for uuid, _, in_backup in rows if in_backup and uuid not in photos]
    assert not missing, f"photos with their original in the backup missing from list_photos: {_sample(missing)}"
    undated = [uuid for uuid, has_date, _ in rows if has_date and uuid in photos and not photos[uuid].get("date_created")]
    assert not undated, f"photos with a date in Photos.sqlite but none in list_photos: {_sample(undated)}"


def test_edited_photos_are_listed_as_they_look_on_the_iphone(ctx):
    """An asset the library calls edited has its edit's file when the backup has one, wherever the original
    is, and no other asset has an edit's. (The public 15.3.1 backup has three, with originals only in iCloud.)"""
    ctx.require_open()
    conn = ctx.raw.connect(*PHOTOS)
    if conn is None or not _has_photo_assets(ctx):
        pytest.skip("no Photos library in this backup")
    table = _asset_table(ctx.raw, conn)
    columns = ctx.raw.columns(conn, table)
    edited = next((c for c in ("ZHASADJUSTMENTS", "ZADJUSTMENTSSTATE") if c in columns), "0")
    rows = conn.execute(f"SELECT ZUUID, ZDIRECTORY, ZFILENAME, ZKIND FROM {table} WHERE {edited} > 0").fetchall()
    conn.close()
    renders = [path for _, path in ctx.raw.find_files("Media/PhotoData/Mutations/%/Adjustments/FullSizeRender.%", "CameraRollDomain")]
    theirs = {}
    for r in rows:
        directory, stem = (r["ZDIRECTORY"] or "").strip("/"), (r["ZFILENAME"] or "").rsplit(".", 1)[0]
        for folder in (directory, f"DCIM/{directory}"):
            for path in renders:
                if (path.startswith(f"Media/PhotoData/Mutations/{folder}/{stem}/Adjustments/")
                        and path.lower().endswith((".mov", ".mp4", ".m4v")) == (r["ZKIND"] == 1)):
                    theirs[r["ZUUID"]] = path
    keys = {path: {f"dcim:{path}", hashlib.sha1(f"CameraRollDomain-{path}".encode()).hexdigest()} for path in renders}
    every_key = set().union(*keys.values())
    photos = {p["uuid"]: p["file_hash"] for p in ctx.photos_result.get("photos", [])}
    wrong = [uuid for uuid, file_hash in photos.items()
             if (file_hash not in keys[theirs[uuid]] if uuid in theirs else file_hash in every_key)]
    assert not wrong, f"photos not listed as they look on the iPhone: {_sample(wrong)}"
    shown = {uuid for uuid, _, _ in _photo_rows(ctx)}
    missing = [uuid for uuid in theirs if uuid in shown and uuid not in photos]
    assert not missing, f"edited photos in the backup missing from list_photos: {_sample(missing)}"


def test_photo_count_matches_listing(ctx):
    """The count the Photos screen shows (in_backup) equals the number of photos it can page through.

    total stays the library's row count, which paging steps through; the rows
    left out are the ones that aren't in the backup (only in iCloud).
    """
    ctx.require_open()
    result = ctx.photos_result
    listed = len(result.get("photos", []))
    assert result.get("in_backup") == listed, f"list_photos says in_backup {result.get('in_backup')} but pages contain {listed}"
    assert listed + result.get("not_in_backup", 0) == result.get("total"), (
        f"in_backup {listed} + not_in_backup {result.get('not_in_backup')} != total {result.get('total')}"
    )


def test_album_counts_match_listing(ctx):
    """Each album's in_backup count equals the number of photos its listing pages through."""
    ctx.require_open()
    albums = [a for a in ctx.albums_result.get("albums", []) if a.get("id") != "__all__"]
    if ctx.photos_result.get("source") != "photos_sqlite" or not albums:
        pytest.skip("no Photos.sqlite albums")
    wrong = {}
    for album in albums:
        listed = len(ctx.photos_in_album(album["id"]).get("photos", []))
        if album.get("in_backup") != listed:
            wrong[album["id"]] = f"in_backup={album.get('in_backup')} listed={listed}"
    assert not wrong, f"album counts disagree with their listings: {_sample(sorted(wrong.items()))}"


def test_photo_details_agree_with_list(ctx):
    """The detail view (get_photo_metadata) opens and shows the same date as the grid."""
    ctx.require_open()
    photos = [p for p in ctx.photos_result.get("photos", []) if p.get("uuid")][:20]
    if ctx.photos_result.get("source") != "photos_sqlite" or not photos:
        pytest.skip("no Photos.sqlite listing to compare against")
    problems = []
    for photo in photos:
        details = ctx.rpc("get_photo_metadata", asset_uuid=photo["uuid"])
        if details.get("error"):
            problems.append(f"{photo['uuid']}: {details['error']}")
        elif details.get("date_created") != photo.get("date_created"):
            problems.append(f"{photo['uuid']}: details {details.get('date_created')} vs list {photo.get('date_created')}")
    assert not problems, "\n".join(problems)


def test_live_photos_and_screenshots_match_photos_db(ctx):
    """Each listed still is the kind Photos.sqlite says: a Live Photo, a screenshot or neither (OE-379)."""
    ctx.require_open()
    conn = ctx.raw.connect(*PHOTOS)
    if conn is None or ctx.photos_result.get("source") != "photos_sqlite":
        pytest.skip("no Photos.sqlite listing to compare against")
    table = _asset_table(ctx.raw, conn)
    if "ZKINDSUBTYPE" not in ctx.raw.columns(conn, table):
        pytest.skip("Photos.sqlite doesn't record it in this backup")
    rows = conn.execute(f"SELECT ZUUID, ZKIND, ZKINDSUBTYPE FROM {table}").fetchall()
    conn.close()
    subtypes = {2: "live_photo", 10: "screenshot"}
    expected = {r["ZUUID"]: subtypes.get(r["ZKINDSUBTYPE"], "photo") for r in rows if r["ZKIND"] == 0}
    wrong = {(expected[p["uuid"]], p["kind"]) for p in ctx.photos_result["photos"]
             if p["uuid"] in expected and p["kind"] != expected[p["uuid"]]}
    assert not wrong, f"(Photos.sqlite, list_photos) kinds that differ: {sorted(wrong)}"


def test_albums_match_photos_db(ctx):
    """Every album the Photos app shows is listed, and the albums it keeps for itself aren't.

    Shown means titled, outside Recently Deleted and not one of PHOTOS_INTERNAL_ALBUM_KINDS.
    An album in a deleted folder still shows (at the top level).
    """
    ctx.require_open()
    rows = ctx.raw.query(*PHOTOS, "SELECT * FROM ZGENERICALBUM WHERE ZTITLE IS NOT NULL")
    if rows is None:
        pytest.skip("no Photos.sqlite in this backup")

    def internal(row):
        return "ZKIND" in row.keys() and row["ZKIND"] in PHOTOS_INTERNAL_ALBUM_KINDS

    def deleted(row):
        return "ZTRASHEDSTATE" in row.keys() and bool(row["ZTRASHEDSTATE"])

    shown = {r["ZTITLE"] for r in rows if not internal(r) and not deleted(r)}
    hidden = {r["ZTITLE"] for r in rows if internal(r)} - shown
    titles = {a.get("title") for a in ctx.albums_result.get("albums", [])}
    missing = sorted(shown - titles)
    assert not missing, f"{len(missing)} album(s) in Photos.sqlite missing from list_albums: {_sample(missing)}"
    listed = sorted(hidden & titles)
    assert not listed, f"Photos' own albums are listed: {_sample(listed)}"


def test_every_voicemail_listed(ctx):
    ctx.require_open()
    rows = ctx.raw.query(*VOICEMAIL, "SELECT ROWID FROM voicemail WHERE trashed_date = 0 OR trashed_date IS NULL")
    if rows is None:
        pytest.skip("no voicemail.db in this backup")
    listed = {v["id"] for v in ctx.voicemails_result.get("voicemails", [])}
    missing = {r["ROWID"] for r in rows} - listed
    assert not missing, f"voicemails missing from list_voicemails: {_sample(sorted(missing))}"


def test_every_safari_visit_listed(ctx):
    """Each visit is listed, or folded into a listed visit with the same title within 120 s.

    list_browser_history deliberately folds rapid same-title visits (redirect
    chains, in-page navigation) into one entry; anything else is a drop.
    """
    ctx.require_open()
    rows = ctx.raw.query(*SAFARI, """
        SELECT hv.id, hi.url, hv.title, hv.visit_time
        FROM history_visits hv JOIN history_items hi ON hv.history_item = hi.id
    """)
    if rows is None:
        pytest.skip("no Safari History.db in this backup")
    listed = [v for v in ctx.browser_result.get("visits", []) if v.get("browser") == "safari"]
    listed_ids = {v.get("visit_id") for v in listed}
    by_title: dict[str, list[datetime]] = {}
    for v in listed:
        if v.get("title") and (when := parse_iso(v.get("visit_date"))):
            by_title.setdefault(v["title"], []).append(when)
    apple_epoch = datetime(2001, 1, 1, tzinfo=timezone.utc)
    dropped = []
    for r in rows:
        if f"s_{r['id']}" in listed_ids:
            continue
        when = apple_epoch + timedelta(seconds=r["visit_time"] or 0)
        folded = any(abs((when - kept).total_seconds()) < 120 for kept in by_title.get(r["title"] or "", []))
        if not folded:
            dropped.append(r["id"])
    assert not dropped, f"Safari visits missing from list_browser_history: {_sample(dropped)}"


# ── screens agree with each other ────────────────────────────────────────────


def test_stats_agree_with_lists(ctx):
    ctx.require_open()
    overview = ctx.stats.get("overview", {})
    message_stats = ctx.stats.get("messages", {})
    photo_stats = ctx.stats.get("photos", {})
    photos = ctx.photos_result.get("photos", [])
    photo_dates = sorted(d for p in photos if (d := parse_iso(p.get("date_created"))))
    expected = {
        "overview.total_conversations": (overview.get("total_conversations"), len(ctx.conversations)),
        "overview.total_messages": (overview.get("total_messages"), sum(c["message_count"] for c in ctx.conversations)),
        "messages.group_conversations": (
            message_stats.get("group_conversations"), sum(1 for c in ctx.conversations if c.get("is_group"))
        ),
        "messages.one_on_one_conversations": (
            message_stats.get("one_on_one_conversations"), sum(1 for c in ctx.conversations if not c.get("is_group"))
        ),
        "overview.total_contacts": (overview.get("total_contacts"), len(ctx.contacts)),
        "overview.total_notes": (  # not those in Recently Deleted, as the Timeline and Year count them
            overview.get("total_notes"), sum(1 for n in ctx.notes_result.get("notes", []) if not n.get("is_deleted"))
        ),
        "overview.total_deleted_notes": (
            overview.get("total_deleted_notes"), sum(1 for n in ctx.notes_result.get("notes", []) if n.get("is_deleted"))
        ),
        "overview.total_voicemails": (overview.get("total_voicemails"), len(ctx.voicemails_result.get("voicemails", []))),
        # The Photos tile shows photos_in_backup; total_photos + total_videos count library rows.
        "overview.photos_in_backup": (overview.get("photos_in_backup"), ctx.photos_result.get("in_backup")),
        "overview.total_photos + total_videos": (
            (overview.get("total_photos") or 0) + (overview.get("total_videos") or 0), ctx.photos_result.get("total")
        ),
        # The Photos card describes the photos the Photos screen lists, not every library row.
        "photos.by_kind total": (sum(photo_stats.get("by_kind", {}).values()), ctx.photos_result.get("in_backup")),
        "photos.by_kind": (  # list_photos calls an unknown ZKIND "unknown", the stats "other"
            photo_stats.get("by_kind"),
            dict(Counter("other" if p.get("kind") == "unknown" else p.get("kind") for p in photos)),
        ),
        "photos.total_favorites": (photo_stats.get("total_favorites"), sum(1 for p in photos if p.get("favorite"))),
        # The stats also count latitude 0 as no location.
        "photos.with_location": (
            photo_stats.get("with_location"), sum(1 for p in photos if p.get("latitude") not in (None, 0))
        ),
        "photos.earliest_date": (parse_iso(photo_stats.get("earliest_date")), photo_dates[0] if photo_dates else None),
        "photos.latest_date": (parse_iso(photo_stats.get("latest_date")), photo_dates[-1] if photo_dates else None),
        "photos.total_video_duration_seconds": (
            round(photo_stats.get("total_video_duration_seconds") or 0, 1),
            round(sum(p.get("duration") or 0 for p in photos if p.get("kind") == "video"), 1),
        ),
    }
    try:
        expected["overview.total_calls"] = (overview.get("total_calls"), ctx.calls_result.get("total"))
    except SidecarError:
        pass  # reported by test_no_extractor_errors
    try:
        whatsapp = ctx.whatsapp_result
    except SidecarError:
        pass  # reported by test_no_extractor_errors
    else:
        chats = whatsapp.get("conversations", [])
        expected["overview.total_whatsapp_chats"] = (overview.get("total_whatsapp_chats"), len(chats))
        expected["overview.total_whatsapp_messages"] = (
            overview.get("total_whatsapp_messages"), sum(c["message_count"] for c in chats)
        )
        status = ("ok" if chats else whatsapp.get("empty_reason")
                  or ("error" if whatsapp.get("error") else "no_records"))
        expected["overview.whatsapp_status"] = (overview.get("whatsapp_status"), status)
    try:
        podcasts = ctx.podcasts_result
    except SidecarError:
        pass  # reported by test_no_extractor_errors
    else:
        shows = podcasts.get("podcasts", [])
        expected["overview.total_podcasts"] = (overview.get("total_podcasts"), len(shows))
        expected["overview.total_podcasts_followed"] = (
            overview.get("total_podcasts_followed"), sum(1 for p in shows if p.get("followed"))
        )
        # The Listening history list: every listened episode, whichever show it belongs to.
        episodes = ctx.result_or_empty("podcast_episodes_result").get("episodes", [])
        expected["overview.total_podcast_episodes_listened"] = (
            overview.get("total_podcast_episodes_listened"), sum(1 for e in episodes if e.get("listened"))
        )
        status = ("ok" if shows else podcasts.get("empty_reason")
                  or ("error" if podcasts.get("error") else "no_records"))
        expected["overview.podcasts_status"] = (overview.get("podcasts_status"), status)
    try:
        voice_memos = ctx.voice_memos_result
    except SidecarError:
        pass  # reported by test_no_extractor_errors
    else:
        # The home tile counts what "All Recordings" lists: everything but Recently Deleted.
        memos = voice_memos.get("voice_memos", [])
        kept = [m for m in memos if not m.get("is_deleted")]
        expected["overview.total_voice_memos"] = (overview.get("total_voice_memos"), len(kept))
        # Recently Deleted is listed too (and saved), so the section shows when it's all there is.
        expected["overview.total_deleted_voice_memos"] = (overview.get("total_deleted_voice_memos"),
                                                          len(memos) - len(kept))
        # An "Audio files" save is offered only when some listed recording's audio is in the backup.
        expected["overview.total_voice_memos_with_audio"] = (overview.get("total_voice_memos_with_audio"),
                                                             sum(1 for m in memos if m.get("audio_available")))
        expected["overview.total_deleted_voice_memos_with_audio"] = (
            overview.get("total_deleted_voice_memos_with_audio"),
            sum(1 for m in memos if m.get("audio_available") and m.get("is_deleted")))
        expected["overview.total_voice_memo_seconds"] = (
            overview.get("total_voice_memo_seconds"),
            int(round(sum(m.get("duration_seconds") or 0 for m in kept if (m.get("duration_seconds") or 0) > 0))),
        )
        status = ("ok" if memos else voice_memos.get("empty_reason")
                  or ("error" if voice_memos.get("error") else "no_records"))
        expected["overview.voice_memos_status"] = (overview.get("voice_memos_status"), status)
    try:
        calendars, events_result = ctx.calendars_result, ctx.calendar_events_result
    except SidecarError:
        pass  # reported by test_no_extractor_errors
    else:
        # "All calendars" (the person's own) on the tile; holidays, birthdays, Found in Mail and
        # subscriptions apart, as the screen's "Other calendars".
        kinds = {c["id"]: c.get("kind") for c in calendars.get("calendars", [])}
        events = events_result.get("events", [])
        mine = [e for e in events if kinds.get(e.get("calendar_id"), "normal") == "normal"]
        expected["overview.total_calendar_events"] = (overview.get("total_calendar_events"), len(mine))
        expected["overview.total_subscribed_events"] = (overview.get("total_subscribed_events"),
                                                        len(events) - len(mine))
        expected["overview.total_calendars"] = (
            overview.get("total_calendars"), sum(1 for kind in kinds.values() if kind == "normal")
        )
        # Empty own calendars (the local one, unused iCloud ones) aren't "calendars with events".
        expected["overview.total_calendars_with_events"] = (
            overview.get("total_calendars_with_events"), len({e.get("calendar_id") for e in mine})
        )
        status = ("ok" if events else events_result.get("empty_reason")
                  or ("error" if events_result.get("error") else "no_records"))
        expected["overview.calendar_status"] = (overview.get("calendar_status"), status)
    mismatches = {name: f"stats={a} list={b}" for name, (a, b) in expected.items() if a != b}
    assert not mismatches, f"stats disagree with the list screens: {mismatches}"


def test_timestamps_plausible(ctx):
    ctx.require_open()
    latest = _latest(ctx)
    sources = {
        "calls.date": [c.get("date") for c in ctx.result_or_empty("calls_result").get("calls", [])],
        "notes.created": [n.get("created") for n in ctx.notes_result.get("notes", [])],
        "notes.modified": [n.get("modified") for n in ctx.notes_result.get("notes", [])],
        "photos.date_created": [p.get("date_created") for p in ctx.photos_result.get("photos", [])],
        "browser.visit_date": [v.get("visit_date") for v in ctx.browser_result.get("visits", [])],
        "voicemails.date_received": [v.get("date_received") for v in ctx.voicemails_result.get("voicemails", [])],
        # Calendar events are left out on purpose: holiday subscriptions run years past the backup.
        "voice_memos.date": [m.get("date") for m in ctx.result_or_empty("voice_memos_result").get("voice_memos", [])],
    }
    problems = {}
    for name, values in sources.items():
        bad = [v for v in values if v is not None and not ((d := parse_iso(v)) and EARLIEST <= d <= latest)]
        if bad:
            problems[name] = _sample(bad)
    assert not problems, f"impossible timestamps (allowed {EARLIEST.date()} to {latest.date()}): {problems}"


def test_export_conversation_round_trip(ctx, tmp_path):
    ctx.require_open()
    if not ctx.conversations:
        pytest.skip("no conversations")
    biggest = max(ctx.conversations, key=lambda c: c["message_count"])
    result = ctx.rpc("export_conversation", chat_id=biggest["chat_id"], format="txt", output_dir=str(tmp_path))
    assert "error" not in result, result
    exported = Path(result["file"])
    if not exported.is_absolute():
        exported = tmp_path / exported
    assert exported.is_file() and exported.stat().st_size > 0, f"export didn't produce a file: {result}"
    shown = len(ctx.message_pages[biggest["chat_id"]]["messages"])
    held = result["message_count"] + result["reaction_count"]
    assert held == shown, f"exported {held} messages and reactions, the engine gives {shown}"
    assert result["message_count"] == biggest["message_count"]


def test_exports_never_call_a_bare_message_an_attachment(ctx, tmp_path):
    """Location sharing, group changes and audio messages missing from the backup
    have no text and no attachment; exports say what they are, not "[Attachment]"."""
    ctx.require_open()
    bare = [m for m in ctx.messages if not m.get("text") and not m.get("attachments")]
    if not bare:
        pytest.skip("no messages without text or attachments")
    chat_ids = sorted({m["chat_id"] for m in bare})
    for fmt in ("html", "txt"):
        result = ctx.rpc("export_conversations", chat_ids=chat_ids, format=fmt,
                         output_dir=str(tmp_path), mode="merged")
        assert "error" not in result, result
        # Count, don't assert `not in content`: pytest would print the export.
        called_attachment = Path(result["files"][0]).read_text(encoding="utf-8-sig").count("[Attachment]")
        assert called_attachment == 0, (
            f"{fmt} export calls {called_attachment} of {len(bare)} bare messages an attachment; "
            f"their types: {dict(Counter(m.get('message_type') for m in bare))}"
        )


def _what_every_screen_shows(c) -> dict:
    conversations = c.result_or_empty("conversations_result").get("conversations", [])
    return {
        "conversations": sorted((x["chat_id"], x.get("message_count")) for x in conversations),
        "messages": sum(page["total"] for page in c.message_pages.values()) if conversations else 0,
        "contacts": len(c.result_or_empty("contacts") or []),
        "photos": c.result_or_empty("photos_result").get("total"),
        "albums": len(c.result_or_empty("albums_result").get("albums", [])),
        "notes": len(c.result_or_empty("notes_result").get("notes", [])),
        "voicemails": len(c.result_or_empty("voicemails_result").get("voicemails", [])),
        "calls": c.result_or_empty("calls_result").get("total"),
        "visits": c.result_or_empty("browser_result").get("total"),
        "whatsapp_chats": sorted(
            (x["chat_id"], x.get("message_count")) for x in c.result_or_empty("whatsapp_result").get("conversations", [])
        ),
        "podcasts": sorted(
            (x["id"], x.get("episode_count"), x.get("listened_count"))
            for x in c.result_or_empty("podcasts_result").get("podcasts", [])
        ),
        "voice_memos": sorted(
            (x["id"], x.get("audio_available")) for x in c.result_or_empty("voice_memos_result").get("voice_memos", [])
        ),
        "calendars": sorted(
            (x["id"], x.get("event_count")) for x in c.result_or_empty("calendars_result").get("calendars", [])
        ),
        "calendar_events": sorted(x["id"] for x in c.result_or_empty("calendar_events_result").get("events", [])),
        "stats": c.result_or_empty("stats"),
    }


def test_read_only_copy_reads_the_same(ctx, tmp_path):
    """Backups sit on read-only disks, in other users' folders or behind macOS
    permissions. The engine never writes into a backup, so a read-only copy reads the same."""
    ctx.require_open()
    if os.name == "nt" or os.geteuid() == 0:
        pytest.skip("folder permissions aren't enforced for this user")
    files = [p for p in ctx.backup_dir.rglob("*") if p.is_file()]
    if sum(p.stat().st_size for p in files) > READ_ONLY_COPY_LIMIT:
        pytest.skip("too big to copy for this check")
    copy = tmp_path / ctx.backup_dir.name
    shutil.copytree(ctx.backup_dir, copy)
    paths = [copy, *copy.rglob("*")]
    for p in paths:
        p.chmod(p.stat().st_mode & ~0o222)
    read_only = None
    try:
        read_only = ItemContext(ctx.item, copy)
        assert read_only.is_open, read_only.open_result
        assert _what_every_screen_shows(read_only) == _what_every_screen_shows(ctx)
    finally:
        if read_only is not None:
            read_only.close()
        for p in paths:
            p.chmod(p.stat().st_mode | 0o200)


# Keep last: protocol problems anywhere above would show up here too.
def test_protocol_stayed_clean(ctx):
    assert not ctx.client.protocol_errors, ctx.client.protocol_errors
    # The only notifications these calls send: how far a save of chats has got (python/main.py _chat_progress).
    unexpected = [n for n in ctx.client.notifications if not _is_chat_save_progress(n)]
    assert not unexpected, f"unexpected notifications: {unexpected[:3]}"


def _is_chat_save_progress(note: dict) -> bool:
    params = note.get("params") or {}
    return (note.get("method") == "export.progress" and params.get("kind") in ("messages", "whatsapp")
            and params.get("phase") in ("reading", "saving") and 0 <= params.get("done", -1) <= params.get("total", -1))
