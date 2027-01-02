// Web history: how many page visits there are comes with the main page's other numbers (get_backup_stats), so
// its tile is never "Not in this backup" while that isn't known yet, and its screen says when it's still
// reading, or couldn't. Data is fictional. The engine's count: case_get_backup_stats in
// python/tests/test_rpc_contract.py.
// Run with: node --test scripts/web-history.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle } from './test-helpers/hooks-runtime.mjs';

const OVERVIEW = {
  device_name: 'Test iPhone', ios_version: '26.5', last_backup: '2026-08-31T02:15:00+00:00', encrypted: true,
  total_messages: 1, photos_in_backup: 1, total_contacts: 1, total_calls: 1, total_notes: 1, total_voicemails: 1, total_calendar_events: 1,
  total_whatsapp_messages: 0, total_podcasts: 0, total_voice_memos: 0, total_files: 0, total_web_visits: 1198,
};

/** The main page's Web history tile: what it says, and whether it's one of those the backup lacks. */
function tile(t, overview) {
  const bridge = fakeBridge({});
  window.openextract.platform = 'darwin';
  t.after(bridge.restore);
  const s = loadTs('src/components/explore/sections.ts');
  const BackupHome = loadTs('src/components/explore/BackupHome.tsx').default;
  const index = { entries: [], addressBook: null, loadingTypes: new Set(['browser']) };
  const ctx = { udid: 'u1', session: null, stats: null, overview, index, data: s.availableData(overview), activeTab: 'home', openTab() {} };
  const page = renderToStaticMarkup(createElement(BackupHome, { ctx, onSearch() {} }));
  const words = html => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  const there = page.match(/<button[^>]*aria-label="Web history[",][\s\S]*?<\/button>/)?.[0];
  const lacking = page.match(/<div class="[^"]*border-dashed[\s\S]*?<\/div>/g)?.find(x => x.includes('Web history'));
  return { there: there && words(there), lacking: lacking && words(lacking), missing: s.missingKinds(overview) };
}

test('Web history has its number with the others, before the history itself is read', t => {
  const { there, lacking, missing } = tile(t, OVERVIEW);
  assert.match(there, /\|1,198\|Web history\|/);
  assert.equal(lacking, undefined);
  assert.deepEqual(missing, []);
});

test("until the numbers are in, nothing says there's no web history", t => {
  const { there, lacking, missing } = tile(t, null);
  assert.match(there, /\|Web history\|/);
  assert.equal(lacking, undefined);
  assert.deepEqual(missing, []);
});

test('a backup with none still says so', t => {
  const { there, lacking, missing } = tile(t, { ...OVERVIEW, total_web_visits: 0 });
  assert.equal(there, undefined);
  assert.match(lacking, /Not in this backup\|No Safari or Firefox history found/);
  assert.deepEqual(missing, ['web history']);
});

/** The Web history screen after each answer from the engine. */
async function screen(t, answer, props = {}) {
  const bridge = fakeBridge({ call: answer });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const Screen = loadTs('src/components/explore/BrowserHistoryExplorer.tsx', { stubs: { react: R } }).default;
  const render = mount(Screen, { udid: 'u1', query: '', ...props });
  return () => renderToStaticMarkup(render()).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|').replace(/&#x27;/g, "'");
}

test('the screen reads the history itself, and while it does, a search says nothing of finding none', async t => {
  let answer;
  const words = await screen(t, () => new Promise(done => { answer = done; }), { query: 'ferry' });
  assert.doesNotMatch(words(), /No pages match|No web history|0 page visits/);
  answer({ success: true, data: { visits: [{ visit_id: 's_1', url: 'https://example.com/ferry', title: 'Ferry times', domain: 'example.com', visit_date: '2026-08-01T10:00:00+00:00', browser: 'safari', visit_count: 1 }] } });
  await settle();
  assert.match(words(), /1 page visit\|[\s\S]*\|Ferry\| times\|/);
});

test("history that couldn't be read says that, not that there's none", async t => {
  const words = await screen(t, async () => ({ success: false, error: "OpenExtract can't reach this backup now." }));
  words();
  await settle();
  assert.match(words(), /Couldn't read the web history\|OpenExtract can't reach this backup now\./);
  assert.doesNotMatch(words(), /No browsing data|No web history/);
});

test("a search that finds nothing says to clear a site or date only when one is picked", async t => {
  // It always said so, and people looked all over the screen for a date to clear
  const words = async picked => {
    const bridge = fakeBridge({});
    t.after(bridge.restore);
    const { R, mount } = hooksRuntime();
    const List = loadTs('src/components/explore/BrowserHistoryTable.tsx', { stubs: { react: R } }).default;
    const visit = { visit_id: 's_1', url: 'https://example.com/ferry', title: 'Ferry times', domain: 'example.com', visit_date: '2026-08-01T10:00:00+00:00', browser: 'safari', visit_count: 1 };
    return renderToStaticMarkup(mount(List, { visits: [visit], udid: 'u1', query: 'zebra', onSave() {}, saving: false, ...picked })()).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  };
  assert.match(await words({}), /\|No pages match\|Try a different word\.\|/);
  for (const picked of [{ initialDomainFilter: 'example.com' }, { initialDateFilter: '2026-08-01' }]) {
    assert.match(await words(picked), /\|No pages match\|Try a different word, or clear the site or date\.\|/);
  }
});

