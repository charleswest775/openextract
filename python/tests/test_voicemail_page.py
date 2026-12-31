"""The page a voicemail save opens with (python/voicemail_page.py)."""

import os
import re
import sys
import unittest
from datetime import timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from voicemail_page import SavedVoicemail, page_html  # noqa: E402


def saved(name="Mum", number="+15550000001", date="2024-07-05T21:05:09+00:00", list_name="Voicemail", files=True, **vm):
    return SavedVoicemail({"contact_name": name, "phone_number": number, "date_received": date, "duration": 76,
                           "transcript": "", **vm}, list_name,
                          *(("MP3/a #1.mp3", "Original AMR/a #1.amr") if files else ()))


def page(*voicemails) -> str:
    return page_html("Voicemails", list(voicemails), timezone.utc)


class VoicemailPageTest(unittest.TestCase):
    def test_each_voicemail_with_a_player_and_its_files(self):
        html = page(saved(transcript="Call me back"))
        self.assertIn('<audio controls preload="none" src="MP3/a%20%231.mp3"></audio>', html)
        self.assertIn('href="Original%20AMR/a%20%231.amr"', html)
        self.assertIn("Jul 5, 2024, 9:05 PM · 1m 16s", html)
        self.assertIn('<span class="number">+15550000001</span>', html)
        self.assertIn("Call me back", html)

    def test_years_in_the_order_given_and_no_date_said(self):
        html = page(saved(), saved(date="2023-01-02T03:04:05+00:00"),
                    saved(name="", number="", date="", file_date="2022-05-06T00:00:00+00:00", list_name="Deleted"))
        self.assertEqual(re.findall(r"<h2>([^<]+)</h2>", html), ["2024", "2023", "Date not known"])
        self.assertIn("Date not known · recording&#x27;s file dated May 6, 2022", html)
        self.assertEqual(html.count("<section>"), html.count("</section>"))

    def test_filters_only_where_there_is_a_choice(self):
        one = page(saved(), saved())
        self.assertNotIn("data-list=\"\"", one)
        self.assertNotIn("<select", one)
        many = page(saved(), saved(name="Dentist", list_name="Spam"), saved(list_name="Deleted"))
        self.assertEqual(re.findall(r'<button [^>]*>([^<]+)</button>', many),
                         ["All (3)", "Voicemail (1)", "Spam (1)", "Deleted (1)"])
        self.assertEqual(re.findall(r"<option [^>]*>([^<]+)</option>", many), ["Everyone (3)", "Dentist (1)", "Mum (2)"])

    def test_text_from_the_backup_stays_text(self):
        evil = '"><script>alert(1)</script><img src=x onerror=alert(1)>'
        html = page(saved(name=evil, number=evil, transcript=f"</article>{evil}"), saved())
        self.assertEqual(html.count("<script>"), 1)  # the page's own
        self.assertNotIn("<img", html)
        self.assertEqual(html.count("</article>"), 2)

    def test_nothing_comes_from_the_network(self):
        html = page(saved())
        self.assertEqual(re.findall(r'(?:src|href)="(https?:[^"]+)"', html), ["https://www.openextract.app"])  # a link


if __name__ == "__main__":
    unittest.main()
