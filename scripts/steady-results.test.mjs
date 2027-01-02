// Tests for the search over everything while the backup is still being read (src/lib/steadyResults.ts, used by
// src/components/search/SearchResults.tsx): nothing on the screen moves when more is found. Rows came in between the
// others as they were read, so a click landed on another one than the one it was meant for.
// Run with: node --test scripts/steady-results.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

const { steadyResults, quickKindsIn } = loadTs('src/lib/steadyResults.ts');

const KINDS = ['note', 'calendar', 'message', 'whatsapp', 'voicemail', 'call', 'photo', 'browser'];
const reading = (...types) => new Set(types);
/** `n` of a kind, newest first, from the day `from` on. */
const some = (type, n, from = 1) => Array.from({ length: n }, (_, i) => ({ id: `${type}:${from + n - 1 - i}`, type, timestamp: String(from + n - 1 - i).padStart(6, '0') }));
/** All of them in one list, newest first, as useTimeline gives them. */
const mixed = (...lists) => lists.flat().sort((a, b) => b.timestamp.localeCompare(a.timestamp));
/** What's listed, line by line, as the screen draws it: a heading, five rows, and "Show all" when there are more. */
const lines = groups => groups.flatMap(g => [g.type, ...g.rows.slice(0, 5).map(e => e.id), ...(g.count > 5 ? [`all ${g.type}`] : [])]);

test('with everything read, every kind is there, newest first, in the order the screen has them', () => {
  const groups = steadyResults(mixed(...KINDS.map(type => some(type, 7))), reading());
  assert.deepEqual(groups.map(g => [g.type, g.count, g.rows[0].id, g.rows[6].id]), KINDS.map(type => [type, 7, `${type}:7`, `${type}:1`]));
  assert.deepEqual(steadyResults([], reading()), []);
});

test('the kinds read in a moment are waited for, the messages and photos are not', () => {
  assert.equal(quickKindsIn(reading('message', 'whatsapp', 'photo')), true);
  for (const type of ['call', 'voicemail', 'note', 'browser', 'calendar']) assert.equal(quickKindsIn(reading('message', type)), false, type);
});

test('what is found later comes in below', () => {
  // A search for a name on a phone with ten years in it: the messages came in between the notes and the voicemails
  const quick = [some('note', 4), some('voicemail', 9), some('call', 9)];
  let groups = steadyResults(mixed(...quick), reading('message', 'whatsapp', 'photo'));
  const first = lines(groups);
  assert.deepEqual(groups.map(g => g.type), ['note', 'voicemail', 'call']);
  groups = steadyResults(mixed(...quick, some('message', 2, 50)), reading('message', 'whatsapp', 'photo'), groups);
  assert.deepEqual(lines(groups), [...first, 'message', 'message:51', 'message:50']);
  // Newer ones than those already there too
  groups = steadyResults(mixed(...quick, some('message', 2, 50), some('message', 2, 90)), reading('message', 'whatsapp', 'photo'), groups);
  assert.deepEqual(lines(groups), [...first, 'message', 'message:51', 'message:50', 'message:91', 'message:90']);
});

test('a kind whose list may still grow has nothing below it until it is full or read', () => {
  const found = mixed(some('message', 2), some('whatsapp', 3));
  let groups = steadyResults(found, reading('message', 'whatsapp', 'photo'));
  assert.deepEqual(groups.map(g => g.type), ['message']);
  assert.deepEqual(steadyResults(found, reading('whatsapp', 'photo'), groups).map(g => g.type), ['message', 'whatsapp'], 'all its messages are read');
  groups = steadyResults(mixed(some('message', 8), some('whatsapp', 3)), reading('message', 'whatsapp', 'photo'), groups);
  assert.deepEqual(groups.map(g => [g.type, g.count]), [['message', 8], ['whatsapp', 3]], 'its list is full');
});

