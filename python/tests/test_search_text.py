"""The engine's own searches (python/search_text.py) find what the app's do.

Both run the cases in fixtures/search.json (scripts/search.test.mjs is the TypeScript side), so a rule changed in
one and not the other fails here or there. What a search over a real store finds is in test_whatsapp_engine.py and
test_rpc_contract.py.
"""

import json
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import search_text  # noqa: E402

FIXTURE = os.path.join(os.path.dirname(__file__), "fixtures", "search.json")


class SearchTextTest(unittest.TestCase):

    def test_every_case_is_found_as_the_app_finds_it(self):
        with open(FIXTURE, encoding="utf-8") as f:
            cases = json.load(f)["cases"]
        self.assertGreater(len(cases), 20)
        for case in cases:
            with self.subTest(search=case["search"], text=case["text"]):
                self.assertEqual(search_text.finder(case["search"])(case["text"]), bool(case["marked"]))

    def test_nothing_to_look_for_is_in_every_text_and_no_text_has_anything(self):
        self.assertTrue(search_text.finder(' "" ')("Bread"))
        for no_text in (None, b"bread", 7):
            self.assertFalse(search_text.finder("bread")(no_text))


if __name__ == "__main__":
    unittest.main()
