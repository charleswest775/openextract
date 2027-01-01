"""
The years a backup has anything from, for the calendar people pick dates in.

It offers no others: getting to 2019 is one click, and a date with nothing in the backup can't be
picked by mistake. So it has to miss none. It goes by what the Year view counts (year_counts.py),
and the photos that leaves out on purpose, which are hidden or only in iCloud.
"""

from photos import asset_table
from year_counts import _APPLE_UNIX_DELTA, ALL_TYPES, _local_day

# One with no usable date can be kept as a day thousands of years away
_LAST_YEAR = 2100


def _photo_days(backup, photos) -> set:
    """Every local day with a photo, 'YYYY-MM-DD'."""
    conn = photos._inner._open_photos_db(backup)
    if conn is None:
        return set()
    try:
        day = f"strftime('%Y-%m-%d', ZDATECREATED + {_APPLE_UNIX_DELTA}, 'unixepoch', 'localtime')"
        return {row[0] for row in conn.execute(
            f"SELECT DISTINCT {day} FROM {asset_table(conn)} WHERE ZDATECREATED > 0 OR ZDATECREATED < 0") if row[0]}
    finally:
        conn.close()


def backup_days(backup, contacts: dict, counter, photos) -> dict:
    """``{"years", "first", "last", "complete"}``: the years with anything from them, the first day,
    the last (the day it was made, usually), and whether everything could be read: if not, a year may be missing.
    """
    days, complete = set(), True
    for kind in ALL_TYPES:
        try:
            days.update(day for year in counter._counts(backup, contacts, kind, None).values() for day in year)
        except Exception:
            complete = False
    complete = complete and not counter.incomplete(backup)
    try:
        days |= _photo_days(backup, photos)
    except Exception:
        complete = False
    # Up to the day it was made, whether or not that day has anything
    info = getattr(backup, "info", None)
    days.add(_local_day(info.get("last_backup") if isinstance(info, dict) else None))
    days = {d for d in days if d and len(d) == 10 and int(d[:4]) <= _LAST_YEAR}
    return {
        "years": sorted({int(d[:4]) for d in days}),
        "first": min(days, default=None),
        "last": max(days, default=None),
        "complete": complete,
    }
