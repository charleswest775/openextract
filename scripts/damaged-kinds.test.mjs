// A kind of data that's in the backup and couldn't be read is never called "Not in this backup", and its number, which
// isn't known, is never 0: on the main page, in Backup details, in Save to this computer and Save everything, in search,
// and on its own screen, which has a way to report it. With sms.db damaged the main page said "Not in this backup" of
// Messages; Notes and the address book said there were none. What the engine says: python/tests/test_damaged_kinds.py.
// Run with: node --test scripts/damaged-kinds.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { hooksRuntime, settle } from './test-helpers/hooks-runtime.mjs';

const DAMAGED = 'could not be read. The backup may be incomplete or damaged.';
const words = markup => markup.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/&#x27;/g, "'");

// Each kind: the overview's number, and its name on the main page, in Backup details and in Save to this computer
const KINDS = {
  messages: ['total_messages', 'Messages', 'messages', 'Messages'],
  contacts: ['total_contacts', 'Address book', 'address book', 'Address book'],
  calls: ['total_calls', 'Calls', 'calls', 'Call history'],
  notes: ['total_notes', 'Notes', 'notes', 'Notes'],
  voicemail: ['total_voicemails', 'Voicemail', 'voicemails', 'Voicemail'],
  browser_history: ['total_web_visits', 'Web history', 'web history', 'Web history'],
};

test("nothing read, some of it read, or nothing wrong", () => {
  const { couldntRead } = loadTs('src/lib/unreadable.ts');
  const o = { unreadable: ['notes'] };
  assert.deepEqual([couldntRead(o, 'notes', 0), couldntRead(o, 'notes', 2), couldntRead(o, 'calls', 0), couldntRead({}, 'notes', 0), couldntRead(null, 'notes', 0)],
    ['all', 'some', null, null, null]);
});

const stats = over => ({
  overview: {
    device_name: 'Test iPhone', product_type: 'iPhone17,1', ios_version: '26.5', last_backup: '2026-11-20T18:00:00+00:00', encrypted: true, size_gb: 1,
    total_messages: 7, total_conversations: 7, total_photos: 7, total_videos: 0, photos_in_backup: 7, total_contacts: 7, total_calls: 7, total_voicemails: 7,
    total_notes: 7, total_deleted_notes: 0, total_calendar_events: 7, calendar_status: 'ok', total_web_visits: 7, unreadable: [], ...over,
  },
  messages: { sent: 0, received: 1, imessage_count: 1, sms_count: 0, top_conversations: [], busiest_hour: 0, avg_messages_per_day: 0, total_attachments: 0 },
  photos: { by_kind: {}, total_photos: 7, total_videos: 0, total_favorites: 0, with_location: 0, total_video_duration_seconds: 0 },
  calls: { incoming: 0, outgoing: 1, answered: 1, missed: 0, total_duration_seconds: 0, avg_duration_seconds: 0, longest_call_seconds: 0, facetime_count: 0, top_contacts: [] },
  notes: { total: 7, avg_length_chars: 60, longest_chars: 90 }, voicemails: { total: 7, total_duration_seconds: 0, read: 0, unread: 1 }, errors: [],
});

const loaded = new Map();
/** A module, compiled once for every test. */
const load = file => loaded.get(file) ?? loaded.set(file, loadTs(file)).get(file);

/** What the three places that count a backup say, for an overview. */
function places(t, over) {
  const bridge = fakeBridge({});
  window.openextract.platform = 'darwin';
  t.after(bridge.restore);
  const all = stats(over), { overview } = all, s = load('src/components/explore/sections.ts');
  const draw = (file, props) => renderToStaticMarkup(createElement(load(`src/components/explore/${file}.tsx`).default, props));
  const ctx = {
    udid: 'u1', session: null, stats: all, overview, index: { entries: [], addressBook: [], loadingTypes: new Set() },
    data: s.availableData(overview), missing: [], activeTab: 'home', openTab: () => {}, onBack: () => {}, openSettings: () => {}, unfinished: false,
  };
  const home = draw('BackupHome', { ctx, onSearch: () => {} });
  return {
    home: words(home),
    /** A tile that can be opened, by its name */
    tile: label => words(home.match(new RegExp(`<button[^>]*aria-label="${label}[",][\\s\\S]*?</button>`))?.[0] ?? ''),
    details: words(draw('BackupDashboard', { udid: 'u1', stats: all, loading: false, error: null, onNavigate: () => {} })),
    panel: words(draw('ExportPanel', { udid: 'u1', overview, notInBackup: null })),
    missing: s.missingKinds(overview),
  };
}

