"""
Backup statistics computation.
Aggregates data across all backup databases into a single stats response.
"""

import re
import sqlite3
from collections import Counter
from datetime import datetime, timezone, timedelta
from typing import Optional

from ios_backup_core.db import is_other_layout, open_database
from ios_backup_core.extractors.voicemail import VoicemailExtractor as CoreVoicemailExtractor

from contacts import resolve_contact
from message_counts import is_message
from messages import apple_date_to_iso, NANOSECOND_THRESHOLD


# Seconds between Unix epoch (1970) and Apple epoch (2001)
_APPLE_UNIX_DELTA = 978307200

# Group chats have identifiers like "chat644566139839284925".
_GROUP_CHAT_IDENTIFIER = re.compile(r"chat\d+", re.IGNORECASE)

_DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def _connect(backup, path: str, domain: str = "HomeDomain") -> Optional[sqlite3.Connection]:
    """Open a database of the backup read-only (never writing into the backup) with performance PRAGMAs.

    None when the backup has none; raises when it has and it can't be read."""
    conn = open_database(backup, path, domain)
    if conn is not None:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA cache_size = -10000")
        conn.execute("PRAGMA temp_store = MEMORY")
    return conn


def _apple_ts_to_iso(ts) -> Optional[str]:
    """Convert Apple CoreData timestamp (seconds since 2001-01-01) to ISO 8601."""
    if ts is None:
        return None
    try:
        dt = datetime(2001, 1, 1, tzinfo=timezone.utc) + timedelta(seconds=float(ts))
        return dt.isoformat()
    except Exception:
        return None


