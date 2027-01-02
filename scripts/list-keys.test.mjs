// Tests for the lists that stand before what they open (src/hooks/useListKeys.ts, stopOnce and goAlong in
// src/lib/focus.ts): chats, people and notes are one stop for Tab, where a hundred chats were a hundred, and the
// arrows go along them. And Calls and the address book, where there's little to press, can be scrolled without a
// mouse. On a stand-in page (test-helpers/fake-page.mjs); the real one is scripts/e2e/suites/keyboard.mjs.
// Run with: node --test scripts/list-keys.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakePage } from './test-helpers/fake-page.mjs';
import { find, hooksRuntime, settle } from './test-helpers/hooks-runtime.mjs';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

/** A screen with a list of chats, ten of which fit, between a button and the page of the one that's open. */
function screen(t, count = 100, open = 3) {
  const page = fakePage(t), { el } = page, { R, mount } = hooksRuntime();
  const focus = loadTs('src/lib/focus.ts');
  const { useListKeys } = loadTs('src/hooks/useListKeys.ts', { stubs: { react: R, '../lib/focus': focus } });
  focus.watchFocus();
  const list = el('div', { height: 500 }), save = el('button'), media = el('button');
  page.body.add(el('div', {}, save, list, media));
  const rows = Array.from({ length: count }, (_, i) => list.add(el('button', { 'data-list-row': '', height: 50, n: i })));
  let keys;
  const render = mount(() => { keys = useListKeys(); keys.ref.current = list; }, {});
  const at = () => page.document.activeElement;
  /** As React does it: the list hears what goes on in it. */
  const move = to => { const inIt = list.contains(at()); page.document.activeElement = page.body; if (inIt) keys.onBlur(); to?.focus(); if (to && list.contains(to)) keys.onFocus(); };
  const s = {
    page, el, list, rows, save, media, at, render, move,
    /** Opens a row: it's drawn as the one that is. */
    open(i) { for (const r of rows) delete r.attrs['aria-current']; if (i !== null) rows[i].attrs['aria-current'] = 'true'; render(); },
    /** Tab, as the browser does it: to the next stop there is. */
    tab(back) {
      page.press('Tab', { shiftKey: !!back });
      const stops = focus.tabStops(page.body), all = page.body.within(), from = all.indexOf(at());
      move(back ? stops.filter(x => all.indexOf(x) < from).at(-1) : stops.find(x => all.indexOf(x) > from));
      return at();
    },
    key(key, more = {}) {
      const was = at(), e = { key, target: was, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...more, prevented: false, preventDefault() { e.prevented = true; } };
      keys.onKeyDown(e);
      if (at() !== was) { const to = at(); page.document.activeElement = page.body; keys.onBlur(); page.document.activeElement = to; keys.onFocus(); }
      return e.prevented;
    },
    stops: () => focus.tabStops(list).map(r => r.attrs.n),
  };
  s.open(open);
  return s;
}
const n = s => s.at().attrs.n;

test('Tab stops once in the list, at the chat that is open, and goes on to its page', t => {
  const s = screen(t);
  assert.deepEqual(s.stops(), [3]);
  s.move(s.save);
  s.tab();
  assert.equal(n(s), 3);
  assert.equal(s.tab(), s.media, 'not 96 more chats');
  assert.equal(s.tab(true), s.rows[3]);
  assert.equal(s.tab(true), s.save);
});

test('the arrows, Page Up and Down, Home and End go from row to row, and bring it into view', t => {
  const s = screen(t);
  s.move(s.rows[3]);
  const goes = [['ArrowDown', 4], ['ArrowDown', 5], ['ArrowUp', 4], ['PageDown', 13], ['PageDown', 22], ['PageUp', 13], ['End', 99], ['ArrowDown', 99], ['PageUp', 90], ['Home', 0], ['ArrowUp', 0], ['PageUp', 0]];
  for (const [key, to] of goes) {
    assert.equal(s.key(key), true, key);
    assert.equal(n(s), to, key);
    assert.equal(s.page.inView, s.at(), `${key}: it can be seen`);
  }
  // On a Mac there's Command with an arrow
  s.key('ArrowDown', { metaKey: true });
  assert.equal(n(s), 99);
  s.key('ArrowUp', { metaKey: true });
  assert.equal(n(s), 0);
  // Others are left alone: Enter and Space press the row, and VoiceOver's own keys have Option in them
  for (const [key, more] of [['Enter'], [' '], ['a'], ['ArrowRight'], ['ArrowDown', { altKey: true, ctrlKey: true }], ['ArrowDown', { shiftKey: true }]]) assert.equal(s.key(key, more), false, key);
  assert.equal(n(s), 0);
});