test('nothing listed ever moves, in whatever order the chats and photos come', () => {
  // A made-up random run, the same every time
  let seed = 7;
  const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let run = 0; run < 300; run++) {
    const found = KINDS.filter(type => !['message', 'whatsapp', 'photo'].includes(type) && random(2)).map(type => some(type, 1 + random(8)));
    const still = new Set(['message', 'whatsapp', 'photo']);
    let groups = steadyResults(mixed(...found), still);
    while (still.size > 0) {
      const type = [...still][random(still.size)];
      if (random(3)) found.push(some(type, 1 + random(4), 100 * (1 + random(500)) + found.length * 10));
      else still.delete(type);
      const seen = new Set();
      const all = mixed(...found).filter(e => !seen.has(e.id) && seen.add(e.id));
      const before = lines(groups);
      groups = steadyResults(all, still, groups);
      assert.deepEqual(lines(groups).slice(0, before.length), before, `run ${run}`);
      if (still.size > 0) continue;
      // And in the end nothing is missing
      const counts = Object.fromEntries(groups.map(g => [g.type, g.count]));
      for (const e of all) assert.ok(counts[e.type] > 0, `run ${run}: ${e.type}`);
      for (const g of groups) assert.equal(g.rows.length, Math.min(100, g.count), `run ${run}`);
    }
  }
});

test('one kind on its own lists a hundred, with the later ones at the end', () => {
  let groups = steadyResults(some('message', 60, 1000), reading('message'));
  const first = groups[0].rows.map(e => e.id);
  groups = steadyResults(mixed(some('message', 60, 1000), some('message', 60, 5000)), reading('message'), groups);
  assert.equal(groups[0].count, 120);
  assert.deepEqual(groups[0].rows.slice(0, 60).map(e => e.id), first);
  assert.equal(groups[0].rows.length, 100);
});

test("a row that isn't found any more goes, and one that was read again is the new one", () => {
  const groups = steadyResults(some('note', 3), reading());
  const again = some('note', 3).slice(1);
  const after = steadyResults(again, reading(), groups);
  assert.deepEqual(after[0].rows.map(e => e.id), ['note:2', 'note:1']);
  assert.ok(after[0].rows.every(e => again.includes(e)));
  assert.deepEqual(steadyResults([], reading(), groups), []);
});

// ── On the screen ────────────────────────────────────────────────────────────

const WHEN = '2026-04-07T17:30:00+00:00';
const call = i => ({ id: `call:${i}`, type: 'call', timestamp: WHEN, contactName: 'Greg Lindqvist', contactIdentifier: '+14065550109', call: { direction: 'incoming', status: 'answered', duration: 60, app: 'Phone' } });
const text = i => ({ id: `message:${i}`, type: 'message', timestamp: WHEN, contactName: 'Karin', contactIdentifier: '+14065550110',
  message: { text: `Greg called ${i}`, isFromMe: false, sender: 'Karin', messageType: 'text', eventText: null, conversationName: 'Karin', service: 'iMessage', chatId: 8, isGroup: false } });

/**
 * What the results screen says of `entries` while those kinds are still being read: its words, and whether it shows that more is coming.
 * `has`: what else the backup's index has. `wide`: with the preview beside the list. `press` presses a key in the search box, and `opened` is what came of it.
 */
function screen(t, entries, still, query = 'greg', { has = {}, wide = false } = {}) {
  t.after(fakeBridge({}).restore);
  const { document: before } = globalThis;
  globalThis.document = { getElementById: () => null };
  t.after(() => { if (before) globalThis.document = before; else delete globalThis.document; });
  window.matchMedia = () => ({ matches: !wide, addEventListener() {}, removeEventListener() {} });
  const SearchResults = loadTs('src/components/search/SearchResults.tsx', { stubs: { '../voicemail/AmrPlayer': { __esModule: true, default: () => null } } }).default;
  const loadingTypes = reading(...still), loading = still.length > 0;
  const opened = [], keyRef = { current: null };
  const ctx = {
    index: { entries: [], addressBook: [], events: [], albums: [], unread: [], errors: {}, loading, loadingTypes, ...has },
    data: [{ id: 'photos' }], overview: null, notInBackup: null, openTab: (tab, opts) => opened.push([tab, opts]), openSettings() {},
  };
  const timeline = { filteredEntries: entries, totalFiltered: entries.length, loading, loadingTypes, errors: {}, counts: {}, filters: { searchQuery: query } };
  const html = renderToStaticMarkup(createElement(SearchResults, { ctx, timeline, query, keyRef }));
  const press = key => keyRef.current({ key, preventDefault() {} });
  return { press, opened, html, says: html.replace(/<svg.*?<\/svg>|<style.*?<\/style>/gs, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/&quot;/g, '"'), coming: html.includes('data-more-coming') };
}

