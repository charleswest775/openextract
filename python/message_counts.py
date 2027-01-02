"""
Which rows of sms.db are messages: the one rule behind every number of messages the app shows.

sms.db keeps a tapback (a heart or a thumbs up put on a message) as a row of its own, beside the
messages. Counting rows gave Messages 1,440 with somebody whom People, which lists the messages
themselves, gave 1,417, and people who compared the two trusted neither. A reaction isn't a
message, and neither is the hidden row behind a location shared from Maps or Find My, which no
screen shows. Everything else in a conversation counts, its "Karin named the conversation" lines
included, as each has a line on screen.

Rows still matter for reading a conversation: get_messages' offsets and ``total`` count every
one, and so does ``row_count`` in the conversation list. Paging by the number of messages would
leave the oldest ones out.
"""

import json
from typing import Optional

from ios_backup_core.text import _type_from_bundle_id
from ios_backup_core.timestamps import apple_date_range_sql


def is_message(conn) -> tuple:
    """A condition on ``m``, a row of sms.db's ``message``, that it's a message, and its parameters."""
    columns = {r[1] for r in conn.execute("PRAGMA table_info(message)")}
    where, params = ["1"], []
    if "associated_message_type" in columns:
        where.append("COALESCE(m.associated_message_type, 0) = 0")
    if "balloon_bundle_id" in columns:
        hidden = [
            bundle for (bundle,) in conn.execute(
                "SELECT DISTINCT balloon_bundle_id FROM message WHERE balloon_bundle_id IS NOT NULL")
            if _type_from_bundle_id(bundle) == "location"
        ]
        if hidden:
            where.append("(m.balloon_bundle_id IS NULL OR m.balloon_bundle_id NOT IN"
                         " (SELECT value FROM json_each(?)))")
            params.append(json.dumps(hidden))
    return " AND ".join(where), params


class MessageCounts:
    """How many messages the conversations of one sms.db have, read once."""

    def __init__(self, conn):
        self._where, self._params = is_message(conn)
        self._by_chat = dict(tuple(row) for row in conn.execute(
            f"""SELECT cmj.chat_id, COUNT(DISTINCT m.ROWID)
                FROM chat_message_join cmj JOIN message m ON m.ROWID = cmj.message_id
                WHERE {self._where} GROUP BY cmj.chat_id""", self._params))

    def in_chat(self, conn, chat_id: int, date_from: Optional[str] = None, date_to: Optional[str] = None) -> int:
        """One conversation's messages; with dates (ISO, both included), those sent between them."""
        dates, date_params = apple_date_range_sql("m.date", date_from, date_to)
        if not dates:
            return self._by_chat.get(chat_id, 0)
        return conn.execute(
            f"""SELECT COUNT(DISTINCT m.ROWID)
                FROM chat_message_join cmj JOIN message m ON m.ROWID = cmj.message_id
                WHERE cmj.chat_id = ? AND {self._where} AND {dates}""",
            [chat_id, *self._params, *date_params]).fetchone()[0]


def in_save(messages: list) -> dict:
    """What a save's result says it holds: its messages, and the reactions written among them."""
    reactions = sum(1 for m in messages if m.get("is_reaction"))
    return {"message_count": len(messages) - reactions, "reaction_count": reactions}