test('Firefox pressed, with only Safari\'s pages: there is web history, and it says so', t => {
  const bridge = fakeBridge({});
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const List = loadTs('src/components/explore/BrowserHistoryTable.tsx', { stubs: { react: R } }).default;
  const visit = { visit_id: 's_1', url: 'https://example.com/ferry', title: 'Ferry times', domain: 'example.com', visit_date: '2026-08-01T10:00:00+00:00', browser: 'safari', visit_count: 1 };
  const show = mount(List, { visits: [visit], udid: 'u1', query: '', onSave() {}, saving: false });
  const button = (el, label) => (Array.isArray(el) ? el : [el]).reduce((got, e) => got ?? (e?.type === 'button' && e.props.children === label ? e : e?.props ? button(e.props.children, label) : null), null);
  button(show(), 'Firefox').props.onClick();
  const words = renderToStaticMarkup(show()).replace(/<[^>]+>/g, '|');
  assert.match(words, /\|No pages match\|/);
  assert.doesNotMatch(words, /No web history/);
});

const visit = (visit_id, when, over = {}) => ({ visit_id, url: `https://example.com/${visit_id}`, title: visit_id, domain: 'example.com', visit_date: when.toISOString().replace('Z', '+00:00'), browser: 'safari', visit_count: 1, ...over });

test("a day picked from the chart lists that day's pages on this computer's clock, as the chart counts them", t => {
  // The list went by the day in London: an evening's pages were under the next day
  const bridge = fakeBridge({});
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const List = loadTs('src/components/explore/BrowserHistoryTable.tsx', { stubs: { react: R } }).default;
  const visits = [visit('after', new Date(2026, 7, 2, 0, 30)), visit('late', new Date(2026, 7, 1, 23, 30)), visit('early', new Date(2026, 7, 1, 0, 30)), visit('before', new Date(2026, 6, 31, 23, 30))];
  const words = renderToStaticMarkup(mount(List, { visits, udid: 'u1', query: '', onSave() {}, saving: false, initialDateFilter: '2026-08-01' })()).replace(/<[^>]+>/g, '|');
  assert.deepEqual(visits.map(v => words.includes(`|${v.title}|`)), [false, true, true, false]);
});

test('its Save window has From and To, says how many page visits that is, and saves those', async t => {
  const visits = [visit('a', new Date(2026, 7, 2, 12)), visit('b', new Date(2026, 7, 1, 23, 30)), visit('c', new Date(2026, 7, 1, 8), { title: 'Ferry times' }), visit('d', new Date(2025, 6, 15, 12))];
  const bridge = fakeBridge({ call: async () => ({ success: true, data: { visits } }) });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime(), saves = [];
  const Screen = loadTs('src/components/explore/BrowserHistoryExplorer.tsx', { stubs: {
    react: R, '../../hooks/useSaveAction': { useSaveAction: () => ({ busy: false, run: save => save() }) },
    '../../lib/saveData': { ...loadTs('src/lib/saveData.ts'), saveBrowserHistory: (_udid, format, ids) => saves.push([format, ids]) },
  } }).default;
  const props = { udid: 'u1', query: '' }, render = mount(Screen, props);
  render();
  await settle();
  /** The Save window, opened from the charts, or from the list once there's a search. */
  const open = () => {
    const list = find(render(), el => el.props?.visits && el.props.onSave), header = find(render(), el => el.props?.actions);
    if (list) list.props.onSave(visits.filter(v => v.title.toLowerCase().includes(props.query)));
    else header.props.actions.props.onSave();
    const el = find(render(), e => e.props?.rows && e.props.noun), draw = mount(el.type, el.props);
    const dialog = () => find(draw(), e => e.props.choose).props;
    return {
      title: el.props.title, save: () => dialog().onSave('csv'),
      says: () => find(dialog().choose, e => e.props['data-save-count'] !== undefined).props.children.props.show,
      pick: (from, to) => find(dialog().choose, e => e.props.onChange).props.onChange({ from, to }),
    };
  };
  const all = open();
  assert.deepEqual([all.title, all.says()], ['Save web history', 'All 4 page visits']);
  all.save();
  assert.deepEqual(saves.pop(), ['csv', undefined]);
  const day = open();
  day.pick('2026-08-01', '2026-08-01');
  assert.match(day.says(), /^2 page visits, /);
  day.save();
  assert.deepEqual(saves.pop(), ['csv', ['b', 'c']]);
  props.query = 'ferry';
  const found = open();
  assert.deepEqual([found.title, found.says()], ['Save page visits that match “ferry”', '1 page visit']);
  found.save();
  assert.deepEqual(saves.pop(), ['csv', ['c']]);
});