class StatsComputer:
    """Computes comprehensive backup statistics in a single call."""

    def __init__(self, photo_extractor=None, whatsapp_extractor=None, podcast_extractor=None, *,
                 voice_memo_extractor=None, calendar_extractor=None, files_extractor=None,
                 browser_history_extractor=None):
        # The Photos screen's extractor, so the Overview counts photos the same
        # way and from the same per-backup cache.
        self._photo_extractor = photo_extractor
        # The WhatsApp screen's, for the same reason (its names and file list
        # are cached per backup).
        self._whatsapp_extractor = whatsapp_extractor
        # The Podcasts screen's, so the tile counts what that screen lists.
        self._podcast_extractor = podcast_extractor
        # The Voice Memos and Calendar screens' (their local_tz and stand-ins), likewise.
        self._voice_memo_extractor = voice_memo_extractor
        self._calendar_extractor = calendar_extractor
        # The Files and Web history screens'
        self._files_extractor = files_extractor
        self._browser_history_extractor = browser_history_extractor

    def compute(self, backup, contacts: dict) -> dict:
        """Return all stats for a backup. Each section is independent — failures are isolated.

        ``overview["unreadable"]`` names the kinds, as the app's screens are named, that are in the
        backup and couldn't be read: none of it when its number is 0, and otherwise some of it. Their
        numbers are only of what could be.
        """
        errors = []
        unreadable = []

        info = backup.info if hasattr(backup, "info") else {}
        overview = {
            "device_name": info.get("device_name", getattr(backup, "device_name", "Unknown")),
            "product_type": info.get("product_type", ""),
            "ios_version": info.get("product_version", ""),
            "serial_number": info.get("serial_number", ""),
            "last_backup": info.get("last_backup", ""),
            "encrypted": info.get("encrypted", False),
            "size_gb": info.get("size_gb", getattr(backup, "size_gb", 0)) or 0,
        }

        def read(kind: str, what: str, stats, empty):
            try:
                found = stats()
            except Exception as e:
                errors.append(f"{what}: {e}")
                # An older iOS's layout isn't damage, but what the Messages screen says of one is why there are none
                if kind == "messages" or not is_other_layout(e):
                    unreadable.append(kind)
                return empty
            if isinstance(found, dict) and found.pop("incomplete", None):
                unreadable.append(kind)
            return found

        msg_stats = read("messages", "messages", lambda: self._message_stats(backup, contacts), self._empty_message_stats())
        photo_stats = read("photos", "photos", lambda: self._photo_stats(backup), self._empty_photo_stats())
        contact_count = read("contacts", "contacts", lambda: self._contact_count(backup), 0)
        call_stats = read("calls", "calls", lambda: self._call_stats(backup, contacts), self._empty_call_stats())
        note_stats = read("notes", "notes", lambda: self._note_stats(backup),
                          {"total": 0, "deleted": 0, "avg_length_chars": 0, "longest_chars": 0})
        vm_stats = read("voicemail", "voicemails", lambda: self._voicemail_stats(backup),
                        {"total": 0, "total_duration_seconds": 0, "read": 0, "unread": 0})

        overview["total_messages"] = msg_stats.get("total", 0)
        overview["total_conversations"] = msg_stats.get("total_conversations", 0)
        overview["total_photos"] = photo_stats.get("total_photos", 0)
        overview["total_videos"] = photo_stats.get("total_videos", 0)
        # total_photos/total_videos count every row in the Photos library. With
        # iCloud Photos most of those can be only in iCloud (#106), so the
        # Photos tile shows this: what the Photos screen lists from the backup.
        try:
            overview["photos_in_backup"] = self._photos_in_backup(backup)
        except Exception as e:
            overview["photos_in_backup"] = overview["total_photos"] + overview["total_videos"]
            errors.append(f"photos in backup: {e}")
        # All Photos rows whose file the backup lists but its folder doesn't have (OE-102), so the
        # app doesn't call them only in iCloud.
        try:
            overview["photos_missing_from_folder"] = self._photos().library_missing_from_folder(backup)
        except Exception as e:
            overview["photos_missing_from_folder"] = 0
            errors.append(f"photos missing from the folder: {e}")
        # Hidden photos aren't in All Photos or the counts above; Save to this computer saves them too.
        try:
            overview["hidden_photos_in_backup"] = self._photos().hidden_in_backup(backup)
        except Exception as e:
            overview["hidden_photos_in_backup"] = 0
            errors.append(f"hidden photos in backup: {e}")
        overview["total_contacts"] = contact_count
        overview["total_calls"] = call_stats.get("total", 0)
        # Not encrypted, so the calls are only the ones known from their voicemails (calls.py)
        overview["call_history_left_out"] = call_stats.pop("history_left_out", False)
        # Those in Recently Deleted are counted apart, as the Timeline leaves them out; the Notes screen lists them
        overview["total_notes"] = note_stats.get("total", 0)
        overview["total_deleted_notes"] = note_stats.pop("deleted", 0)
        overview["total_voicemails"] = vm_stats.get("total", 0)

        # WhatsApp: kept apart from total_messages, which is sms.db's.
        try:
            wa_stats = self._whatsapp_stats(backup)
        except Exception as e:
            wa_stats = {"chats": 0, "messages": 0, "status": "error"}
            errors.append(f"whatsapp: {e}")
        if wa_stats.get("error"):
            errors.append(f"whatsapp: {wa_stats['error']}")
        overview["total_whatsapp_messages"] = wa_stats["messages"]
        overview["total_whatsapp_chats"] = wa_stats["chats"]
        overview["whatsapp_status"] = wa_stats["status"]

        # Podcasts
        try:
            pod_stats = self._podcast_stats(backup)
        except Exception as e:
            pod_stats = {"podcasts": 0, "followed": 0, "listened": 0, "status": "error"}
            errors.append(f"podcasts: {e}")
        if pod_stats.get("error"):
            errors.append(f"podcasts: {pod_stats['error']}")
        overview["total_podcasts"] = pod_stats["podcasts"]
        overview["total_podcasts_followed"] = pod_stats["followed"]
        overview["total_podcast_episodes_listened"] = pod_stats["listened"]
        overview["podcasts_status"] = pod_stats["status"]

        # Voice Memos
        try:
            memo_stats = self._voice_memo_stats(backup)
        except Exception as e:
            memo_stats = {"recordings": 0, "seconds": 0, "deleted": 0, "with_audio": 0, "deleted_with_audio": 0, "status": "error"}
            errors.append(f"voice memos: {e}")
        if memo_stats.get("error"):
            errors.append(f"voice memos: {memo_stats['error']}")
        overview["total_voice_memos"] = memo_stats["recordings"]
        overview["total_deleted_voice_memos"] = memo_stats["deleted"]
        overview["total_voice_memos_with_audio"] = memo_stats["with_audio"]
        overview["total_deleted_voice_memos_with_audio"] = memo_stats["deleted_with_audio"]
        overview["total_voice_memo_seconds"] = memo_stats["seconds"]
        overview["voice_memos_status"] = memo_stats["status"]

        # Calendar
        try:
            cal_stats = self._calendar_stats(backup)
        except Exception as e:
            cal_stats = {"events": 0, "other_events": 0, "calendars": 0, "with_events": 0, "status": "error"}
            errors.append(f"calendar: {e}")
        if cal_stats.get("error"):
            errors.append(f"calendar: {cal_stats['error']}")
        overview["total_calendar_events"] = cal_stats["events"]
        overview["total_subscribed_events"] = cal_stats["other_events"]
        overview["total_calendars"] = cal_stats["calendars"]
        overview["total_calendars_with_events"] = cal_stats["with_events"]
        overview["calendar_status"] = cal_stats["status"]

        # Files (the Files app's own, On My iPhone): Recently Deleted counted apart, as the screen lists them
        files = []
        try:
            files = self._files_extractor.list_files(backup)["files"] if self._files_extractor is not None else []
        except Exception as e:
            errors.append(f"files: {e}")
        kept = [f for f in files if not f["is_deleted"]]
        overview["total_files"] = len(kept)
        overview["total_deleted_files"] = len(files) - len(kept)
        overview["total_files_bytes"] = sum(f["size"] or 0 for f in kept)

        # Web history: the page visits its screen lists
        overview["total_web_visits"] = read("browser_history", "web history", lambda: self._web_history(backup), {"total": 0})["total"]

        unreadable += [kind for kind in ("whatsapp", "podcasts", "voice_memos", "calendar") if overview[f"{kind}_status"] == "error"]
        overview["unreadable"] = unreadable

        # Remove internal keys from sub-dicts
        msg_stats.pop("total", None)
        msg_stats.pop("total_conversations", None)
        call_stats.pop("total", None)

        return {
            "overview": overview,
            "messages": msg_stats,
            "photos": photo_stats,
            "calls": call_stats,
            "notes": note_stats,
            "voicemails": vm_stats,
            "errors": errors if errors else [],
        }

    # ── Messages ──────────────────────────────────────────────────────────────

    def _message_stats(self, backup, contacts: dict) -> dict:
        conn = _connect(backup, "Library/SMS/sms.db")
        if not conn:
            return self._empty_message_stats()

        try:
            c = conn.cursor()

            # Messages, not every row: the same ones the Messages and People screens count
            message, params = is_message(c)
            total = c.execute(
                "SELECT COUNT(DISTINCT m.ROWID) FROM message m "
                f"JOIN chat_message_join cmj ON cmj.message_id = m.ROWID WHERE {message}", params
            ).fetchone()[0]
            sent = c.execute(
                "SELECT COUNT(DISTINCT m.ROWID) FROM message m "
                "JOIN chat_message_join cmj ON cmj.message_id = m.ROWID "
                f"WHERE m.is_from_me = 1 AND {message}", params
            ).fetchone()[0]
            received = total - sent

            # Attachment count
            try:
                total_attachments = c.execute("SELECT COUNT(*) FROM attachment").fetchone()[0]
            except Exception:
                total_attachments = 0

            # Date range — detect nanosecond vs second timestamps
            date_row = c.execute(
                "SELECT MIN(date), MAX(date) FROM message WHERE date > 0"
            ).fetchone()
            min_date_raw, max_date_raw = date_row[0], date_row[1]
            first_date = apple_date_to_iso(min_date_raw)
            last_date = apple_date_to_iso(max_date_raw)

            # Average messages per day
            avg_per_day = 0.0
            if first_date and last_date and total > 0:
                try:
                    d1 = datetime.fromisoformat(first_date.replace("Z", "+00:00"))
                    d2 = datetime.fromisoformat(last_date.replace("Z", "+00:00"))
                    span = (d2 - d1).days
                    if span > 0:
                        avg_per_day = round(total / span, 1)
                except Exception:
                    pass

            # iMessage vs SMS
            try:
                imessage_count = c.execute(
                    "SELECT COUNT(*) FROM message m JOIN chat_message_join cmj ON m.ROWID = cmj.message_id "
                    f"JOIN chat ch ON ch.ROWID = cmj.chat_id WHERE ch.service_name = 'iMessage' AND {message}", params
                ).fetchone()[0]
                sms_count = total - imessage_count
            except Exception:
                imessage_count = 0
                sms_count = 0

            # Group vs 1-on-1 conversations. Same rule as ios_backup_core's
            # list_conversations (chats with at least one message; a group has
            # several handles or a "chat…" identifier) so the dashboard agrees
            # with the conversation list. chat.group_id is set on every chat,
            # so it can't tell groups apart. Match the whole "chat<digits>"
            # identifier: an email handle such as chatham@… is a 1:1 chat.
            try:
                chat_rows = c.execute("""
                    SELECT ch.chat_identifier,
                           (SELECT COUNT(*) FROM chat_handle_join chj
                            JOIN handle h ON h.ROWID = chj.handle_id
                            WHERE chj.chat_id = ch.ROWID) AS participants
                    FROM chat ch
                    WHERE EXISTS (SELECT 1 FROM chat_message_join cmj
                                  JOIN message m ON m.ROWID = cmj.message_id
                                  WHERE cmj.chat_id = ch.ROWID)
                """).fetchall()
                total_convos = len(chat_rows)
                group_convos = sum(
                    1 for identifier, participants in chat_rows
                    if participants > 1 or _GROUP_CHAT_IDENTIFIER.fullmatch(identifier or "")
                )
                one_on_one = total_convos - group_convos
            except Exception:
                group_convos = 0
                total_convos = 0
                one_on_one = 0

            # Top 5 conversations
            top_conversations = []
            try:
                # Older sms.db files have no chat.display_name.
                chat_columns = {r[1] for r in c.execute("PRAGMA table_info(chat)")}
                display_name = "ch.display_name" if "display_name" in chat_columns else "NULL"
                rows = c.execute(f"""
                    SELECT ch.ROWID, ch.chat_identifier, {display_name},
                           COUNT(cmj.message_id) AS msg_count
                    FROM chat ch
                    JOIN chat_message_join cmj ON ch.ROWID = cmj.chat_id
                    JOIN message m ON m.ROWID = cmj.message_id
                    WHERE {message}
                    GROUP BY ch.ROWID
                    ORDER BY msg_count DESC
                    LIMIT 5
                """, params).fetchall()
                for row in rows:
                    name = row[2] or ""
                    if not name:
                        identifier = row[1] or ""
                        # Handles are stored as e.g. "+447700900101" while the address
                        # book may hold "+44 7700 900101" — normalize like the Messages tab.
                        name = resolve_contact(identifier, contacts) or identifier
                    top_conversations.append({
                        "display_name": name or "Unknown",
                        "message_count": row[3],
                    })
            except Exception:
                pass

            # Busiest day of week and hour
            # Need to handle both nanosecond and second Apple timestamps.
            # 'localtime' buckets them in this computer's time zone, not UTC,
            # so evening messages don't count toward the next day or a 2 AM peak.
            busiest_day = ""
            busiest_hour = -1
            try:
                is_nano = min_date_raw and float(min_date_raw) > NANOSECOND_THRESHOLD

                if is_nano:
                    date_expr = f"date / 1000000000 + {_APPLE_UNIX_DELTA}"
                else:
                    date_expr = f"date + {_APPLE_UNIX_DELTA}"

                # Busiest day of week (strftime %w: 0=Sunday, 6=Saturday)
                day_row = c.execute(f"""
                    SELECT strftime('%w', {date_expr}, 'unixepoch', 'localtime') AS dow, COUNT(*) AS c
                    FROM message m WHERE date > 0 AND {message}
                    GROUP BY dow ORDER BY c DESC LIMIT 1
                """, params).fetchone()
                if day_row:
                    # strftime %w: 0=Sun, 1=Mon, ..., 6=Sat
                    day_idx = int(day_row[0])
                    # Convert to Python weekday naming (Monday=0)
                    py_idx = (day_idx - 1) % 7  # Sun(0)->6, Mon(1)->0, etc.
                    busiest_day = _DAY_NAMES[py_idx]

                # Busiest hour
                hour_row = c.execute(f"""
                    SELECT strftime('%H', {date_expr}, 'unixepoch', 'localtime') AS hr, COUNT(*) AS c
                    FROM message m WHERE date > 0 AND {message}
                    GROUP BY hr ORDER BY c DESC LIMIT 1
                """, params).fetchone()
                if hour_row:
                    busiest_hour = int(hour_row[0])
            except Exception:
                pass

            return {
                "total": total,
                "total_conversations": total_convos,
                "sent": sent,
                "received": received,
                "imessage_count": imessage_count,
                "sms_count": sms_count,
                "group_conversations": group_convos,
                "one_on_one_conversations": one_on_one,
                "top_conversations": top_conversations,
                "busiest_day": busiest_day,
                "busiest_hour": busiest_hour,
                "avg_messages_per_day": avg_per_day,
                "total_attachments": total_attachments,
                "first_message_date": first_date,
                "last_message_date": last_date,
            }
        finally:
            conn.close()

    def _empty_message_stats(self) -> dict:
        return {
            "total": 0, "total_conversations": 0, "sent": 0, "received": 0,
            "imessage_count": 0, "sms_count": 0, "group_conversations": 0,
            "one_on_one_conversations": 0, "top_conversations": [],
            "busiest_day": "", "busiest_hour": -1, "avg_messages_per_day": 0,
            "total_attachments": 0, "first_message_date": None, "last_message_date": None,
        }

    # ── Photos ────────────────────────────────────────────────────────────────

    def _photo_stats(self, backup) -> dict:
        # Reuse the same DB open logic as PhotoExtractor
        conn = (_connect(backup, "Media/PhotoData/Photos.sqlite", "CameraRollDomain")
                or _connect(backup, "PhotoData/Photos.sqlite", "CameraRollDomain"))
        if not conn:
            return self._empty_photo_stats()

        try:
            c = conn.cursor()
            from photos import asset_kind, asset_table, not_hidden_filter
            assets = asset_table(c)

            # Check which columns exist
            c.execute(f"PRAGMA table_info({assets})")
            columns = {row[1] for row in c.fetchall()}

            def column(name: str) -> str:
                return name if name in columns else "NULL"

            # All Photos: not in Recently Deleted, and not hidden (as on the iPhone).
            live = "ZTRASHEDSTATE = 0" if "ZTRASHEDSTATE" in columns else "1 = 1"
            trash_filter = f"WHERE {live} AND {not_hidden_filter(columns)}"

            # The card describes the photos the Photos screen lists: the ones
            # whose original is in the backup, not those only in iCloud (#106).
            # None means they couldn't be told apart, and the screen lists every row.
            in_backup = self._photos().ids_in_backup(backup)

            library_kinds = Counter()  # every library row, for total_photos/total_videos
            kinds = Counter()
            total_favorites = 0
            with_location = 0
            dates = []
            total_video_duration = 0.0
            for pk, kind, subtype, favorite, latitude, longitude, created, duration in c.execute(
                f"SELECT Z_PK, ZKIND, {column('ZKINDSUBTYPE')}, {column('ZFAVORITE')}, {column('ZLATITUDE')}, "
                f"{column('ZLONGITUDE')}, {column('ZDATECREATED')}, {column('ZDURATION')} FROM {assets} {trash_filter}"
            ):
                label = asset_kind(kind, subtype)
                if label == "unknown":
                    label = "other"
                library_kinds[label] += 1
                if in_backup is not None and pk not in in_backup:
                    continue
                kinds[label] += 1
                if favorite == 1:
                    total_favorites += 1
                # iOS writes -180 to both coordinates when a photo has no
                # location; it doesn't leave them NULL.
                if latitude is not None and latitude not in (0, -180) and longitude is not None and longitude != -180:
                    with_location += 1
                if created is not None:
                    dates.append(created)
                if kind == 1 and duration:
                    total_video_duration += float(duration)

            # In the order the breakdown shows them.
            by_kind = {label: kinds[label] for label in ("photo", "live_photo", "screenshot", "video", "other")
                       if kinds[label]}
            total_videos = library_kinds["video"]
            total_photos = sum(library_kinds.values()) - total_videos
            earliest = _apple_ts_to_iso(min(dates)) if dates else None
            latest = _apple_ts_to_iso(max(dates)) if dates else None

            return {
                "by_kind": by_kind,
                "total_photos": total_photos,
                "total_videos": total_videos,
                "total_favorites": total_favorites,
                "with_location": with_location,
                "earliest_date": earliest,
                "latest_date": latest,
                "total_video_duration_seconds": total_video_duration,
            }
        finally:
            conn.close()

    def _photos(self):
        if self._photo_extractor is None:
            from photos import PhotoExtractor
            self._photo_extractor = PhotoExtractor()
        return self._photo_extractor

    def _photos_in_backup(self, backup) -> int:
        return self._photos().library_in_backup(backup)

    def _empty_photo_stats(self) -> dict:
        return {
            "by_kind": {}, "total_photos": 0, "total_videos": 0,
            "total_favorites": 0, "with_location": 0,
            "earliest_date": None, "latest_date": None,
            "total_video_duration_seconds": 0,
        }

    # ── Contacts ──────────────────────────────────────────────────────────────

    def _contact_count(self, backup) -> int:
        conn = _connect(backup, "Library/AddressBook/AddressBook.sqlitedb")
        if not conn:
            return 0
        try:
            # Each card, not an index of them: a damaged card is then an error here, as it is on the screen
            return conn.execute("SELECT COUNT(*) FROM ABPerson NOT INDEXED").fetchone()[0]
        finally:
            conn.close()

    # ── Calls ─────────────────────────────────────────────────────────────────

    def _call_stats(self, backup, contacts: dict) -> dict:
        from calls import CallExtractor
        extractor = CallExtractor()
        result = extractor.list_calls(backup, contacts, offset=0, limit=999999)
        calls = result.get("calls", [])
        if result.get("error") and not result.get("empty_reason"):
            raise RuntimeError(result["error"])
        left_out = extractor.history_left_out(backup, result)
        if not calls:
            return {**self._empty_call_stats(), "history_left_out": left_out}

        total = result.get("total", len(calls))
        incoming = sum(1 for c in calls if c["direction"] == "incoming")
        outgoing = total - incoming
        answered = sum(1 for c in calls if c["status"] == "answered")
        # Only a call that came in can be missed (calls.py call_kind)
        missed = sum(1 for c in calls if c["status"] != "answered" and c["direction"] != "outgoing")

        # A missed call that left a voicemail comes with the voicemail's length, which nobody spent talking
        durations = [float(c["duration"]) for c in calls if c["status"] == "answered" and c.get("duration")]
        total_duration = sum(durations)
        avg_duration = total_duration / len(durations) if durations else 0.0
        longest = max(durations) if durations else 0.0

        facetime_count = sum(1 for c in calls if "facetime" in (c.get("app") or "").lower())

        from collections import Counter
        name_counts = Counter(c["contact_name"] for c in calls if c.get("contact_name"))
        top_contacts = [{"name": name, "count": cnt} for name, cnt in name_counts.most_common(5)]

        return {
            "incomplete": result.get("incomplete"),
            "history_left_out": left_out,
            "total": total,
            "incoming": incoming,
            "outgoing": outgoing,
            "answered": answered,
            "missed": missed,
            "not_answered": total - answered - missed,
            "total_duration_seconds": total_duration,
            "avg_duration_seconds": round(avg_duration, 1),
            "longest_call_seconds": longest,
            "facetime_count": facetime_count,
            "regular_count": total - facetime_count,
            "top_contacts": top_contacts,
        }

    def _empty_call_stats(self) -> dict:
        return {
            "total": 0, "incoming": 0, "outgoing": 0, "answered": 0, "missed": 0, "not_answered": 0,
            "total_duration_seconds": 0, "avg_duration_seconds": 0,
            "longest_call_seconds": 0, "facetime_count": 0, "regular_count": 0,
            "top_contacts": [],
        }

    # ── Notes ─────────────────────────────────────────────────────────────────

    def _note_stats(self, backup) -> dict:
        # Try NoteStore first (iOS 9+), then legacy
        from notes import NoteExtractor
        extractor = NoteExtractor()
        result = extractor.list_notes(backup)
        if result.get("error"):
            raise RuntimeError(result["error"])
        listed = result.get("notes", [])
        notes = [n for n in listed if not n.get("is_deleted")]

        lengths = [len(n.get("body", "") or "") for n in notes]
        return {
            "incomplete": result.get("incomplete"),
            "total": len(notes),
            "deleted": len(listed) - len(notes),
            "avg_length_chars": round(sum(lengths) / len(lengths)) if lengths else 0,
            "longest_chars": max(lengths) if lengths else 0,
        }

    # ── WhatsApp ──────────────────────────────────────────────────────────────

    def _whatsapp_stats(self, backup) -> dict:
        """Chats and messages the WhatsApp screen lists, and whether WhatsApp could be read.

        status is "ok", or why there is nothing: "not_in_backup", "chats_left_out"
        (WhatsApp is on the iPhone but kept its chats out of the backup; see
        python/whatsapp.py), "no_records", "unsupported_format" (a layout this
        version can't read), or "error"
        (in the backup but unreadable; only that one also comes back as
        ``error``, for the overview's list of errors). Messages count every
        row in the listed chats, notices included, as the chat list does.
        """
        extractor = self._whatsapp_extractor
        if extractor is None:
            from whatsapp import WhatsAppExtractor
            extractor = WhatsAppExtractor()
        probe = extractor.has_whatsapp(backup)
        chats, messages = int(probe.get("chats") or 0), int(probe.get("messages") or 0)
        reason = probe.get("empty_reason")
        if reason:
            return {"chats": 0, "messages": 0, "status": reason}
        if probe.get("error"):
            return {"chats": 0, "messages": 0, "status": "error", "error": probe["error"]}
        if not probe.get("has_whatsapp") or not messages:
            return {"chats": 0, "messages": 0, "status": "no_records"}
        return {"chats": chats, "messages": messages, "status": "ok"}

    # ── Podcasts ──────────────────────────────────────────────────────────────

    def _podcast_stats(self, backup) -> dict:
        """Shows and listened episodes the Podcasts screen lists, and whether the library could be read.

        podcasts counts every show (followed or only played), followed the
        ones the user chose to follow, listened the episodes in the listening
        history (the screen's "Listening history" list). status is "ok", or
        why there is nothing: "not_in_backup", "no_records", or "error" (in
        the backup but unreadable; only that one also comes back as
        ``error``, for the overview's list of errors).
        """
        extractor = self._podcast_extractor
        if extractor is None:
            from podcasts import PodcastExtractor
            extractor = PodcastExtractor()
        none = {"podcasts": 0, "followed": 0, "listened": 0}
        listed = extractor.list_podcasts(backup)
        if listed.get("error"):
            return {**none, "status": "error", "error": listed["error"]}
        podcasts = listed.get("podcasts") or []
        if not podcasts:
            return {**none, "status": listed.get("empty_reason") or "no_records"}
        history = extractor.list_episodes(backup, listened_only=True)
        if history.get("error"):
            return {**none, "status": "error", "error": history["error"]}
        return {
            "podcasts": len(podcasts),
            "followed": sum(1 for p in podcasts if p.get("followed")),
            "listened": len(history.get("episodes") or []),
            "status": "ok",
        }

    # ── Voice Memos ───────────────────────────────────────────────────────────

    def _voice_memo_stats(self, backup) -> dict:
        """Recordings the Voice Memos screen lists outside Recently Deleted, their length in all, those in
        Recently Deleted, and whether the library could be read.

        recordings counts those not in Recently Deleted (the screen's "All
        Recordings"), seconds their summed duration in whole seconds, deleted
        those in Recently Deleted, which the screen lists too and a save
        writes, with_audio the listed ones (deleted included) whose audio is
        in the backup, which is what an "Audio files" save can write, and
        deleted_with_audio how many of those are in Recently Deleted. status is "ok" when anything is listed (recordings is 0 when
        every recording is in Recently Deleted), or why there is nothing:
        "not_in_backup", "no_records", "unsupported_format", or "error" (in
        the backup but unreadable; only that one also comes back as
        ``error``, for the overview's list of errors).
        """
        extractor = self._voice_memo_extractor
        if extractor is None:
            from voice_memos import VoiceMemoExtractor
            extractor = VoiceMemoExtractor()
        none = {"recordings": 0, "seconds": 0, "deleted": 0, "with_audio": 0, "deleted_with_audio": 0}
        listed = extractor.list_voice_memos(backup)
        memos = listed.get("voice_memos") or []
        if listed.get("error") and listed.get("empty_reason") != "unsupported_format":
            return {**none, "status": "error", "error": listed["error"]}
        if not memos:
            return {**none, "status": listed.get("empty_reason") or "no_records"}
        kept = [m for m in memos if not m.get("is_deleted")]
        seconds = 0.0
        for memo in kept:
            value = memo.get("duration_seconds")
            if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0:
                seconds += value
        return {"recordings": len(kept), "seconds": int(round(seconds)), "deleted": len(memos) - len(kept),
                "with_audio": sum(1 for m in memos if m.get("audio_available")),
                "deleted_with_audio": sum(1 for m in memos if m.get("audio_available") and m.get("is_deleted")), "status": "ok"}

    # ── Calendar ──────────────────────────────────────────────────────────────

    def _calendar_stats(self, backup) -> dict:
        """Events in the person's own calendars, events in every other calendar, the person's calendars,
        how many of those have events, and whether the calendar could be read.

        events counts the events in "normal" calendars (the screen's "All
        calendars"), other_events those in holidays, birthdays, Found in Mail
        and subscribed calendars (the screen's "Other calendars"), calendars
        the normal ones, empty ones included (an iPhone has a local calendar
        and often empty iCloud ones), with_events the normal ones with at
        least one event. status as for _voice_memo_stats, from the event list
        the screen shows.
        """
        extractor = self._calendar_extractor
        if extractor is None:
            from calendar_events import CalendarExtractor
            extractor = CalendarExtractor()
        none = {"events": 0, "other_events": 0, "calendars": 0, "with_events": 0}
        listed = extractor.list_calendars(backup)
        if listed.get("error") and listed.get("empty_reason") != "unsupported_format":
            return {**none, "status": "error", "error": listed["error"]}
        if listed.get("empty_reason") == "unsupported_format":
            return {**none, "status": "unsupported_format"}
        calendars = listed.get("calendars") or []
        kinds = {c.get("id"): c.get("kind") for c in calendars}
        own = sum(1 for c in calendars if c.get("kind") == "normal")
        found = extractor.list_events(backup)
        if found.get("error") and found.get("empty_reason") != "unsupported_format":
            return {**none, "status": "error", "error": found["error"]}
        events = found.get("events") or []
        if not events:
            return {**none, "calendars": own, "status": found.get("empty_reason") or "no_records"}
        mine = [e for e in events if kinds.get(e.get("calendar_id"), "normal") == "normal"]
        return {"events": len(mine), "other_events": len(events) - len(mine), "calendars": own,
                "with_events": len({e.get("calendar_id") for e in mine}), "status": "ok"}

    # ── Web history ───────────────────────────────────────────────────────────

    def _web_history(self, backup) -> dict:
        extractor = self._browser_history_extractor
        if extractor is None:
            from browser_history import BrowserHistoryExtractor
            extractor = BrowserHistoryExtractor()
        result = extractor.list_browser_history(backup, "all", 0, 1)
        if result.get("error"):
            raise RuntimeError(result["error"])
        return result

    # ── Voicemails ────────────────────────────────────────────────────────────

    def _voicemail_stats(self, backup) -> dict:
        """Voicemails that aren't deleted (the Voicemail and Spam lists), from every store."""
        result = CoreVoicemailExtractor().voicemail_rows(backup)
        if "error" in result:
            raise RuntimeError(result["error"])
        rows = [r for r in result["rows"] if r["folder"] != "deleted"]
        read_count = sum(1 for r in rows if r["flags"] & 1)
        return {
            "incomplete": result.get("incomplete"),
            "total": len(rows),
            "total_duration_seconds": sum(float(r["duration"] or 0) for r in rows),
            "read": read_count,
            "unread": len(rows) - read_count,
            "spam": sum(1 for r in rows if r["folder"] == "spam"),
            "deleted": len(result["rows"]) - len(rows),
        }
