// Tests for the Calendar screen (src/components/explore/CalendarExplorer.tsx):
// what it asks the engine for, the list of calendars (the person's own grouped
// by account, then the quiet Other calendars, never part of All calendars),
// the agenda as one list, newest first, with its days and rows
// (all-day, several days, floating, in a time zone), a repeating event listed
// once with how it repeats, an event's details, search (in every calendar), saving (what's
// listed, or every calendar with Save all), and the empty and unreadable states. The component runs in
// a small stand-in for React's hooks (as in podcasts-screen.test.mjs) and
// renders with react-dom/server. The file re-runs itself in other time zones
// (last line): an all-day or floating event must land on the same day in all of
// them. Data is fictional, with example.com addresses.
// Run with: node --test scripts/calendar-screen.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { enUS, rerunInTimeZones } from './test-helpers/time-zones.mjs';

// ── A stand-in for React's hooks ─────────────────────────────────────────────

function hooksRuntime() {
  let current = null;
  const R = {
    useState(init) {
      const c = current, k = c.i++;
      if (!(k in c.slots)) c.slots[k] = { value: typeof init === 'function' ? init() : init };
      const s = c.slots[k];
      return [s.value, v => { s.value = typeof v === 'function' ? v(s.value) : v; }];
    },
    useRef(init) {
      const c = current, k = c.i++;
      if (!(k in c.slots)) c.slots[k] = { current: init };
      return c.slots[k];
    },
    useEffect(fn, deps) {
      const c = current, k = c.i++;
      const prev = c.slots[k];
      if (prev && deps && prev.deps && deps.length === prev.deps.length && deps.every((d, j) => Object.is(d, prev.deps[j]))) return;
      c.queue.push({ k, fn, deps });
    },
    useLayoutEffect: (fn, deps) => R.useEffect(fn, deps),
    useMemo: fn => fn(),
    useCallback: fn => fn,
  };

  function mount(Component, props) {
    const c = { slots: [], i: 0, queue: [], props, out: null };
    const render = () => {
      current = c;
      c.i = 0;
      try { c.out = Component(c.props); } finally { current = null; }
      const queue = c.queue;
      c.queue = [];
      for (const { k, fn, deps } of queue) {
        c.slots[k]?.cleanup?.();
        c.slots[k] = { deps, cleanup: fn() };
      }
    };
    render();
    return {
      get out() { return c.out; },
      rerender(next) { if (next) c.props = { ...c.props, ...next }; render(); return c.out; },
    };
  }
  return { R, mount };
}

function find(tree, test) {
  if (tree == null || typeof tree !== 'object') return null;
  if (Array.isArray(tree)) {
    for (const x of tree) { const f = find(x, test); if (f) return f; }
    return null;
  }
  if (test(tree)) return tree;
  return find(tree.props?.children, test) ?? find(tree.props?.actions, test);
}

function findAll(tree, test, out = []) {
  if (tree == null || typeof tree !== 'object') return out;
  if (Array.isArray(tree)) { tree.forEach(x => findAll(x, test, out)); return out; }
  if (test(tree)) out.push(tree);
  findAll(tree.props?.children, test, out);
  return out;
}

/** What a link says: its one Highlight's text. */
const shown = link => link.props.children.props.text;

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
const plain = s => s.replace(/\s+/g, ' ');

// ── Fictional data ───────────────────────────────────────────────────────────

const ICLOUD = { id: 2, name: 'iCloud', type: 'caldav', disabled: false };
const calendar = over => ({
  id: 1, title: 'Home', color: '#34AADC', account: ICLOUD, kind: 'normal', read_only: false, subscription_url: null,
  sharing: 'not_shared', owner_email: 'me@example.com', event_count: 0, ...over,
});
const event = over => ({
  id: 1, uid: null, calendar_id: 1, title: 'Event', notes: null, url: null, conference_url: null,
  all_day: false, floating: false, start: null, end: null, start_day: null, end_day: null, days: null,
  wall_start: null, wall_end: null, time_zone: null, end_time_zone: null, status: 'none', availability: 'busy',
  location: null, recurrence: null, exceptions: [], detached_from: null, organizer: null, attendees: [], alarms: [],
  year_unknown: false, created_date: null, modified_date: null, repeats: null, ...over,
});
const allDay = (start_day, end_day, over) => event({ all_day: true, floating: true, start_day, end_day, days: 1, ...over });
const WEEKLY = { frequency: 'weekly', interval: 1, count: null, until: null, by_day: ['TU'], by_month_day: [], by_month: [], by_set_pos: [], by_year_day: [], by_week_no: [], week_start: 'SU', last_start: null };