test('a kind has its number once all of it is read, and until then it says more is coming', t => {
  const entries = [...[1, 2].map(call), ...[1, 2, 3, 4, 5, 6].map(text)];
  const now = screen(t, entries, ['message', 'photo']);
  assert.match(now.says, /\|All\|Messages\|Calls\|2\|Still reading the backup, more may appear…\|/);
  assert.match(now.says, /\|Show all\|/);
  assert.ok(now.coming);
  const then = screen(t, entries, []);
  assert.match(then.says, /\|All\|8\|Messages\|6\|Calls\|2\|/);
  assert.match(then.says, /\|Show all 6 messages\|/);
  assert.ok(!then.coming && !/Still reading/.test(then.says));
});

test('nothing is listed before the kinds read in a moment are all in', t => {
  const early = screen(t, [call(1)], ['note', 'message', 'photo']);
  assert.ok(!early.says.includes('Lindqvist') && /Still reading the backup/.test(early.says), early.says);
  assert.ok(screen(t, [call(1)], ['message', 'photo']).says.includes('Lindqvist'));
});

test('a screen the words name is listed where the results come in below it', t => {
  const early = screen(t, [], ['message', 'photo'], 'photos');
  assert.match(early.says, /\|Go to\|Photos\|/);
  assert.ok(early.coming && !/Nothing else matches/.test(early.says), early.says);
  const then = screen(t, [], [], 'photos');
  assert.match(then.says, /\|Go to\|Photos\|.*\|Nothing else matches "photos" in this backup\.\|/);
});

const event = over => ({
  id: 1, calendar_id: 3, title: 'Event', notes: null, url: null, conference_url: null, all_day: true, floating: true, start: null, end: null,
  start_day: '2026-07-09', end_day: '2026-07-09', days: 1, wall_start: null, wall_end: null, time_zone: null, location: null, recurrence: null,
  exceptions: [], detached_from: null, organizer: null, attendees: [], alarms: [], status: 'none', availability: 'busy', repeats: null, ...over,
});

test('calendar entries are listed after the notes, by their title, place, notes and web address', t => {
  const note = { id: 'note:1', type: 'note', timestamp: WHEN, contactName: null, contactIdentifier: null, note: { noteId: 1, title: 'Teeth', body: 'Ask the dentist', bodyPreview: '', modified: WHEN } };
  const events = [
    event({ id: 1, title: 'Dentist cleaning' }),
    event({ id: 2, title: 'Anniversary', notes: 'After the dentist', start_day: '2014-06-09', end_day: '2014-06-09', recurrence: { frequency: 'yearly' }, repeats: 'Every year' }),
    event({ id: 3, title: 'Check-up', location: { title: 'Mossgrove Dentists', address: null }, start_day: '2027-01-05', end_day: '2027-01-05' }),
    event({ id: 4, title: 'Call', url: 'https://meet.example.org/dentist', start_day: '2025-01-05', end_day: '2025-01-05' }),
    event({ id: 5, title: 'Lunch', attendees: [{ name: 'Dentist Dan', email: null }] }),
  ];
  const { says } = screen(t, [text(1), note].map(e => (e.type === 'message' ? { ...e, message: { ...e.message, text: 'dentist at 3' } } : e)), [], 'dentist', { has: { events } });
  assert.match(says, /\|All\|6\|Notes\|1\|Calendar\|4\|Messages\|1\|/);
  // Newest first, coming ones too. Someone invited isn't what's looked for here
  assert.deepEqual(['Check-up', 'cleaning', 'Call', 'Anniversary'].map(w => says.indexOf(w)).toSorted((a, b) => a - b), ['Check-up', 'cleaning', 'Call', 'Anniversary'].map(w => says.indexOf(w)));
  assert.ok(!says.includes('Lunch') && says.indexOf('Teeth') < says.indexOf('Check-up') && says.indexOf('Anniversary') < says.indexOf('Karin'), says);
  assert.match(says, /\|Event · [^|]*2014[^|]*· Repeats every year\|/);
  // They're waited for, like the other kinds that take a moment, and said when they couldn't be read
  assert.ok(!screen(t, [note], [], 'dentist', { has: { events: null } }).says.includes('Teeth'));
  assert.match(screen(t, [note], [], 'dentist', { has: { eventsProblem: 'damaged' } }).says, /Not everything could be read: Calendar/);
});

