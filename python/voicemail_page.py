"""
The page a voicemail save opens with: every voicemail saved, newest first, each with a player.

It's one file that needs nothing from the network. Its script only filters what's on the page
(by list, by caller, by words) and stops one recording when another starts; without the script
every voicemail still shows and plays. The players point at the files beside it
(voicemail.py says where), so the page works for as long as the folder is kept together.
"""

import html
from dataclasses import dataclass
from datetime import tzinfo
from typing import Optional
from urllib.parse import quote

from calls import call_duration
from local_dates import format_day, format_time, local_datetime
from messages import EXPORT_FOOTER_HTML
from record_document import date_span, plural

NO_DATE = "Date not known"


@dataclass
class SavedVoicemail:
    """One voicemail as it was saved: its files as paths from the page, "" for none."""
    vm: dict               # as list_voicemails gives it
    list_name: str         # "Voicemail", "Spam" or "Deleted"
    mp3: str = ""
    original: str = ""

    @property
    def best(self) -> str:
        """The file to open: the MP3 when there is one."""
        return self.mp3 or self.original


def caller(vm: dict) -> str:
    return (vm.get("contact_name") or "").strip() or (vm.get("phone_number") or "").strip() or "Unknown"


def page_html(title: str, saved: list, tz: Optional[tzinfo] = None) -> str:
    """The whole page. ``saved``: SavedVoicemails, in the order to show them. All the backup's text is escaped."""
    span = date_span((s.vm.get("date_received") for s in saved), tz)
    summary = " · ".join(p for p in (plural(len(saved), "voicemail"), span) if p)
    parts = [
        '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width, initial-scale=1">'
        f"<title>{_esc(title)}</title>\n<style>{_CSS}</style></head><body>\n",
        f'<h1>{_esc(title)}</h1>\n<p class="summary">{_esc(summary)}</p>\n',
        _filters(saved),
    ]
    year = None
    for one in saved:
        dt = local_datetime(one.vm.get("date_received"), tz)
        its_year = str(dt.year) if dt is not None else NO_DATE
        if its_year != year:
            if year is not None:
                parts.append("</section>\n")
            parts.append(f"<section>\n<h2>{its_year}</h2>\n")
            year = its_year
        parts.append(_voicemail(one, dt, tz))
    if year is not None:
        parts.append("</section>\n")
    parts.append('<p class="none" id="none" hidden>No voicemails match.</p>\n')
    parts.append(f"{EXPORT_FOOTER_HTML}<script>{_SCRIPT}</script>\n</body></html>\n")
    return "".join(parts)


def _esc(value) -> str:
    return html.escape(str(value if value is not None else ""))


def _filters(saved: list) -> str:
    """The search box, the lists (when there's more than one) and the callers. The script shows them."""
    lists: dict = {}
    callers: dict = {}
    for one in saved:
        lists[one.list_name] = lists.get(one.list_name, 0) + 1
        who = caller(one.vm)
        callers[who] = callers.get(who, 0) + 1
    out = ['<div class="filters" id="filters" hidden>\n',
           '<input type="search" id="search" placeholder="Search names, numbers and transcripts" '
           'aria-label="Search names, numbers and transcripts">\n']
    if len(callers) > 1:
        out.append(f'<select id="caller" aria-label="Who called"><option value="">Everyone ({len(saved):,})</option>')
        out += [f'<option value="{_esc(who)}">{_esc(who)} ({n:,})</option>'
                for who, n in sorted(callers.items(), key=lambda c: c[0].casefold())]
        out.append("</select>\n")
    if len(lists) > 1:
        out.append('<div class="lists" role="group" aria-label="List">'
                   f'<button type="button" data-list="" aria-pressed="true">All ({len(saved):,})</button>')
        out += [f'<button type="button" data-list="{name}" aria-pressed="false">{name} ({lists[name]:,})</button>'
                for name in ("Voicemail", "Spam", "Deleted") if name in lists]
        out.append("</div>\n")
    out.append('<span class="count" id="count" role="status"></span>\n</div>\n')
    return "".join(out)


