// Tests for how many notes there are (src/lib/notes.ts): the ones in the iPhone's Recently Deleted folder are left
// out of the number wherever it's said, and a save, which has them too, says so. The main page and the Notes screen
// said 26 where the Timeline said 25. And what the screen says of each: the iPhone's folder it's in, which a search finds,
// and when it was created and edited. The screen (src/components/explore/NoteExplorer.tsx) runs on a fake engine.
// Run with: node --test scripts/notes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { hooksRuntime } from './test-helpers/hooks-runtime.mjs';

const lib = loadTs('src/lib/notes.ts');
const words = markup => markup.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/&#x27;/g, "'");

test('the numbers and the words for them', () => {
  assert.equal(lib.notesListed({ total_notes: 25, total_deleted_notes: 1 }), 26);
  assert.equal(lib.notesListed({ total_notes: 26 }), 26, 'an older engine without the deleted count');
  assert.equal(lib.notesListed(null), 0);
  assert.equal(lib.notesHomeLine({ total_notes: 25, total_deleted_notes: 1 }, 468), 'About 78 words each');
  assert.equal(lib.notesHomeLine({ total_notes: 2 }, 0), 'Lists, plans and ideas');
  assert.equal(lib.notesHomeLine({ total_notes: 0, total_deleted_notes: 2 }, 0), 'In Recently Deleted');
  assert.equal(lib.notesSaveDetail('In one file', { count: 26, recently_deleted: 1 }), 'In one file. 1 of them from Recently Deleted');
  // None, every one, or an older engine that doesn't say
  for (const result of [{ count: 26, recently_deleted: 0 }, { count: 2, recently_deleted: 2 }, { count: 26 }, {}]) assert.equal(lib.notesSaveDetail('In 2 files', result), 'In 2 files');
});

// A backup's overview and stats as get_backup_stats sends them
const stats = (kept, deleted) => ({
  overview: {
    device_name: 'Test iPhone', product_type: 'iPhone17,1', ios_version: '26.5', last_backup: '2026-11-20T18:00:00+00:00', encrypted: true, size_gb: 1,
    total_messages: 1, total_conversations: 1, total_photos: 1, total_videos: 0, photos_in_backup: 1, total_contacts: 1, total_calls: 1, total_voicemails: 1,
    total_notes: kept, total_deleted_notes: deleted, total_calendar_events: 1, calendar_status: 'ok', total_web_visits: 1,
  },
  messages: { sent: 0, received: 1, imessage_count: 1, sms_count: 0, top_conversations: [], busiest_hour: 0, avg_messages_per_day: 0, total_attachments: 0 },
  photos: { by_kind: {}, total_photos: 1, total_videos: 0, total_favorites: 0, with_location: 0, total_video_duration_seconds: 0 },
  calls: { incoming: 0, outgoing: 1, answered: 1, missed: 0, total_duration_seconds: 0, avg_duration_seconds: 0, longest_call_seconds: 0, facetime_count: 0, top_contacts: [] },
  notes: { total: kept, avg_length_chars: kept && 60, longest_chars: kept && 90 }, voicemails: { total: 1, total_duration_seconds: 0, read: 0, unread: 1 }, errors: [],
});

/** What a backup's main page, Backup details and Save to this computer say about its notes. */
function places(t, kept, deleted) {
  const bridge = fakeBridge({});
  window.openextract.platform = 'darwin';
  t.after(bridge.restore);
  const all = stats(kept, deleted), { overview } = all, s = loadTs('src/components/explore/sections.ts');
  const draw = (file, props) => words(renderToStaticMarkup(createElement(loadTs(`src/components/explore/${file}.tsx`).default, props)));
  const ctx = {
    udid: 'u1', session: null, stats: all, overview, index: { entries: [], addressBook: [], loadingTypes: new Set() },
    data: s.availableData(overview), missing: [], activeTab: 'home', openTab: () => {}, onBack: () => {}, openSettings: () => {}, unfinished: false,
  };
  return {
    home: draw('BackupHome', { ctx, onSearch: () => {} }),
    details: draw('BackupDashboard', { udid: 'u1', stats: all, loading: false, error: null, onNavigate: () => {} }),
    panel: draw('ExportPanel', { udid: 'u1', overview, notInBackup: null }),
    missing: s.missingKinds(overview),
  };
}

test('the main page and Backup details leave deleted notes out; a save counts them and says so', t => {
  const { home, details, panel } = places(t, 25, 1);
  assert.ok(home.includes('|25|Notes|About 10 words each|'), home);
  assert.match(details, /\|Total notes\|25\|.*\|Longest note\|90 chars\|In Recently Deleted\|1\|/);
  assert.ok(panel.includes('|Notes|26 notes, with 1 from Recently Deleted, in one file|'), panel);
  assert.ok(places(t, 25, 0).panel.includes('|Notes|25 notes, in one file|'));
});

test('a backup whose notes are all in Recently Deleted still has them on every one of those', t => {
  const { home, details, panel, missing } = places(t, 0, 2);
  assert.ok(home.includes('|Notes|In Recently Deleted|') && !home.includes('|0|Notes|') && !home.includes('|Notes|Not in this backup|'), home);
  assert.ok(details.includes('|In Recently Deleted|2|') && !/Not in this backup: .*notes/.test(details), details);
  assert.ok(panel.includes('|Notes|2 notes, all from Recently Deleted, in one file|'), panel);
  assert.ok(!missing.includes('notes'));
  // And one with none at all doesn't
  assert.ok(places(t, 0, 0).missing.includes('notes'));
});

