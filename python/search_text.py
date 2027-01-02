"""Whether a text has what was searched for, by the app's own rules (src/lib/search.ts).

Case and accents don't count ("lukasz" finds "Łukasz"; a ł that was typed finds only ł), nor does the hyphen inside a
word ("wifi" finds "Wi-Fi", "wi-fi" finds "wifi"), every word must be there but in any order, and text in quotes as
written. Not here, because the app does it and then names the messages it found: a phone number written another way,
and who or which chat a message is from. tests/fixtures/search.json holds both to the same rules.

A search goes through every message of a store, hundreds of thousands at times, so the order things are asked in counts.
"""

import re
import unicodedata
from typing import Callable

# Letters that aren't another one with an accent, but are typed as one without them on the keyboard. A ł, ø or đ that
# was typed is meant, and finds only itself. Not ı and ß: their capitals are I and SS, so "ışık" has to find "Işık".
_OWN = {"ł": "l", "ø": "o", "đ": "d"}
_TYPED_AS = {"ı": "i", "ß": "ss"}
_EITHER = {plain: f"[{plain}{own}]" for own, plain in _OWN.items()}
# Only between letters: dates and numbers keep theirs
_HYPHEN = re.compile("[-\u2010\u2011](?<=[^\\W\\d_].)(?=[^\\W\\d_])")
_PIECES = re.compile(r'"([^"]*)"?|(\S+)')


class _Plain(dict):
    """For str.translate: each character as it's typed, None for an accent. Filled in as characters turn up."""

    def __init__(self, typed_as: dict):
        super().__init__()
        self._typed_as = typed_as

    def __missing__(self, code: int):
        char = chr(code)
        self[code] = plain = None if unicodedata.category(char)[0] == "M" else self._typed_as.get(char, char)
        return plain


_plain = _Plain({**_TYPED_AS, **_OWN})
_exact = _Plain(_TYPED_AS)


def fold(text: str, letters: _Plain = _plain) -> str:
    """Lower case, without accents: "Café" -> "cafe", "Łukasz" -> "lukasz", or "łukasz" with ``_exact``."""
    return text.lower() if text.isascii() else unicodedata.normalize("NFD", text).lower().translate(letters)


def _as_typed(text: str) -> str:
    """A pattern for texts folded with ``_exact``: a ł, ø or đ finds itself, and a plain letter finds both."""
    return "".join(_EITHER.get(c) or re.escape(c) for c in text)


def _word_start(pattern: str) -> re.Pattern:
    """Where a word starts with what ``pattern`` finds."""
    return re.compile(rf"{pattern}(?<![^\W_]{pattern})")


def finder(query: str) -> Callable[[object], bool]:
    """A check for one text at a time: whether it has everything ``query`` asks for."""
    phrases, words, own = [], [], []
    for quoted, word in _PIECES.findall(query):
        if word:
            words.append((fold(word), _word_start(re.escape(_HYPHEN.sub("", fold(word))))))
        elif quoted.strip():
            phrases.append(fold(quoted.strip()))
        typed = fold(word or quoted.strip(), _exact)
        if any(c in typed for c in _OWN):
            own.append((re.compile(_as_typed(typed)), _word_start(_as_typed(_HYPHEN.sub("", typed))) if word else None))

    def finds(given: object) -> bool:
        if not isinstance(given, str):
            return False
        text = fold(given)
        for phrase in phrases:
            if phrase not in text:
                return False
        joined = None
        for word, start in words:
            if word in text:
                continue
            if joined is None:
                joined = _HYPHEN.sub("", text)
            if not start.search(joined):
                return False
        if not own:
            return True
        # It's there with plain letters. Is it there with the ł, ø or đ that was typed?
        text = fold(given, _exact)
        joined = _HYPHEN.sub("", text)
        return all(typed.search(text) or (start and start.search(joined)) for typed, start in own)

    return finds