const PERSONAL = calendar({ id: 3, title: 'Personal', account: { id: 1, name: 'Default', type: 'local', disabled: false }, color: '#FF9500' });
const HOME = calendar({ id: 1, title: 'Home', event_count: 4 });
const WORK = calendar({ id: 2, title: 'Work', color: '#CC73E1', event_count: 2 });
const HOLIDAYS = calendar({ id: 4, title: 'US Holidays', kind: 'holidays', account: { id: 5, name: 'Subscribed Calendars', type: 'subscribed', disabled: false }, read_only: true, event_count: 2 });
const BIRTHDAYS = calendar({ id: 5, title: 'Birthdays', kind: 'birthdays', account: { id: 6, name: 'Other', type: 'other', disabled: false }, event_count: 0 });
const CALENDARS = [PERSONAL, HOME, WORK, HOLIDAYS, BIRTHDAYS];

// The backup was made on Nov 20, 2026
const EVENTS = [
  // Home: a trip after the backup, a weekly series that started in January, a floating appointment, a cancelled evening
  allDay('2026-12-24', '2026-12-26', { id: 10, calendar_id: 1, title: 'Trip to the coast', days: 3, alarms: [{ seconds_before: -32400 }, { seconds_before: 54000 }] }),
  event({
    id: 11, calendar_id: 1, title: 'Climbing', start: '2026-01-07T02:00:00+00:00', end: '2026-01-07T04:00:00+00:00',
    time_zone: 'America/Los_Angeles', recurrence: WEEKLY, repeats: 'Every week on Tuesday', exceptions: ['2026-02-03T02:00:00+00:00'],
    location: { title: 'Example Gym', address: '12 Rock St', latitude: null, longitude: null },
  }),
  event({ id: 12, calendar_id: 1, title: 'Dentist', floating: true, wall_start: '2026-03-02T09:00:00', wall_end: '2026-03-02T10:00:00', location: { title: 'Bright Smiles', address: null, latitude: null, longitude: null } }),
  event({ id: 13, calendar_id: 1, title: 'Book club', status: 'cancelled', start: '2026-04-10T02:00:00+00:00', end: '2026-04-10T04:00:00+00:00', time_zone: 'America/Los_Angeles' }),
  // Work: a meeting after the backup, with people, an alert and a meeting link; a kickoff before it
  event({
    id: 20, calendar_id: 2, title: 'Design review', start: '2026-12-01T17:00:00+00:00', end: '2026-12-01T18:00:00+00:00',
    time_zone: 'America/New_York', conference_url: 'https://meet.example.com/abc', url: 'https://example.com/agenda',
    notes: 'Bring the floor plans', alarms: [{ seconds_before: 900 }],
    organizer: { name: 'Pat Doe', email: 'pat@example.com', is_me: false },
    attendees: [
      { name: 'Jane Roe', email: 'me@example.com', phone: null, status: 'accepted', role: 'required', type: 'person', is_me: true },
      { name: null, email: 'robin@example.com', phone: null, status: 'tentative', role: 'optional', type: 'person', is_me: false },
    ],
  }),
  event({ id: 21, calendar_id: 2, title: 'Kickoff', start: '2026-02-02T17:00:00+00:00', end: '2026-02-02T18:00:00+00:00', time_zone: 'America/Los_Angeles' }),
  // US Holidays: one before the backup, one after it
  allDay('2026-07-04', '2026-07-04', { id: 40, calendar_id: 4, title: 'Independence Day' }),
  allDay('2026-11-26', '2026-11-26', { id: 41, calendar_id: 4, title: 'Thanksgiving' }),
];
const OWN = [10, 20, 13, 12, 21, 11]; // the person's own, as listed: newest day first