def _voicemail(one: SavedVoicemail, dt, tz) -> str:
    vm = one.vm
    who, number = caller(vm), (vm.get("phone_number") or "").strip()
    if dt is not None:
        when = f"{format_day(dt)}, {format_time(dt)}"
    else:
        # The file's date is often close to the voicemail's, but isn't it (OE-389)
        file_dt = local_datetime(vm.get("file_date"), tz)
        when = NO_DATE + (f" · recording's file dated {format_day(file_dt)}" if file_dt is not None else "")
    tag = "" if one.list_name == "Voicemail" else f' <span class="tag">{one.list_name}</span>'
    out = [f'<article data-list="{one.list_name}" data-caller="{_esc(who)}">\n',
           f'<div class="who"><strong>{_esc(who)}</strong>'
           + (f' <span class="number">{_esc(number)}</span>' if number and number != who else "") + f"{tag}</div>\n",
           f'<div class="when">{_esc(" · ".join(p for p in (when, call_duration(vm.get("duration"))) if p))}</div>\n']
    if one.mp3:
        out.append(f'<audio controls preload="none" src="{_href(one.mp3)}"></audio>\n')
    if vm.get("transcript"):
        out.append(f'<p class="transcript">{_esc(vm["transcript"])}</p>\n')
    links = []
    if one.mp3:
        links.append(f'<a href="{_href(one.mp3)}">MP3</a>')
    if one.original:
        links.append(f'<a href="{_href(one.original)}">iPhone\'s original (AMR)</a>')
    if not one.original:
        out.append('<p class="note">Its recording isn\'t in the backup.</p>\n')
    elif not one.mp3:
        out.append('<p class="note">This recording couldn\'t be made into an MP3. '
                   "The iPhone's original may still open in a player such as VLC.</p>\n")
    if links:
        out.append(f'<div class="files">{" · ".join(links)}</div>\n')
    out.append("</article>\n")
    return "".join(out)


def _href(path: str) -> str:
    return _esc(quote(path))


_CSS = """
body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; max-width: 720px; margin: 0 auto; padding: 20px; background: #f5f5f5; color: #111; }
[hidden] { display: none !important; }
h1 { font-size: 22px; color: #222; margin: 0 0 4px; }
.summary { font-size: 13px; color: #666; margin: 0 0 14px; }
h2 { font-size: 15px; color: #444; margin: 24px 0 8px; }
.filters { position: sticky; top: 0; z-index: 1; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 0; background: #f5f5f5; }
.filters input, .filters select, .filters button { font: inherit; font-size: 14px; color: #111; background: #fff; border: 1px solid #ccc; border-radius: 8px; padding: 7px 10px; }
.filters input { flex: 1 1 240px; min-width: 0; }
.filters select { max-width: 240px; }
.filters button { cursor: pointer; }
.filters button[aria-pressed="true"] { background: #333; border-color: #333; color: #fff; }
.lists { display: flex; flex-wrap: wrap; gap: 6px; }
.count { font-size: 12px; color: #666; }
article { background: #fff; border: 1px solid #e5e5e5; border-radius: 10px; padding: 12px 14px; margin: 0 0 8px; overflow-wrap: anywhere; }
.who { font-size: 15px; }
.number, .when { font-size: 13px; color: #666; }
.tag { font-size: 11px; color: #555; background: #eee; border-radius: 6px; padding: 2px 6px; }
.when { margin-top: 2px; }
audio { display: block; width: 100%; height: 40px; margin: 8px 0 4px; }
.transcript { font-size: 14px; line-height: 1.5; margin: 8px 0 4px; white-space: pre-wrap; }
.note { font-size: 13px; color: #666; margin: 6px 0 2px; }
.files { font-size: 12px; color: #666; }
.files a { color: #0a5bb5; }
.none { font-size: 14px; color: #666; }
@media print {
  body { background: #fff; max-width: none; padding: 0; }
  .filters, audio, .files { display: none; }
  article { break-inside: avoid; }
}
"""

# Only what's on the page: nothing of the backup's is ever put into this script
_SCRIPT = """
(function () {
  var rows = [].slice.call(document.querySelectorAll('article')).map(function (el) {
    return { el: el, text: el.textContent.toLowerCase(), digits: el.querySelector('.who').textContent.replace(/\\D/g, '') };
  });
  var search = document.getElementById('search'), caller = document.getElementById('caller');
  var buttons = [].slice.call(document.querySelectorAll('[aria-pressed]')), list = '';
  function show() {
    var words = search.value.toLowerCase().split(/\\s+/).filter(Boolean), who = caller ? caller.value : '', n = 0;
    var number = /^[\\d\\s()+.-]+$/.test(search.value) ? search.value.replace(/\\D/g, '') : '';
    rows.forEach(function (r) {
      var on = (!list || r.el.dataset.list === list) && (!who || r.el.dataset.caller === who)
        && ((number.length > 2 && r.digits.indexOf(number) >= 0) || words.every(function (w) { return r.text.indexOf(w) >= 0; }));
      r.el.hidden = !on;
      if (on) n++;
    });
    [].forEach.call(document.querySelectorAll('section'), function (s) { s.hidden = !s.querySelector('article:not([hidden])'); });
    document.getElementById('none').hidden = n > 0;
    document.getElementById('count').textContent = n === rows.length ? '' : n.toLocaleString() + ' of ' + rows.length.toLocaleString();
  }
  search.addEventListener('input', show);
  if (caller) caller.addEventListener('change', show);
  buttons.forEach(function (b) {
    b.addEventListener('click', function () {
      list = b.dataset.list;
      buttons.forEach(function (o) { o.setAttribute('aria-pressed', String(o === b)); });
      show();
    });
  });
  document.addEventListener('play', function (e) {
    [].forEach.call(document.querySelectorAll('audio'), function (a) { if (a !== e.target) a.pause(); });
  }, true);
  document.getElementById('filters').hidden = false;
  show();
})();
"""
