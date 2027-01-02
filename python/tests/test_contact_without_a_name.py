"""
What a card with no name on it is called (python/contacts.py): its number, or else its email address. The
library calls each one "Unknown", and a save of 900 contacts had 14 people by that name in it.
"""

from __future__ import annotations

import os
import sqlite3
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

from contacts import ContactResolver  # noqa: E402

# (first, last, organization, phones, emails) and what the card is called
CARDS = [
    (("Hazel", "Brandvold", None, ["+1 916 555 0101"], []), "Hazel Brandvold"),
    ((None, None, None, ["+1 510 555 0180", "+1 510 555 0181"], ["h@example.com"]), "+1 510 555 0180"),
    (("", "", "", [], ["shop@example.com"]), "shop@example.com"),
    ((None, None, "Alderbrook Vet", ["+1 503 555 0199"], []), "Alderbrook Vet"),
    (("Unknown", None, None, ["+1 503 555 0100"], []), "Unknown"),  # somebody saved that way
    ((None, None, None, [], []), "Unknown"),  # nothing else to call it
]


class Backup:
    udid = "NAMELESS"
    info: dict = {}

    def __init__(self, path):
        self.path = path

    def get_file(self, relative_path, domain="HomeDomain"):
        return self.path if relative_path == ContactResolver.ADDRESS_BOOK_PATH else None


def test_a_card_without_a_name_is_called_by_its_number_or_address(tmp_path):
    path = str(tmp_path / "AddressBook.sqlitedb")
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE ABPerson (ROWID INTEGER PRIMARY KEY, First TEXT, Last TEXT, Organization TEXT, Department TEXT, Note TEXT)")
    conn.execute("CREATE TABLE ABMultiValue (record_id INTEGER, property INTEGER, value TEXT)")
    for n, ((first, last, organization, phones, emails), _) in enumerate(CARDS, start=1):
        conn.execute("INSERT INTO ABPerson VALUES (?, ?, ?, ?, NULL, NULL)", (n, first, last, organization))
        conn.executemany("INSERT INTO ABMultiValue VALUES (?, ?, ?)", [(n, 3, p) for p in phones] + [(n, 4, e) for e in emails])
    conn.commit()
    conn.close()
    cards = {c["id"]: c for c in ContactResolver().list_contacts(Backup(path))["contacts"]}
    assert [cards[n]["display_name"] for n in range(1, len(CARDS) + 1)] == [name for _, name in CARDS]
    # Only what it's called: nothing is put where a name goes
    assert (cards[2]["first_name"], cards[2]["last_name"], cards[2]["phones"]) == ("", "", ["+1 510 555 0180", "+1 510 555 0181"])