const engine = method => {
  if (method === 'list_calendars') return { calendars: CALENDARS };
  if (method === 'list_calendar_events') return { events: EVENTS, hidden_count: 0 };
  throw new Error(`unexpected ${method}`);
};

function screen(t, answers) {
  const bridge = fakeBridge({
    call: async (method, params) => {
      const a = answers(method, params);
      return a && 'success' in a ? a : { success: true, data: a };
    },
    openExternal: () => {},
    saveFolder: async () => '/Users/jane/Desktop',
  });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const saves = [];
  const areas = [];
  const stubs = {
    react: R,
    '../../hooks/useSaveAction': { useSaveAction: area => { areas.push(area); return { busy: false, run: fn => { saves.push(fn); } }; } },
    '../shared/Feedback': { ReportProblemButton: ({ area }) => createElement('button', { 'data-report': area }, 'Report this problem') },
    '../shared/OrganicLoader': () => createElement('span', { 'data-loader': '' }),
  };
  const CalendarExplorer = loadTs('src/components/explore/CalendarExplorer.tsx', { stubs }).default;
  return { bridge, saves, areas, mount: props => mount(CalendarExplorer, { udid: 'u1', query: '', ...props }) };
}

const calls = bridge => bridge.calls.filter(c => c[0] === 'call').map(c => [c[1], c[2]]);
const html = probe => renderToStaticMarkup(probe.out);
const navButton = (probe, title) => find(probe.out, el => el.props?.title === title && typeof el.props?.onClick === 'function' && 'dot' in el.props);
// The header's Save and Save all (SaveDialog.tsx SaveButtons)
const saveButtons = probe => find(probe.out, el => typeof el.props?.onSave === 'function' && 'narrowed' in el.props);
/** The words on the header's Save buttons, left to right. */
const buttonsOf = probe => [...renderToStaticMarkup(saveButtons(probe)).matchAll(/<button[^>]*>(.*?)<\/button>/g)].map(m => m[1].replace(/<[^>]+>/g, ''));
const shownIds = probe => findAll(probe.out, el => el.props?.event && typeof el.props?.onToggle === 'function').map(r => r.props.event.id);
const sorted = ids => [...ids].sort((a, b) => a - b);
const eventRow = (probe, id) => findAll(probe.out, el => el.props?.event && typeof el.props?.onToggle === 'function').find(r => r.props.event.id === id);

async function opened(t, answers = engine, props = {}) {
  const s = screen(t, answers);
  const probe = s.mount(props);
  await settle();
  probe.rerender();
  await settle();
  probe.rerender();
  return { ...s, probe };
}

async function pick(probe, title) {
  navButton(probe, title).props.onClick();
  probe.rerender();
  await settle();
  probe.rerender();
}

// ── With events ──────────────────────────────────────────────────────────────