for (const [kind, [number, tile, inDetails, inPanel]] of Object.entries(KINDS)) {
  test(`${tile}: one that couldn't be read says so wherever a backup is counted`, t => {
    const said = places(t, { [number]: 0, unreadable: [kind] });
    assert.equal(said.tile(tile), `|${tile}|Couldn't be read: open it to see why|`);
    assert.doesNotMatch(said.home, /Not in this backup/);
    assert.deepEqual(said.missing, []);
    assert.ok(said.details.includes(`|Couldn't be read: |${inDetails}. |Report this problem|`), said.details);
    assert.doesNotMatch(said.details, /Not in this backup/);
    assert.ok(said.panel.includes(`|Couldn't be read: ${inPanel}. |Report this problem|`), said.panel);

    // Some of it: its number, and that it isn't all
    const some = places(t, { [number]: 3, unreadable: [kind] });
    assert.equal(some.tile(tile), `|3|${tile}|Some couldn't be read|`);
    assert.ok(some.details.includes(`|Couldn't be read: |some ${inDetails}. |`), some.details);
    assert.match(some.panel, new RegExp(`\\|${inPanel}\\|[^|]*\\. Some couldn't be read\\|`));
    assert.doesNotMatch(some.panel, /\|Couldn't be read: /);

    // And one the backup doesn't have is still that
    const none = places(t, { [number]: 0 });
    assert.match(none.home, new RegExp(`\\|${tile}\\|Not in this backup\\|`));
    assert.doesNotMatch(none.home + none.details + none.panel, /be read/);
  });
}

test("what there's nothing to do with isn't offered", t => {
  const { home } = places(t, { total_messages: 0, total_notes: 0, total_voicemails: 0, unreadable: ['messages', 'notes', 'voicemail'] });
  assert.doesNotMatch(home, /Save a conversation|Save every voicemail|save your notes|Recover deleted messages/);
  assert.match(home, /Copy all photos to this computer/);
});

test('photos without their library are all there, without dates and albums', t => {
  const said = places(t, { unreadable: ['photos'] });
  assert.equal(said.tile('Photos'), "|7|Photos|Dates and albums couldn't be read|");
  assert.ok(said.details.includes("|Couldn't be read: |photo dates and albums. |"), said.details);
  assert.match(said.panel, /\|7 photos and videos\. Dates and albums couldn't be read\|/);
});

test('an older engine, which says nothing of it, changes nothing', t => {
  const { home, missing } = places(t, { total_notes: 0, unreadable: undefined });
  assert.match(home, /\|Notes\|Not in this backup\|/);
  assert.deepEqual(missing, ['notes']);
});

// ── The screens ──────────────────────────────────────────────────────────────

const WHEN = '2026-05-01T10:00:00+00:00';
const ADDRESS_CARD = { id: 1, first_name: 'Riley', last_name: '', display_name: 'Riley Okafor', organization: '', phones: ['+15035550142'], emails: [], note: '' };
const SCREENS = {
  CallExplorer: ['calls', "Couldn't read the call history", { calls: [{ call_id: 1, address: '', contact_name: 'Riley Okafor', date: WHEN, duration: 5, direction: 'incoming', status: 'answered', app: 'Phone' }], total: 1 }],
  NoteExplorer: ['notes', "Couldn't read the notes", { notes: [{ note_id: 1, title: 'Riley Okafor', body: '', created: WHEN, modified: WHEN }] }],
  VoicemailExplorer: ['voicemails', "Couldn't read the voicemail", { voicemails: [{ id: 1, phone_number: '', contact_name: 'Riley Okafor', date_received: WHEN, duration: 5, is_read: true, transcript: '', folder: 'voicemail' }] }],
  BrowserHistoryExplorer: ['visits', "Couldn't read the web history", { visits: [{ visit_id: 's_1', url: 'https://example.com', title: 'Riley Okafor', domain: 'example.com', visit_date: WHEN, browser: 'safari', visit_count: 1 }] }],
};
const NOTHING = /No notes|No calls|No voicemails|No browsing|No web history|No saved contacts|Pick a note/;

/** A screen's words once the engine has answered. */
async function screen(t, file, answer, props = {}) {
  const bridge = fakeBridge({ call: async method => (method.startsWith('list_') ? answer : { success: true, data: {} }) });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const Screen = loadTs(`src/components/explore/${file}.tsx`, { stubs: {
    react: R, 'benz-amr-recorder': {}, recharts: new Proxy({}, { get: () => () => null }),
    '../../hooks/useSaveAction': { useSaveAction: () => ({ busy: false, run() {} }) }, '../shared/OrganicLoader': { __esModule: true, default: () => null },
  } }).default;
  const render = mount(Screen, { udid: 'u1', query: '', ...props });
  render();
  await settle();
  render();
  return words(renderToStaticMarkup(render()));
}

for (const [file, [key, title, whole]] of Object.entries(SCREENS)) {
  test(`${file}: a list that couldn't be read isn't an empty one, and some of a list isn't all of it`, async t => {
    const failed = `These ${DAMAGED}`;
    // The engine says so in its answer, or the call itself fails
    for (const answer of [{ success: true, data: { ...whole, [key]: [], total: 0, error: failed } }, { success: false, error: failed }]) {
      const said = await screen(t, file, answer);
      assert.ok(said.includes(`|${title}|${failed}|Report this problem|`), said);
      assert.doesNotMatch(said, NOTHING);
    }
    const some = await screen(t, file, { success: true, data: { ...whole, incomplete: `Some ${DAMAGED}` } }, file === 'BrowserHistoryExplorer' ? { query: 'riley' } : {});
    assert.ok(some.includes(`|Some ${DAMAGED} |Report this problem|`), some);
    assert.match(some, /Riley/);
    assert.doesNotMatch(await screen(t, file, { success: true, data: whole }), /be read/);
  });
}

test('the address book says it too', t => {
  t.after(fakeBridge({}).restore);
  const Cards = loadTs('src/components/explore/ContactExplorer.tsx').default;
  const draw = (addressBook, addressBookProblem) => words(renderToStaticMarkup(createElement(Cards, {
    query: '', ctx: { udid: 'u1', openTab() {}, index: { entries: [], addressBook, addressBookProblem, errors: {}, unread: [], loadingTypes: new Set() } },
  })));
  const failed = `Contacts are in this backup but ${DAMAGED}`;
  const none = draw([], failed);
  assert.ok(none.includes(`|Couldn't read the address book|${failed}|Report this problem|`), none);
  assert.doesNotMatch(none, NOTHING);
  const some = draw([ADDRESS_CARD], `Some ${DAMAGED}`);
  assert.ok(some.includes(`|Some ${DAMAGED} |Report this problem|`) && some.includes('|Riley Okafor|'), some);
  assert.match(draw([], null), /No saved contacts in this backup/);
});

// ── Search, People and the Timeline, which share one index ───────────────────

const ENGINE = {
  list_conversations: { conversations: [] }, list_whatsapp_chats: { conversations: [], empty_reason: 'not_in_backup' }, list_photos: { photos: [], total: 0 },
  list_calls: { calls: [] }, list_voicemails: { voicemails: [] }, list_notes: { notes: [] }, list_browser_history: { visits: [] }, list_contacts: { contacts: [] },
};

async function index(t, over) {
  const bridge = fakeBridge({ call: async method => ({ success: true, data: { ...ENGINE, ...over }[method] ?? {} }) });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const { useBackupIndex } = loadTs('src/hooks/useTimeline.ts', { stubs: { react: R } });
  const render = mount(({ udid }) => useBackupIndex(udid), { udid: 'u1' });
  render();
  for (let i = 0; i < 4; i++) await settle();
  return render();
}

test('each kind says it in the index, and keeps what could be read', async t => {
  const methods = { list_conversations: ['message', 'conversations'], list_calls: ['call', 'calls'], list_voicemails: ['voicemail', 'voicemails'], list_notes: ['note', 'notes'], list_browser_history: ['browser', 'visits'] };
  for (const [method, [type, key]] of Object.entries(methods)) {
    const { errors, loading } = await index(t, { [method]: { [key]: [], error: DAMAGED } });
    assert.deepEqual([errors, loading], [{ [type]: DAMAGED }, false], method);
  }
  const some = await index(t, { list_calls: { ...SCREENS.CallExplorer[2], incomplete: `Some ${DAMAGED}` } });
  assert.deepEqual([some.errors, some.counts.call], [{ call: `Some ${DAMAGED}` }, 1]);
  assert.equal((await index(t, { list_contacts: { contacts: [], error: DAMAGED } })).addressBookProblem, DAMAGED);
  // Why there's nothing isn't trouble: call history is only in encrypted backups
  const fine = await index(t, { list_calls: { calls: [], error: 'Call history not found.', empty_reason: 'requires_encryption' } });
  assert.deepEqual([fine.errors, fine.addressBookProblem], [{}, null]);
});

test("a search that finds nothing says what it couldn't look in", t => {
  t.after(fakeBridge({}).restore);
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const Results = loadTs('src/components/search/SearchResults.tsx', { stubs: { '../voicemail/AmrPlayer': { __esModule: true, default: () => null } } }).default;
  const draw = (errors, addressBookProblem = null) => words(renderToStaticMarkup(createElement(Results, {
    ctx: { index: { entries: [], addressBook: [], addressBookProblem, errors, unread: [], loading: false, loadingTypes: new Set() }, data: [], overview: null, notInBackup: null, openTab() {}, openSettings() {} },
    timeline: { filteredEntries: [], totalFiltered: 0, loading: false, loadingTypes: new Set(), errors, counts: {}, filters: { searchQuery: 'dinner zzz' } }, query: 'dinner zzz', keyRef: { current: null },
  })));
  assert.match(draw({ message: DAMAGED, note: DAMAGED }, DAMAGED), /\|Not everything could be read: Notes, Messages, Address book\|/);
  assert.doesNotMatch(draw({}), /be read/);
});

// ── Save everything ──────────────────────────────────────────────────────────

test("Save everything's window has what couldn't be read apart from what the backup doesn't have", t => {
  t.after(fakeBridge({}).restore);
  const lib = loadTs('src/lib/saveEverything.ts');
  const plan = { encrypted: false, left_out: ['browser_history'], kinds: [
    { kind: 'messages', problem: `Messages are in this backup but ${DAMAGED}` },
    { kind: 'calls', count: 9, incomplete: `Some calls ${DAMAGED}` }, { kind: 'photos', count: 4, incomplete: 'x' }, { kind: 'notes', count: 2 },
  ] };
  assert.deepEqual(lib.missingRows(plan, null).map(r => [r.label, !!r.unread]), [['Web history', false], ['Messages', true]]);
  assert.deepEqual(plan.kinds.slice(1).map(lib.plannedWords), ["9 calls. Some couldn't be read", "4 photos and videos. Dates and albums couldn't be read", '2 notes']);
});

test('a backup whose list of files is damaged says so above every screen', () => {
  const { missingFilesMessage } = loadTs('src/lib/backupFiles.ts');
  assert.equal(missingFilesMessage({ listed: 0, missing: 0, list_damaged: true }),
    "This backup's list of files is damaged, so some things in it may not show here. If you copied or moved this backup, copy the whole folder again, or make a new backup.");
});