test('from a row further down Tab goes on to the page, and comes back to the chat that is open', t => {
  const s = screen(t, 100, 50);
  s.move(s.rows[50]);
  for (let i = 0; i < 5; i++) s.key('ArrowUp');
  assert.deepEqual([n(s), s.stops()], [45, [45]], 'or Tab would stop at the open one, further down, on its way');
  assert.equal(s.tab(), s.media);
  assert.equal(s.tab(true), s.rows[50]);
  s.key('Home');
  s.open(0);
  assert.equal(n(s), 0, 'opened with Enter, it still has the focus');
  s.tab();
  assert.deepEqual(s.stops(), [0]);
});

test('picking several, when none is the open one, Tab comes back to where it was', t => {
  const s = screen(t);
  s.move(s.rows[3]);
  s.open(null);
  s.key('PageDown');
  s.tab();
  assert.deepEqual(s.stops(), [12]);
  assert.equal(s.tab(true), s.rows[12]);
});

test('whatever a search leaves, Tab can get into the list', t => {
  const s = screen(t);
  s.move(s.save);
  for (const r of s.rows.slice(0, 40)) r.remove();
  s.render();
  assert.deepEqual(s.stops(), [40], 'the open chat is not among them: the first');
  s.open(70);
  assert.deepEqual(s.stops(), [70]);
  assert.equal(s.at(), s.save, 'and the focus stays where the person is');
  const late = s.list.add(s.el('button', { 'data-list-row': '', height: 50, n: 'late' }));
  s.render();
  assert.deepEqual(s.stops(), [70], 'one that comes in later is no stop of its own');
  assert.equal(late.tabIndex, -1);
});

test('the row with the focus goes away: the list has it still, so the arrows go on working', t => {
  const s = screen(t);
  s.move(s.rows[60]);
  s.rows[60].remove();
  s.render();
  assert.equal(n(s), 3, 'the open one');
  // All of them gone, until others come
  for (const r of s.rows) if (r.parent) r.remove();
  s.render();
  assert.equal(s.at(), s.page.body);
  const first = s.list.add(s.el('button', { 'data-list-row': '', height: 50, n: 'new' }));
  s.render();
  assert.equal(s.at(), first);
  // Someone who has gone on meanwhile isn't called back
  first.remove();
  s.media.focus();
  s.list.add(first);
  s.render();
  assert.equal(s.at(), s.media);
});

test('with a mouse nothing is different: after a click the arrows scroll the list', t => {
  const s = screen(t);
  s.page.tell('pointerdown', {});
  s.move(s.rows[10]);
  s.page.inView = null;
  for (const key of ['ArrowDown', 'PageDown', 'End']) assert.equal(s.key(key), false, key);
  assert.equal(n(s), 10);
  s.rows[10].remove();
  s.render();
  assert.deepEqual([s.at(), s.page.inView], [s.page.body, null], 'nor does the list scroll by itself');
  s.move(s.rows[11]);
  s.tab(true);
  s.tab();
  assert.equal(s.key('ArrowDown'), true, 'until they use Tab');
});

// ── The screens ──────────────────────────────────────────────────────────────

