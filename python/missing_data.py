"""
What the backup knows of but doesn't have: voicemails, and the files sent in chats.

Someone who opens a backup and finds fewer voicemails than their iPhone shows, or gaps
where pictures should be, can't tell whether the app lost them, the backup did, or they were
never there. Often the backup itself says, and the iPhone can usually still put them in the next
one. ``check_missing`` counts what can be told, for the backup's home page and the Voicemail
screen, which say how to get each kind (src/lib/missingData.ts):

- Voicemail. A voicemail listed without its recording; and a call that left a voicemail there's
  no trace of. Since iOS 17 the iPhone keeps some voicemails in a store that backups leave out
  (FaceTimeMessageStore), so they play on the iPhone and aren't in voicemail.db at all. The call
  that left one is still in the call history, marked ZHASMESSAGE. Call history is
  only in encrypted backups, so without a password only the first kind can be told.
- Messages and WhatsApp. A file a chat lists that the backup hasn't got: kept only in iCloud
  (Messages in iCloud), or never downloaded (WhatsApp).
- Photos: only in iCloud, as the Photos screen counts them.

A kind that can't be read is left out rather than failing the rest.
"""

import sqlite3
import sys
from datetime import datetime, timezone

from ios_backup_core.contacts import resolve_contact
from ios_backup_core.db import connect_readonly, get_database
from ios_backup_core.extractors.calls import CallExtractor as _CoreCallExtractor
from ios_backup_core.extractors.messages import _type_from_bundle_id
from ios_backup_core.schema import is_legacy_sms_db

try:
    from ios_backup_core.extractors import whatsapp as _core_whatsapp
except ImportError:  # an ios-backup-core from before WhatsApp support
    _core_whatsapp = None

from messages import _manifest_rows, _relative_attachment_path

_APPLE_EPOCH = 978_307_200  # 2001-01-01 in Unix seconds, which the call history counts from

# A voicemail is dated when it was left: just after its call began, ringing and greeting included.
_BEFORE_CALL_S, _AFTER_CALL_S = 60, 900


def check_missing(backup, contacts: dict, *, voicemail, messages, whatsapp, photos) -> dict:
    """What the backup knows of but doesn't have, by kind; a kind with nothing missing has 0 (or []).

    ``{"voicemail": {"no_recording", "calls"}, "messages": {"missing", "total"},
    "whatsapp": {"missing", "total"}, "photos": {"missing"}}``. ``calls`` are the calls that left
    a voicemail there's no trace of, newest first: ``{"contact_name", "phone_number", "date"}``.
    The extractors are the engine's own, so what they've read already isn't read again.
    """
    out = {}
    for kind, check in (
        ("voicemail", lambda: _voicemail(backup, contacts, voicemail)),
        ("messages", lambda: _messages(backup, messages)),
        ("whatsapp", lambda: _whatsapp(backup, whatsapp)),
        ("photos", lambda: {"missing": photos.list_photos(backup, limit=1).get("not_in_backup") or 0}),
    ):
        try:
            found = check()
        except Exception as e:  # noqa: BLE001  one kind that can't be read leaves the others
            print(f"[missing_data] couldn't check {kind}: {type(e).__name__}", file=sys.stderr, flush=True)
            continue
        if found is not None:
            out[kind] = found
    return out


# ── Voicemail ────────────────────────────────────────────────────────────────

def _voicemail(backup, contacts: dict, extractor) -> dict:
    counts = extractor.check_voicemail(backup)
    without = counts.get("no_recording") or {}
    # Deleted ones are left out: nobody is waiting for those.
    return {"no_recording": without.get("voicemail", 0) + without.get("spam", 0),
            "calls": _calls_without_their_voicemail(backup, contacts, extractor)}


def _calls_without_their_voicemail(backup, contacts: dict, extractor) -> list:
    marked = _calls_marked_as_leaving_one(backup)
    if not marked:
        return []
    rows = extractor._inner.voicemail_rows(backup)
    if "error" in rows or "incomplete" in rows:
        return []  # there may be voicemails, so none can be said to be missing
    times = sorted([r["date"] for r in rows["rows"] if isinstance(r["date"], int)] + _removed_times(backup))
    calls = []
    for when, address in marked:
        # Whoever it's from: a number can be written differently in the two, or withheld.
        if any(-_BEFORE_CALL_S <= t - when <= _AFTER_CALL_S for t in times):
            continue
        number = address if isinstance(address, str) else ""
        calls.append({
            "contact_name": resolve_contact(number, contacts) or number or "Unknown",
            "phone_number": number,
            "date": datetime.fromtimestamp(when, timezone.utc).isoformat(),
        })
    calls.sort(key=lambda c: c["date"], reverse=True)
    return calls