test('opens on All calendars: the person\'s own events in one list, grouped by account at the left, other calendars apart', async t => {
  const { bridge, probe, areas } = await opened(t);
  assert.deepEqual(calls(bridge), [['list_calendars', { udid: 'u1' }], ['list_calendar_events', { udid: 'u1' }]]);
  assert.ok(areas.every(a => a === 'calendar'), 'saves report under Calendar');
  const out = html(probe);
  assert.match(out, /6 events/, 'the person\'s own events; holidays aren\'t counted');
  assert.match(out, /6 events in 2 calendars/, 'as the home tile counts: the empty Personal calendar isn\'t one');
  // The list: All calendars, then each account's calendars, then Other calendars
  for (const label of ['All calendars', '>On My iPhone<', '>iCloud<', '>Other calendars<', 'US Holidays']) assert.match(out, new RegExp(label));
  assert.ok(out.indexOf('>On My iPhone<') < out.indexOf('>iCloud<') && out.indexOf('>iCloud<') < out.indexOf('>Other calendars<'));
  assert.ok(out.indexOf('>Other calendars<') < out.indexOf('US Holidays'));
  assert.match(out, /aria-current="true"[^>]*>.*?All calendars/);
  assert.match(out, /Holidays · 2 events/);
  // An other calendar without events (Birthdays, always empty in a backup) isn't listed; an empty one of the person's own is
  assert.doesNotMatch(out, /Birthdays/);
  assert.match(out, />Personal<[\s\S]*?No events/);
  assert.match(out, /style="background-color:#CC73E1"/, 'each calendar has its colour');
  assert.doesNotMatch(out, /Thanksgiving|Independence Day/, 'another calendar\'s');
  if (enUS) {
    assert.match(out, /Thursday, December 24, 2026/, 'the trip under its own day');
    assert.match(out, />Dec 24 – Dec 26</, 'several days');
    assert.match(out, /Monday, March 2, 2026/, 'a floating event is on its own day in every zone');
    assert.match(plain(out), />9:00 – 10:00 AM</, 'and at its own time');
  }
  assert.doesNotMatch(out, /<img/);
  assert.doesNotMatch(out, /\bError\b/);
});

test('the one list runs from the newest day back, with what\'s still to come on top; the series once, at its start', async t => {
  const { probe } = await opened(t);
  assert.deepEqual(shownIds(probe), OWN);
  const out = html(probe);
  assert.doesNotMatch(out, /Upcoming|Past|as of|aria-pressed/, 'nothing divides it, and no line says where');
  assert.equal(out.split('>Climbing<').length, 2, 'a repeating event is listed once');
  assert.match(out, />Repeats every week on Tuesday</);
  assert.match(out, />A repeating event is listed once, on the day it started\.</);
  assert.match(out, />Cancelled</);
  assert.match(out, /line-through/);
  // With none of them listed, there's nothing to say about repeating
  assert.doesNotMatch(html({ out: probe.rerender({ query: 'dentist' }) }), /A repeating event/);
});

test('an event\'s details: when, where, who and their answers, alerts, links (through openExternal), notes, calendar', async t => {
  const { bridge, probe } = await opened(t);
  eventRow(probe, 20).props.onToggle();
  probe.rerender();
  const row = eventRow(probe, 20);
  assert.equal(row.props.open, true);
  const out = renderToStaticMarkup(row);
  assert.match(out, /aria-expanded="true"/);
  assert.match(out, />When</);
  assert.match(out, /Organized by Pat Doe/);
  assert.match(out, /Jane Roe<\/span> \(you\)|Jane Roe \(you\)/);
  assert.match(out, /· Accepted/);
  assert.match(out, /robin@example\.com/);
  assert.match(out, /· Maybe/);
  assert.match(out, />Alert</);
  assert.match(out, /15 minutes before/);
  assert.match(out, /Bring the floor plans/);
  assert.match(out, />Calendar</);
  assert.match(out, /Work/);
  const details = find(row.type(row.props), el => el.props?.event && el.props?.calendar !== undefined && !el.props.onToggle);
  const tree = details.type(details.props);
  const links = findAll(tree, el => el.type === 'button');
  assert.deepEqual(links.map(shown), ['https://meet.example.com/abc', 'https://example.com/agenda'], 'the address itself is what you click');
  links.forEach(l => l.props.onClick());
  assert.deepEqual(bridge.calls.filter(c => c[0] === 'openExternal'), [
    ['openExternal', 'https://meet.example.com/abc'], ['openExternal', 'https://example.com/agenda'],
  ]);
});