const quiet = { '../../hooks/useSaveAction': { useSaveAction: () => ({ busy: false, run() {} }) }, '../shared/OrganicLoader': { __esModule: true, default: () => null } };
/** The screen's list: what scrolls and hears the keys, and the rows in it that Tab goes to as one. */
const theList = tree => find(tree, el => typeof el.type === 'string' && el.props.onKeyDown && /overflow-y-auto/.test(el.props.className) && find(el.props.children, x => x.type === 'button'));
const buttonsIn = tree => { const all = []; find(tree, el => { if (el.type === 'button') all.push(el); return false; }); return all; };
const checkList = (tree, count) => {
  const list = theList(tree), rows = buttonsIn(list.props.children);
  assert.equal(rows.length, count);
  assert.ok(rows.every(r => 'data-list-row' in r.props), 'every row is part of the one stop');
  assert.equal(rows.filter(r => r.props['aria-current'] === 'true').length, 1, 'and one of them is the open one');
  assert.ok(list.ref && list.props.onFocus && list.props.onBlur);
};

test('Notes and Messages: the list is one stop', async t => {
  const notes = [1, 2, 3].map(id => ({ note_id: id, title: `Note ${id}`, body: 'Milk', created: '', modified: '2026-01-01T00:00:00+00:00' }));
  const conversations = [1, 2, 3, 4].map(id => ({ chat_id: id, chat_identifier: `+1503555010${id}`, display_name: `Ana ${id}`, service: 'iMessage', message_count: 2, last_message_date: '2026-01-01T00:00:00+00:00', last_message_preview: 'Hi', is_group: false }));
  const data = { list_notes: { notes }, list_conversations: { conversations }, get_messages: { messages: [], total: 0, next_offset: 0 } };
  t.after(fakeBridge({ call: async method => ({ success: true, data: data[method] ?? {} }) }).restore);
  const index = { entries: [], errors: {}, loadingTypes: new Set(), slowChats: { message: 0, whatsapp: 0 } };
  for (const [name, count] of [['NoteExplorer', 3], ['MessageExplorer', 4]]) {
    const { R, mount } = hooksRuntime();
    const Screen = loadTs(`src/components/explore/${name}.tsx`, { stubs: { react: { ...R, useContext: () => () => {} }, ...quiet, '../../hooks/useListKeys': loadTs('src/hooks/useListKeys.ts', { stubs: { react: R } }) } }).default;
    const render = mount(Screen, { udid: 'u1', query: '', index });
    render();
    await settle();
    render();
    checkList(render(), count);
  }
});

test('Calls and the address book: the part that scrolls is a stop for Tab, and its rows are not', async t => {
  const calls = [1, 2, 3].map(call_id => ({ call_id, address: '+15035550142', contact_name: 'Riley Okafor', date: '2026-04-07T17:30:00+00:00', duration: 60, direction: 'incoming', status: 'answered', app: 'Phone' }));
  t.after(fakeBridge({ call: async () => ({ success: true, data: { calls, total: 3 } }) }).restore);
  const addressBook = ['Ana Prado', 'Riley Okafor'].map((display_name, id) => ({ id, display_name, organization: '', phones: [], emails: [] }));
  const person = { name: 'Riley Okafor', identifier: '+15035550142', counts: { call: 3 } };
  const shown = {};
  for (const [name, props] of [['CallExplorer', { udid: 'u1' }], ['ContactExplorer', { ctx: { index: { addressBook }, openTab() {} } }]]) {
    const { R, mount } = hooksRuntime();
    const Screen = loadTs(`src/components/explore/${name}.tsx`, { stubs: { react: R, ...quiet, '../people/gather': { linkCards: () => ({ personOf: new Map([[1, person]]) }), peopleIn: () => [] } } }).default;
    const render = mount(Screen, { query: '', ...props });
    render();
    await settle();
    shown[name] = render();
    const pane = find(shown[name], el => typeof el.type === 'string' && /overflow-y-auto/.test(el.props.className ?? ''));
    assert.equal(pane.props.tabIndex, 0, `${name}: Page Down and End did nothing, and Tab went past it`);
    assert.equal(pane.props.role, 'region');
    assert.ok(pane.props['aria-label'], 'a screen reader says what it is, as of the Timeline');
  }
  const cards = [1, 0].map(id => find(shown.ContactExplorer, el => el.key === String(id) && el.props.card)).map(card => card.type(card.props));
  const seeHistory = buttonsIn(cards).filter(b => /^See history/.test(b.props.title ?? ''));
  assert.deepEqual(seeHistory.map(b => b.props['aria-label']), ['See history with Riley Okafor'], 'heard by itself, it says whose');
});