def _calls_marked_as_leaving_one(backup) -> list:
    """(Unix seconds, caller) of each call the call history marks as having left a voicemail."""
    marked = set()
    for path in _CoreCallExtractor()._find_db_paths(backup):
        try:
            conn = connect_readonly(path, backup)
        except sqlite3.Error:
            continue
        try:
            columns = {row[1] for row in conn.execute("PRAGMA table_info(ZCALLRECORD)")}
            if {"ZHASMESSAGE", "ZDATE", "ZADDRESS"} <= columns:
                marked.update((int(date) + _APPLE_EPOCH, address) for date, address in conn.execute(
                    "SELECT ZDATE, ZADDRESS FROM ZCALLRECORD WHERE ZHASMESSAGE = 1 AND ZDATE > 0"))
        except sqlite3.Error:
            continue  # an unencrypted iOS 27 backup can hold a file here that isn't a database
        finally:
            conn.close()
    return list(marked)


def _removed_times(backup) -> list:
    """When the voicemails in voicemail.db's ``deleted`` table were left: ones since deleted on the
    iPhone, so a call that left one isn't missing anything."""
    times = []
    for entry in backup.list_files(domain="HomeDomain", path_like="Library/Voicemail/%voicemail.db"):
        try:
            path = get_database(backup, entry["path"], domain="HomeDomain")
            conn = connect_readonly(path, backup) if path else None
        except (sqlite3.Error, OSError):
            continue
        if conn is None:
            continue
        try:
            times.extend(date for (date,) in conn.execute("SELECT date FROM deleted") if isinstance(date, int))
        except sqlite3.Error:
            pass  # no such table
        finally:
            conn.close()
    return times


# ── Files sent in chats ──────────────────────────────────────────────────────

def _messages(backup, extractor):
    """Files sent in Messages: how many, and how many the backup doesn't list. None without Messages.

    The files a chat's Media view shows (list_chat_media), for every chat in one query. Only the
    backup's list of files is asked, not its folder: a backup that lost files it lists says so
    in a banner of its own (backup_files.py), and these steps wouldn't bring them back.
    """
    inner = extractor._inner
    db_path = inner._get_sms_db(backup)
    if not db_path:
        return None
    conn = inner._get_conn(db_path, backup)
    if is_legacy_sms_db(conn):
        return None
    columns = {row[1] for row in conn.execute("PRAGMA table_info(message)")}
    has = {row[1] for row in conn.execute("PRAGMA table_info(attachment)")}
    where = ["COALESCE(a.filename, '') NOT LIKE '%.pluginPayloadAttachment'"]
    if "transfer_name" in has:
        where.append("COALESCE(a.transfer_name, '') NOT LIKE '%.pluginPayloadAttachment'")
    if "is_sticker" in has:
        where.append("COALESCE(a.is_sticker, 0) = 0")
    where += [f"COALESCE(m.{c}, 0) = 0" for c in ("associated_message_type", "item_type") if c in columns]
    balloon = "m.balloon_bundle_id" if "balloon_bundle_id" in columns else "NULL"
    files = {}
    for rowid, filename, bundle in conn.execute(f"""
            SELECT a.ROWID, a.filename, {balloon}
            FROM message_attachment_join maj
            JOIN attachment a ON a.ROWID = maj.attachment_id
            JOIN message m ON m.ROWID = maj.message_id
            WHERE {' AND '.join(where)}"""):
        if _type_from_bundle_id(bundle) != "location":
            files[rowid] = _relative_attachment_path(filename)
    listed = _manifest_rows(backup, sorted({path for path in files.values() if path}))
    if listed is None:
        return None
    present = {row[0] for row in listed}
    return {"missing": sum(1 for path in files.values() if path not in present), "total": len(files)}


def _whatsapp(backup, extractor):
    """The same for WhatsApp. None without its chats. View-once media is left out, as it can't be
    downloaded again, and so are stickers and status updates."""
    core = _core_whatsapp
    if core is None:
        return None
    inner = extractor._inner
    conn, schema, _info = inner._open(backup)
    if conn is None:
        return None
    try:
        if not schema.has("ZWAMESSAGE", "ZMEDIAITEM") or not schema.has("ZWAMEDIAITEM", "ZMEDIALOCALPATH"):
            return None
        chats = [row["Z_PK"] for row in inner._chat_rows(conn, schema)]
        kinds = (core.IMAGE, core.VIDEO, core.AUDIO, core.DOCUMENT, core.GIF, core.ROUND_VIDEO)
        rows = conn.execute(f"""
            SELECT m.ZCHATSESSION, mi.ZMEDIALOCALPATH
            FROM ZWAMESSAGE m JOIN ZWAMEDIAITEM mi ON mi.Z_PK = m.ZMEDIAITEM
            WHERE m.ZMESSAGETYPE IN ({','.join('?' * len(kinds))})""", kinds).fetchall()
    finally:
        conn.close()
    chats, media = set(chats), inner._media_files(backup)
    paths = [path for chat, path in rows if chat in chats]
    return {"missing": sum(1 for path in paths if not path or not media.find(path)), "total": len(paths)}