// ── The Notes screen ─────────────────────────────────────────────────────────

const note = (note_id, title, over = {}) => ({ note_id, title, body: `${title}\nwords`, created: '2026-05-01T10:00:00+00:00', modified: '2026-05-01T10:00:00+00:00', is_deleted: false, ...over });
const NOTES = [note(1, 'Groceries'), note(2, 'North Cascades trip'), note(3, 'Cascades backup plan', { is_deleted: true })];

async function screen(t, notes) {
  const bridge = fakeBridge({ call: async () => ({ success: true, data: { notes } }) });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const Notes = loadTs('src/components/explore/NoteExplorer.tsx', { stubs: {
    react: R, '../../hooks/useSaveAction': { useSaveAction: () => ({ busy: false, run() {} }) }, '../shared/OrganicLoader': { __esModule: true, default: () => null },
  } }).default;
  const props = { udid: 'u1', query: '' };
  const render = mount(Notes, props), pause = () => new Promise(r => setTimeout(r, 0));
  const all = (tree, want) => (Array.isArray(tree) ? tree.flatMap(x => all(x, want)) : tree && typeof tree === 'object' ? [...(want(tree) ? [tree] : []), ...all(tree.props?.children, want)] : []);
  render();
  for (let i = 0; i < 6; i++) await pause();
  const html = query => { props.query = query; render(); return renderToStaticMarkup(render()); };
  /** The number in the header, how many notes are listed, and the title of the window Save opens, with `query` in the box. */
  const shows = query => {
    props.query = query;
    render();
    const out = render(), { count, actions } = all(out, e => e.props?.title === 'Notes')[0].props;
    actions.props.onSave('shown');
    const title = all(render(), e => typeof e.props?.onCancel === 'function')[0]?.props.title;
    return [count, all(out, e => e.type === 'button' && 'aria-current' in e.props).length, title];
  };
  return Object.assign(shows, { html });
}

test('the Notes screen counts the same notes, lists the deleted one too, and its save says so', async t => {
  const shows = await screen(t, NOTES);
  assert.deepEqual(shows(''), ['2 notes', 3, 'Save all 3 notes, with 1 from Recently Deleted']);
  assert.deepEqual(shows('cascades'), ['1 of 2 notes', 2, 'Save 2 notes, with 1 from Recently Deleted']);
  assert.deepEqual(shows('groceries'), ['1 of 2 notes', 1, 'Save "Groceries"']);
  // Only the deleted one: "0 of 2 notes" over a note would read like a mistake
  assert.deepEqual(shows('backup plan'), [undefined, 1, 'Save "Cascades backup plan"']);
  assert.deepEqual(shows('zebra').slice(0, 2), ['0 of 2 notes', 0]);
});

test('with none deleted, and with all of them', async t => {
  assert.deepEqual((await screen(t, NOTES.slice(0, 2)))(''), ['2 notes', 2, 'Save all 2 notes']);
  assert.deepEqual((await screen(t, [NOTES[2], note(4, 'Old', { is_deleted: true })]))(''), [undefined, 2, 'Save all 2 notes, all from Recently Deleted']);
});

/** Noon on a day of 2026 on this computer's clock: noon in London is the next day already in Auckland. */
const noon = (month, day) => new Date(2026, month - 1, day, 12).toISOString();

test("the list says the iPhone's folder after the date, and a search finds it and marks it", async t => {
  // The recipes are in a folder called Recipes, and "recipe" found 0 of 394 notes
  const shows = await screen(t, [
    note(1, 'Meatballs', { folder: 'Recipes', modified: noon(7, 30) }), note(2, 'Groceries', { folder: null }), note(3, 'Oven notes'),
    note(4, 'Old pancakes', { is_deleted: true, folder: null }),
  ]);
  assert.deepEqual(shows('recipe').slice(0, 2), ['1 of 3 notes', 1]);
  const row = (query, title) => words(shows.html(query).split('data-list-row').find(r => r.includes(title)).split('</button>')[0]);
  assert.match(row('', 'Meatballs'), /\|Meatballs\|Jul 30, 2026 · Recipes\|/);
  assert.match(shows.html('recipe'), /Jul 30, 2026 · <mark[^>]*>Recipe<\/mark>/);
  for (const other of ['Groceries', 'Oven notes']) assert.match(row('', other), /\|May 1, 2026\|/);
  assert.match(row('', 'Old pancakes'), /\|May 1, 2026\|Recently Deleted\|/);
});

test('the open note says when it was created and when it was last edited', async t => {
  // It gave only the last change, and people asked when a note was begun gave that
  const dates = (created, modified) => lib.noteDates({ created, modified });
  assert.equal(dates(noon(4, 19), noon(6, 2)), 'Created Apr 19, 2026 · Edited Jun 2, 2026');
  assert.equal(dates(new Date(2026, 3, 19, 0, 5).toISOString(), new Date(2026, 3, 19, 23, 50).toISOString()), 'Created Apr 19, 2026', 'the same day here, whatever it is in London');
  assert.equal(dates('', noon(6, 2)), 'Edited Jun 2, 2026');
  assert.equal(dates(noon(4, 19), ''), 'Created Apr 19, 2026');
  const shows = await screen(t, [note(1, 'Oven', { created: noon(4, 19), modified: noon(6, 2), folder: 'House' })]);
  assert.ok(words(shows.html('')).includes('|Created Apr 19, 2026| |· Edited Jun 2, 2026|'), words(shows.html('')));
});