test('an event\'s address is somebody else\'s text: shown as written, once, and only http and https are links', async t => {
  const odd = 'https://example.com/?q=<b>50%25</b>&to=https://other.example.com/a%20b';
  const withUrl = over => method => (method === 'list_calendar_events'
    ? { events: [event({ id: 30, calendar_id: 1, title: 'Call', start: '2026-12-01T17:00:00+00:00', ...over })] } : engine(method));
  const linksOf = async over => {
    const { bridge, probe } = await opened(t, withUrl(over));
    eventRow(probe, 30).props.onToggle();
    probe.rerender();
    const row = eventRow(probe, 30);
    const details = find(row.type(row.props), el => el.props?.event && el.props?.calendar !== undefined && !el.props.onToggle);
    const links = findAll(details.type(details.props), el => el.type === 'button');
    links.forEach(l => l.props.onClick());
    return { links, markup: renderToStaticMarkup(row), sent: bridge.calls.filter(c => c[0] === 'openExternal').map(c => c[1]) };
  };
  let r = await linksOf({ url: ` ${odd} `, conference_url: odd });
  assert.deepEqual(r.links.map(shown), [odd], 'the same address twice is one link');
  assert.deepEqual(r.sent, [odd]);
  assert.ok(r.markup.includes('?q=&lt;b&gt;50%25&lt;/b&gt;&amp;to='), 'its text is never read as markup');
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'message:%3Cabc@example.com%3E', 'x-apple.systempreferences:', 'example.com']) {
    r = await linksOf({ url });
    assert.deepEqual([r.links.length, r.sent], [0, []], url);
  }
});

test('an all-day event\'s alerts are a time of day, as the spreadsheet says them', async t => {
  const { probe } = await opened(t);
  eventRow(probe, 10).props.onToggle();
  probe.rerender();
  const out = renderToStaticMarkup(eventRow(probe, 10));
  assert.match(out, />Alerts</);
  assert.match(out, /On the day at 9:00 AM, 1 day before at 9:00 AM/);
  assert.doesNotMatch(out, /hours (after|before)/);
});

