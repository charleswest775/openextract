"""
The order a saved conversation is written in: newest first, as the app's own lists are.

The readers keep handing over a chat oldest first (the order a file's name, a PDF's parts and
WhatsApp's arrival order go by); only the writers turn it round, all of them here, so that
every format of every save reads the same way.
"""

from datetime import datetime
from typing import Callable, Iterable, Optional

from local_dates import format_day, format_time


def newest_first(items: Iterable) -> list:
    """``items``, which are oldest first, the other way round."""
    return list(items)[::-1]


def with_days_newest_first(items: Iterable, when: Callable[[object], Optional[datetime]],
                           raw: Callable[[object], str]) -> list:
    """[(item, day heading or "", time)], newest first, for a page with a heading on each day.

    ``items`` are oldest first. ``when`` is an item's date in local time (None when it has none
    that can be read: then ``raw``, its date as it came, stands for its time).

    WhatsApp keeps a chat in arrival order, and a message that arrived late can carry an earlier
    date. It stays where it arrived, under the day it arrived on, with its own date written out.
    That day is known only from what came before it, so the days are worked out oldest first.
    """
    placed, current = [], None
    for item in items:
        dt = when(item)
        if dt is None:
            placed.append((item, current, raw(item)))
            continue
        day = dt.date()
        if current is None or day > current:
            current = day
        time = format_time(dt) if day == current else f"{format_day(dt)}, {format_time(dt)}"
        placed.append((item, current, time))
    rows, shown = [], None
    for item, day, time in reversed(placed):
        rows.append((item, format_day(day) if day is not None and day != shown else "", time))
        shown = day
    return rows
