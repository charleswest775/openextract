"""
Contact resolution.

Thin shim over ``ios_backup_core.contacts``. The library's ``ContactResolver``
already implements per-UDID caching and ``clear_cache``, so it's used as it is,
but for what a card without a name is called, along with the module-level
``resolve_contact`` helper.
"""

from ios_backup_core.contacts import (
    ContactResolver as _CoreContactResolver,
    resolve_contact,
    normalize_phone,
)

__all__ = ["ContactResolver", "resolve_contact", "normalize_phone"]


class ContactResolver(_CoreContactResolver):
    def list_contacts(self, backup) -> dict:
        """The library's list. A card with no name or company on it is called by its number, or else its
        email address, as the iPhone and the rest of the app have it: the library calls every one of them
        "Unknown", and so did the saved cards. One with neither keeps that."""
        listed = super().list_contacts(backup)
        for card in listed["contacts"]:
            if not (card["first_name"] + card["last_name"]).strip() and not card["organization"]:
                card["display_name"] = next((a for a in card["phones"] + card["emails"] if a), card["display_name"])
        return listed