test('a repeating event\'s details: how it repeats and the dates it skipped; a floating one says it has no time zone', async t => {
  const { probe } = await opened(t);
  eventRow(probe, 11).props.onToggle();
  probe.rerender();
  let out = renderToStaticMarkup(eventRow(probe, 11));
  assert.match(out, />Repeats</);
  assert.equal(out.split('Repeats every week on Tuesday').length - 1, 1, 'said once: in the details, not again as a chip');
  assert.match(out, /Skipped on /);
  assert.match(out, /Example Gym/);
  assert.match(out, /12 Rock St/);
  eventRow(probe, 12).props.onToggle();
  probe.rerender();
  out = renderToStaticMarkup(eventRow(probe, 12));
  assert.match(out, /This event has no time zone, so it&#x27;s at this time wherever you are\./);
  assert.equal(eventRow(probe, 11).props.open, false, 'one open at a time');
});

test('another calendar opens on its own, apart from All calendars', async t => {
  const { bridge, probe } = await opened(t);
  await pick(probe, 'US Holidays');
  const out = html(probe);
  assert.match(out, /aria-label="US Holidays"/);
  assert.match(out, /2 events/);
  assert.match(out, /Holidays · Read only|Holidays · 2 events/);
  assert.match(out, /Thanksgiving/);
  assert.doesNotMatch(out, /Design review|Trip to the coast/);
  assert.match(out, />All day</);
  if (enUS) assert.match(out, /Thursday, November 26, 2026/, 'an all-day holiday on its own day in every zone');
  assert.equal(calls(bridge).filter(([m]) => m === 'list_calendar_events').length, 1, 'the events were read once');
  assert.deepEqual(shownIds(probe), [41, 40], 'newest first here too');
  // A calendar of the person's own
  await pick(probe, 'Work');
  const work = html(probe);
  assert.match(work, /aria-label="Work"/);
  assert.match(work, /iCloud · 2 events/);
  assert.match(work, /Design review/);
  assert.doesNotMatch(work, /Trip to the coast/);
});

test('a calendar without events says so', async t => {
  const { probe } = await opened(t);
  await pick(probe, 'Personal');
  assert.match(html(probe), />No events\.</);
  assert.equal(saveButtons(probe).props.disabled, true);
  assert.deepEqual(buttonsOf(probe), ['Save']);
});

test('with no other calendar that has events, there\'s no Other calendars heading', async t => {
  const { probe } = await opened(t, method => (
    method === 'list_calendars' ? { calendars: [PERSONAL, HOME, WORK, BIRTHDAYS] } : { events: EVENTS.filter(e => e.calendar_id !== 4) }
  ));
  const out = html(probe);
  assert.match(out, /Trip to the coast/);
  assert.doesNotMatch(out, /Other calendars|Birthdays/);
});

test('with no events of the person\'s own, the screen opens on the first other calendar that has some', async t => {
  const cals = [calendar({ id: 1, title: 'Home', event_count: 0 }), HOLIDAYS];
  const { probe } = await opened(t, method => (
    method === 'list_calendars' ? { calendars: cals } : { events: EVENTS.filter(e => e.calendar_id === 4) }
  ));
  const out = html(probe);
  assert.match(out, /aria-label="US Holidays"/);
  assert.match(out, /Thanksgiving/);
});

test('the search box looks through titles, places, notes and people, and says where matches are', async t => {
  const { probe } = await opened(t);
  let out = html({ out: probe.rerender({ query: 'pat doe' }) });
  assert.match(out, /1 of 8 events/);
  assert.match(out, /Design review/);
  assert.match(out, /1 event matches/);
  assert.doesNotMatch(out, /1 event match</);
  assert.match(out, /No matches/, 'Home has none');
  out = html({ out: probe.rerender({ query: 'bright smiles' }) });
  assert.deepEqual(shownIds(probe), [12]);
  out = html({ out: probe.rerender({ query: 'xylophone' }) });
  assert.match(out, /0 of 8 events/);
  assert.match(out, /No events match &quot;xylophone&quot;/);
  assert.match(out, /Try an event&#x27;s title, its place, its notes or someone on it\./);
});

test('while searching, All calendars lists and counts the matches of every calendar; without a search only your own', async t => {
  const { probe } = await opened(t);
  const line = title => navButton(probe, title).props.line;
  assert.equal(line('All calendars'), '6 events in your calendars');
  let out = html({ out: probe.rerender({ query: 'thanksgiving' }) });
  assert.deepEqual(shownIds(probe), [41]);
  assert.equal(line('All calendars'), '1 event matches');
  assert.equal(line('US Holidays'), 'Holidays · 1 event matches');
  assert.match(out, /1 of 8 events/);
  assert.match(out, /8 events in 3 calendars/, 'the three it looked in');
  // A calendar that's open stays by itself, and says the match is elsewhere
  await pick(probe, 'Work');
  out = html(probe);
  assert.deepEqual(shownIds(probe), []);
  assert.match(out, /0 of 2 events/);
  assert.match(out, /No events in this calendar match &quot;thanksgiving&quot;/);
  assert.equal(line('All calendars'), '1 event matches');
  // The search cleared: the holidays are out again
  await pick(probe, 'All calendars');
  probe.rerender({ query: '' });
  assert.deepEqual(shownIds(probe), OWN);
});

test('opened on an event a search found: in its own calendar, with everything about it', async t => {
  for (const [id, calendar] of [[40, 'US Holidays'], [41, 'US Holidays'], [13, 'Home'], [20, 'Work']]) {
    const event = EVENTS.find(e => e.id === id);
    const { probe } = await opened(t, engine, { found: event, query: event.title });
    assert.equal(navButton(probe, calendar).props.current, true, event.title);
    assert.deepEqual(shownIds(probe), [id]);
    assert.equal(eventRow(probe, id).props.open, true, event.title);
  }
  // Another calendar opens as always, and back in its own it's open again
  const { probe } = await opened(t, engine, { found: EVENTS.find(e => e.id === 13) });
  await pick(probe, 'Work');
  assert.ok(findAll(probe.out, el => el.props?.event && el.props.open).length === 0);
  await pick(probe, 'Home');
  assert.equal(eventRow(probe, 13).props.open, true);
  // By its web address, as the search over everything finds it
  const link = await opened(t, engine, { query: 'meet.example.com' });
  assert.deepEqual(shownIds(link.probe), [20]);
});

test('Save all is there only on the list the screen opens with; everywhere else one Save says its number', async t => {
  // Charles, 2027-01-01 (AT): people searched, pressed Save all and got everything
  const { probe } = await opened(t);
  const at = () => buttonsOf(probe);
  assert.deepEqual(at(), ['Save all', 'Save 6 events']);
  probe.rerender({ query: 'dentist' });
  assert.deepEqual(at(), ['Save 1 event']);
  probe.rerender({ query: '' });
  assert.deepEqual(at(), ['Save all', 'Save 6 events'], 'the search cleared');
  await pick(probe, 'Work');
  assert.deepEqual(at(), ['Save 2 events']);
  await pick(probe, 'All calendars');
  assert.deepEqual(at(), ['Save all', 'Save 6 events']);
  // Nothing left out of the list: one plain Save
  const s = await opened(t, method => (method === 'list_calendars' ? { calendars: [HOME, WORK] } : { events: EVENTS.filter(e => e.calendar_id !== 4) }));
  assert.deepEqual(buttonsOf(s.probe), ['Save']);
});

test('Save saves the events listed; Save all every event in every calendar', async t => {
  // Charles's rule for every save (2026-12-03, after in-app report OE-245): Save is what's on
  // screen, Save all is everything. Before, Save on All calendars wrote the holidays too.
  const { bridge, probe, saves } = await opened(t, (method, params) => (
    method === 'export_calendar'
      ? params.event_ids == null
        ? { status: 'success', count: 8, calendars: 3, path: `${params.output_dir}/Calendar`, files: ['a', 'b', 'c'] }
        : params.calendar_id == null
          ? { status: 'success', count: params.event_ids.length, calendars: 2, path: `${params.output_dir}/Calendar`, files: ['a', 'b'] }
          : { status: 'success', count: params.event_ids.length, path: `${params.output_dir}/Work.ics`, files: [`${params.output_dir}/Work.ics`] }
      : engine(method)
  ));
  assert.equal(saveButtons(probe).props.disabled, false);
  saveButtons(probe).props.onSave('shown');
  let dialog = find(probe.rerender(), el => Array.isArray(el.props?.formats));
  assert.equal(dialog.props.title, 'Save 6 events');
  assert.deepEqual(dialog.props.formats.map(f => f.id), ['ics', 'csv']);
  assert.equal(dialog.props.formats[0].label, 'Calendar file');
  dialog.props.onSave('ics');
  let result = await saves[0]();
  let [method, params] = calls(bridge).at(-1);
  assert.equal(method, 'export_calendar');
  assert.deepEqual({ ...params, event_ids: sorted(params.event_ids) },
    { udid: 'u1', output_dir: '/Users/jane/Desktop', format: 'ics', event_ids: sorted(OWN) });
  assert.equal(result.title, 'Saved 6 events');

  // Save all: every calendar, the holidays too
  probe.rerender();
  saveButtons(probe).props.onSave('all');
  dialog = find(probe.rerender(), el => Array.isArray(el.props?.formats));
  assert.equal(dialog.props.title, 'Save all 8 events, with 2 from subscribed calendars');
  dialog.props.onSave('ics');
  result = await saves[1]();
  assert.deepEqual(calls(bridge).at(-1), ['export_calendar', { udid: 'u1', output_dir: '/Users/jane/Desktop', format: 'ics' }]);
  assert.deepEqual(result, { title: 'Saved 8 events', detail: '3 calendar files, for Calendar, Outlook or Google', path: '/Users/jane/Desktop/Calendar' });

  // One calendar open: all its events at once, as its own file
  probe.rerender();
  await pick(probe, 'Work');
  saveButtons(probe).props.onSave('shown');
  dialog = find(probe.rerender(), el => Array.isArray(el.props?.formats));
  assert.equal(dialog.props.title, 'Save 2 events from "Work"');
  dialog.props.onSave('ics');
  result = await saves[2]();
  [method, params] = calls(bridge).at(-1);
  assert.deepEqual({ ...params, event_ids: sorted(params.event_ids) },
    { udid: 'u1', output_dir: '/Users/jane/Desktop', format: 'ics', calendar_id: 2, event_ids: [20, 21] });
  assert.equal(result.path, '/Users/jane/Desktop/Work.ics');

  // A search in All calendars: what it found, in any calendar
  await pick(probe, 'All calendars');
  probe.rerender({ query: 'thanksgiving' });
  saveButtons(probe).props.onSave('shown');
  dialog = find(probe.rerender(), el => Array.isArray(el.props?.formats));
  assert.equal(dialog.props.title, 'Save 1 event');
  dialog.props.onSave('ics');
  await saves[3]();
  assert.deepEqual(calls(bridge).at(-1)[1].event_ids, [41]);
});

// ── Without events ───────────────────────────────────────────────────────────

test('no calendar in the backup: calm, with nothing to report, nothing to save and nothing more asked', async t => {
  const { bridge, probe } = await opened(t, () => ({ calendars: [], empty_reason: 'not_in_backup' }));
  const out = html(probe);
  assert.match(out, /No calendar events in this backup/);
  assert.match(out, /This iPhone&#x27;s calendar wasn&#x27;t in the backup\./);
  assert.doesNotMatch(out, /data-report/);
  assert.doesNotMatch(out, /Couldn|\bError\b/);
  assert.equal(saveButtons(probe).props.disabled, true);
  assert.deepEqual(calls(bridge), [['list_calendars', { udid: 'u1' }]]);
});

test('calendars without a single event are calm too, and their events aren\'t asked for', async t => {
  const { bridge, probe } = await opened(t, method => (method === 'list_calendars' ? { calendars: [calendar({ event_count: 0 })] } : assert.fail(method)));
  const out = html(probe);
  assert.match(out, /Calendar is on this iPhone, but it doesn&#x27;t have any events\./);
  assert.doesNotMatch(out, /data-report/);
  assert.deepEqual(calls(bridge), [['list_calendars', { udid: 'u1' }]]);
  const s2 = await opened(t, () => ({ calendars: [], empty_reason: 'no_records' }));
  assert.match(html(s2.probe), /Calendar is on this iPhone, but it doesn&#x27;t have any events\./);
});

test('a calendar that can\'t be read, or an older format, says so with a Report button', async t => {
  let answer = { calendars: [], error: 'Calendar is in this backup but could not be read. The backup may be incomplete or damaged.' };
  const s1 = await opened(t, () => answer);
  let out = html(s1.probe);
  assert.match(out, /Couldn&#x27;t read the calendar/);
  assert.match(out, /could not be read/);
  assert.match(out, /data-report="calendar"/);

  answer = { calendars: [], error: "This backup's calendar is in an older format OpenExtract can't read yet.", empty_reason: 'unsupported_format' };
  const s2 = await opened(t, () => answer);
  out = html(s2.probe);
  assert.match(out, /This version of Calendar can&#x27;t be read yet/);
  assert.match(out, /older format/);
  assert.match(out, /data-report="calendar"/);

  const s3 = await opened(t, () => ({ success: false, error: 'The engine stopped.' }));
  out = html(s3.probe);
  assert.match(out, /Couldn&#x27;t read the calendar/);
  assert.match(out, /data-report="calendar"/);
});

test('events that can\'t be read show the error and a Report button, and are asked for again when another calendar opens', async t => {
  let broken = true;
  const { bridge, probe } = await opened(t, method => (
    method === 'list_calendar_events' && broken ? { events: [], error: 'Calendar is in this backup but could not be read.' } : engine(method)
  ));
  let out = html(probe);
  assert.match(out, /Couldn&#x27;t read the events/);
  assert.match(out, /data-report="calendar"/);
  assert.match(out, /6 events/, 'the calendars\' own counts, meanwhile');
  broken = false;
  await pick(probe, 'Work');
  assert.equal(calls(bridge).filter(([m]) => m === 'list_calendar_events').length, 2);
  out = html(probe);
  assert.match(out, /Design review/);
  assert.doesNotMatch(out, /Couldn&#x27;t read the events/);
});

rerunInTimeZones(import.meta.url);