test('an album with the typed words in its name gets a row, and nothing is told apart from it by half a word', t => {
  const albums = [['__all__', 'All Photos', 'smart'], ['7', 'Halloween', 'user'], ['8', 'Halloween folder', 'folder'], ['9', 'Halloween at ours', 'shared']]
    .map(([id, title, kind]) => ({ id, title, kind, asset_count: 200, in_backup: 180, parent_id: null }));
  const { says } = screen(t, [], [], 'halloween', { has: { albums } });
  assert.match(says, /\|Halloween\|Album · 180 photos\|Halloween\| at ours\|Album · 180 photos\|/);
  assert.ok(!/folder|Nothing matches/.test(says), says);
  assert.match(screen(t, [], [], 'hal', { has: { albums } }).says, /Nothing matches "hal"/);
});

test('Enter opens nothing until an arrow key has gone to a result', t => {
  const { press, opened } = screen(t, [call(1), call(2)], []);
  press('Enter');
  assert.deepEqual(opened, []);
  press('ArrowDown');
  press('Enter');
  assert.deepEqual(opened.map(([tab, opts]) => [tab, opts.select.id, opts.keepQuery]), [['calls', 'call:1', true]]);
  // Nor a screen the words name, when nothing else matches
  const place = screen(t, [], [], 'photos');
  place.press('Enter');
  assert.deepEqual(place.opened, []);
  assert.ok(!/to open/.test(screen(t, [call(1)], [], 'greg', { wide: true }).says));
});

test('a found message stands between those said before and after it, once', t => {
  const at = (i, said, over = {}) => ({ ...text(i), timestamp: `2026-04-07T17:${30 + i}:00+00:00`, message: { ...text(i).message, text: said, ...over } });
  const chat = [at(1, 'Pickles knocked it over'), at(2, 'NOOO', { isFromMe: true }), at(3, 'It smells like cat now'), at(4, 'Sorry')];
  const other = at(5, 'Another chat', { chatId: 9 });
  const around = screen(t, [chat[2]], [], 'cat', { wide: true, has: { entries: [...chat, other].reverse() } }).html.match(/data-around.*$/s)[0].replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  assert.match(around, /Karin · [^|]+\|Pickles knocked it over\|You · [^|]+\|NOOO\|Karin · [^|]+\|It smells like \|cat\| now\|Karin · [^|]+\|Sorry\|/);
  assert.ok(!around.includes('Another chat') && around.split(' now').length === 2, around);
});

test('a search that finds nothing and asks for what OpenExtract can\'t read says where to look', t => {
  assert.match(screen(t, [], [], 'step count').says, /Nothing matches "step count"\|OpenExtract can(&#x27;|')t read Health data\. Look on the iPhone itself, in the Health app\.\|/);
  assert.match(screen(t, [], [], 'kayak').says, /\|Try fewer words/);
  const found = screen(t, [call(1)], [], 'step count').says;
  assert.ok(!/Health/.test(found), found);
});

test('what a result shows of a long text is where a word starts with what was typed', t => {
  const note = { id: 'note:1', type: 'note', timestamp: WHEN, contactName: null, contactIdentifier: null,
    note: { noteId: 1, title: 'June', body: `Vacation plans: ${'the coast, then the lake. '.repeat(4)}Ask Leah to feed the cat twice.`, bodyPreview: '', modified: WHEN } };
  assert.match(screen(t, [note], [], 'cat').says, /…\|[^|]* feed the \|cat\| twice/);
});
