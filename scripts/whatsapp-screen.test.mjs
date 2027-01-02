// Tests for the WhatsApp screen's components (src/components/explore/
// MessageExplorer, WhatsAppExplorer, WhatsAppAttachment, MediaAttachment,
// ChatBubble, BackupHome) and src/hooks/useNearScreen: which chats the list keeps
// while searching, the engine's whole-store search past the index's limit, how a
// copied file is handed to the computer, the hooks that outlive an await, the
// photo viewer's focus, Messages' and WhatsApp's media (thumbnails two at a time,
// posters only for tiles on screen, video in the app, tiles on cards), and what
// screen readers hear. Components render
// with react-dom/server for their markup;
// hooks run in a small stand-in for React (below) that can mount, unmount and
// mount again the way StrictMode does in development. Data is fictional.
// Run with: node --test scripts/whatsapp-screen.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FakeNode, fakePage } from './test-helpers/fake-page.mjs';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';

const wa = loadTs('src/lib/whatsapp.ts');
const { parseQuery } = loadTs('src/lib/search.ts');

// ── A stand-in for React's hooks ─────────────────────────────────────────────
// Enough to run a component or hook function: state and refs kept between
// renders, effects run after a render and cleaned up on unmount. Elements are
// React's own (react/jsx-runtime isn't replaced). Host elements in the output
// get stand-in DOM nodes (test-helpers/fake-page.mjs; closest finds no scrolling
// pane), and refs on them are filled in before effects run, as React DOM does.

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
    useMemo: fn => fn(),
    useCallback: fn => fn,
    memo: component => component,
    createContext: value => ({ Provider: ({ children }) => children, value }),
    useContext: ctx => ctx.value,
  };

  function mount(Component, props, { strict = false } = {}) {
    const c = { slots: [], i: 0, queue: [], props, out: null, nodes: [] };
    const render = () => {
      current = c;
      c.i = 0;
      try { c.out = Component(c.props); } finally { current = null; }
      takeAway(c.nodes);
      c.nodes = attach(c.out);
      const queue = c.queue;
      c.queue = [];
      for (const { k, fn, deps } of queue) {
        c.slots[k]?.cleanup?.();
        c.slots[k] = { deps, cleanup: fn() };
      }
      return queue;
    };
    const ran = render();
    if (strict) {
      // React 18 StrictMode in development: effects are torn down and set up again, state and refs kept
      for (const { k } of ran) c.slots[k].cleanup?.();
      for (const { k, fn, deps } of ran) c.slots[k] = { deps, cleanup: fn() };
    }
    return {
      get out() { return c.out; },
      get nodes() { return c.nodes; },
      rerender() { render(); return c.out; },
      unmount() { takeAway(c.nodes); for (const s of c.slots) if (s && 'cleanup' in s) s.cleanup?.(); },
    };
  }
  return { R, mount };
}

/** Stand-in DOM nodes for the host elements in a tree, with refs pointed at them. */
function attach(tree) {
  const all = [];
  const walk = (el, parent) => {
    if (el == null || typeof el !== 'object') return;
    if (Array.isArray(el)) { el.forEach(x => walk(x, parent)); return; }
    let node = parent;
    if (typeof el.type === 'string') {
      node = fakeNode(el, parent, typeof el.ref === 'object' ? el.ref?.current : null);
      all.push(node);
      if (el.ref && typeof el.ref === 'object') el.ref.current = node;
    }
    walk(el.props?.children, node);
  };
  walk(tree, null);
  return all;
}

/** Whichever page the test has (fakePage), if it has one. */
const PAGE = { get document() { return globalThis.document ?? {}; }, get body() { return globalThis.document?.body; }, tell() {} };

/** `same`: what its ref pointed at, which stays the same element when it's drawn again. */
function fakeNode(el, parent, same) {
  const attrs = { ...el.props, class: el.props.className, tabindex: el.props.tabIndex };
  const node = same instanceof FakeNode ? Object.assign(same, { attrs, children: [], parent: null }) : new FakeNode(PAGE, el.type, attrs);
  node.props = el.props;
  node.closest = () => null;
  (parent ?? PAGE.body)?.add(node);
  return node;
}

function takeAway(nodes = []) { for (const n of nodes) if (n.parent && n.parent === PAGE.body) n.remove(); }

/** The first element in a tree that passes `test`. */
function find(tree, test) {
  if (tree == null || typeof tree !== 'object') return null;
  if (Array.isArray(tree)) {
    for (const x of tree) { const f = find(x, test); if (f) return f; }
    return null;
  }
  if (test(tree)) return tree;
  return find(tree.props?.children, test);
}

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

const tick = () => new Promise(r => setTimeout(r, 0));

/**
 * A stand-in IntersectionObserver for the test: every watcher made is kept in
 * the returned list (its callback, options, watched elements, and whether it
 * was disconnected), and the real absence of one is put back afterwards.
 */
function fakeObservers(t) {
  const made = [];
  const had = 'IntersectionObserver' in globalThis;
  const before = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(cb, options) { Object.assign(this, { cb, options, watched: [], disconnected: false }); made.push(this); }
    observe(el) { this.watched.push(el); }
    disconnect() { this.disconnected = true; }
  };
  t.after(() => { if (had) globalThis.IntersectionObserver = before; else delete globalThis.IntersectionObserver; });
  return made;
}

// ── The chat list while searching ────────────────────────────────────────────

function waEntry(id, chat, msg = {}) {
  return {
    id: `whatsapp:${id}`, type: 'whatsapp', timestamp: '2025-03-03T10:00:00Z', title: '', subtitle: '',
    contactName: chat.display_name,
    contactIdentifier: chat.chat_type === 'individual' ? chat.handle || null : chat.chat_identifier,
    whatsapp: {
      text: msg.text ?? null, isFromMe: false, sender: msg.sender ?? '', messageType: msg.messageType ?? 'text',
      eventText: null, attachmentLabel: msg.attachmentLabel ?? null, conversationName: chat.display_name,
      chatId: chat.chat_id, chatType: chat.chat_type, isGroup: chat.chat_type === 'group', sort: id, call: null,
    },
  };
}

const chat = (chat_id, display_name, chat_type, handle, chat_identifier) => ({
  chat_id, display_name, chat_type, handle, chat_identifier, service: 'WhatsApp', message_count: 10,
  last_message_date: '2025-03-03T10:00:00Z', last_message_preview: '', is_group: chat_type === 'group', archived: false,
});
const RILEY = chat(3, 'Riley Park', 'individual', '+15035550190', '15035550190@s.whatsapp.net');
const CLUB = chat(4, 'Book club', 'group', '', '120363000000000001@g.us');
const CHATS = [RILEY, CLUB];
/** The date filter with nothing picked. */
const NO_DATES = { dates: loadTs('src/lib/chatDates.ts').ANY_DATE, counts: null };

test('a group message found by its sender opens in the group and stays there (search result → WhatsApp)', () => {
  const me = loadTs('src/components/explore/MessageExplorer.tsx');
  const { WHATSAPP_SOURCE } = loadTs('src/components/explore/WhatsAppExplorer.tsx');
  // A captionless photo Riley sent to the book club: the whole-backup search finds it on "riley"
  const entries = [waEntry(101, CLUB, { sender: 'Riley Park', messageType: 'image', attachmentLabel: 'Photo' })];
  const query = 'riley';
  const hitsByChat = WHATSAPP_SOURCE.hitsByChat(entries, parseQuery(query));
  const opts = { query, hitsByChat, listMatchFields: WHATSAPP_SOURCE.listMatchFields, keptChat: null, minMessageCount: 0, ...NO_DATES };
  const visible = me.visibleChats(CHATS, opts);
  assert.deepEqual(visible.map(c => c.chat_id), [3, 4], 'the group has a match, Riley\'s own chat matches by name');
  assert.equal(me.chatAfterSearch(visible, CLUB.chat_id, query), null, 'opened on the group: stays on the group');
});

test('the chat opened from a search result stays in the list until the search changes, even with no match yet', () => {
  const me = loadTs('src/components/explore/MessageExplorer.tsx');
  const { WHATSAPP_SOURCE } = loadTs('src/components/explore/WhatsAppExplorer.tsx');
  // The index hasn't read the book club yet: no hits anywhere
  const base = { query: 'riley', hitsByChat: new Map(), listMatchFields: WHATSAPP_SOURCE.listMatchFields, minMessageCount: 0, ...NO_DATES };
  const kept = me.visibleChats(CHATS, { ...base, keptChat: CLUB.chat_id });
  assert.deepEqual(kept.map(c => c.chat_id), [3, 4]);
  assert.equal(me.chatAfterSearch(kept, CLUB.chat_id, 'riley'), null);
  // Once the person searches for something else, it's an ordinary chat again
  const notKept = me.visibleChats(CHATS, { ...base, keptChat: null });
  assert.deepEqual(notKept.map(c => c.chat_id), [3]);
  assert.equal(me.chatAfterSearch(notKept, CLUB.chat_id, 'riley'), 3, 'a search that hides the open chat opens the first match');
  // The filters still apply to it
  assert.deepEqual(me.visibleChats(CHATS, { ...base, keptChat: CLUB.chat_id, minMessageCount: 50 }), []);
  assert.equal(me.chatAfterSearch(kept, null, 'riley'), null);
  assert.equal(me.chatAfterSearch(kept, CLUB.chat_id, ''), null);
});

test('with dates, the list keeps the chats that have messages from them, by the engine\'s count', () => {
  const me = loadTs('src/components/explore/MessageExplorer.tsx');
  const { WHATSAPP_SOURCE } = loadTs('src/components/explore/WhatsAppExplorer.tsx');
  const { chatDates } = loadTs('src/lib/chatDates.ts');
  const ids = list => list.map(c => c.chat_id);
  const base = { query: '', hitsByChat: new Map(), listMatchFields: WHATSAPP_SOURCE.listMatchFields, keptChat: null, minMessageCount: 0 };
  // Both chats go on past the end of the dates; only the book club wrote in them
  const dates = chatDates('2025-01-01', '2025-01-31');
  const counts = new Map([[RILEY.chat_id, 0], [CLUB.chat_id, 4]]);
  assert.deepEqual(ids(me.visibleChats(CHATS, { ...base, dates, counts })), [4]);
  // Not counted yet: a chat whose last message is from before the dates is left out, the rest stay
  const old = { ...CLUB, last_message_date: '2024-12-30T10:00:00Z' };
  assert.deepEqual(ids(me.visibleChats([RILEY, old], { ...base, dates, counts: null })), [3]);
  assert.deepEqual(ids(me.visibleChats([RILEY, old], { ...base, dates: chatDates('', '2025-01-31'), counts: null })), [3, 4]);
  // One the engine couldn't count goes by its last date, as if it weren't counted yet
  assert.deepEqual(ids(me.visibleChats([RILEY, old], { ...base, dates, counts: new Map() })), [3]);
  // "At least" counts the messages shown
  assert.deepEqual(ids(me.visibleChats(CHATS, { ...base, dates, counts, minMessageCount: 5 })), []);
  assert.deepEqual(ids(me.visibleChats(CHATS, { ...base, dates: NO_DATES.dates, counts: null, minMessageCount: 5 })), [3, 4]);
});

test('a chat with nothing but a reaction or a shared location is still in the list, until dates are set', () => {
  const me = loadTs('src/components/explore/MessageExplorer.tsx');
  const bare = { ...RILEY, message_count: 0 };
  const base = { query: '', hitsByChat: new Map(), listMatchFields: me.MESSAGES_SOURCE.listMatchFields, keptChat: null, minMessageCount: 0 };
  assert.equal(me.visibleChats([bare], { ...base, ...NO_DATES }).length, 1);
  const { chatDates } = loadTs('src/lib/chatDates.ts');
  assert.equal(me.visibleChats([bare], { ...base, dates: chatDates('2025-01-01', ''), counts: new Map([[RILEY.chat_id, 0]]) }).length, 0);
});

test('Select mode saves the ticked chats the list still shows for the dates', () => {
  const me = loadTs('src/components/explore/MessageExplorer.tsx');
  const { WHATSAPP_SOURCE } = loadTs('src/components/explore/WhatsAppExplorer.tsx');
  const { chatDates } = loadTs('src/lib/chatDates.ts');
  const opts = { listMatchFields: WHATSAPP_SOURCE.listMatchFields, minMessageCount: 0 };
  const both = new Set([RILEY.chat_id, CLUB.chat_id]);
  const shown = { dates: chatDates('2025-01-01', '2025-01-31'), counts: new Map([[RILEY.chat_id, 7], [CLUB.chat_id, 0]]) };
  const picked = me.chatsToSave(CHATS, both, { ...opts, ...shown });
  assert.deepEqual(picked.map(c => c.chat_id), [3]);
  // No dates: every ticked chat, whole
  assert.deepEqual(me.chatsToSave(CHATS, both, { ...opts, ...NO_DATES }).map(c => c.chat_id), [3, 4]);
  assert.deepEqual(me.chatsToSave(CHATS, new Set([3]), { ...opts, ...NO_DATES }).map(c => c.chat_id), [3], 'only ticked chats');
});

test('with a search on, Save takes what matches, except in a chat found by its name or ticked before', () => {
  const me = loadTs('src/components/explore/MessageExplorer.tsx');
  const { WHATSAPP_SOURCE } = loadTs('src/components/explore/WhatsAppExplorer.tsx');
  const sms = (chat_id, display_name, message_count) => ({ chat_id, display_name, chat_identifier: '+15035550123', service: 'iMessage', message_count, is_group: false });
  const [hikers, theo, lunch] = [sms(1, 'Switchbacks & Snacks', 1324), sms(2, 'Theo Navarro', 3876), sms(3, 'Lunch crew', 12)];
  const saves = (query, hits, chats, source = me.MESSAGES_SOURCE) => me.matchesToSave(chats, { query, hitsByChat: new Map(hits), listMatchFields: source.listMatchFields });

  assert.equal(saves('http', [[1, [5, 6, 7]], [2, [90]]], [hikers]), 3, 'the open chat');
  assert.equal(saves('http', [[1, [5, 6, 7]], [2, [90]]], [hikers, theo]), 4, 'the ticked ones, together');
  assert.equal(saves('', [], [hikers]), null, 'no search: the whole chat');
  assert.equal(saves('http', [[1, [5]]], []), null);
  // Searched for to find the chat: its name or its number is what matches
  assert.equal(saves('theo', [[2, [90, 91]]], [theo]), null, 'found by its name: whole, though he is mentioned in it');
  assert.equal(saves('(503) 555-0123', [[2, [90]]], [theo]), null, 'or by its number');
  assert.equal(saves('lunch', [[1, [5]], [3, [8]]], [hikers, lunch]), null, 'one of several is: all of them whole');
  // Ticked, then searched for the next one: this search has nothing to do with the first
  assert.equal(saves('http', [[1, [5]]], [hikers, theo]), null);
  assert.equal(saves('e', [[3, Array.from({ length: 12 }, (_, i) => i)]], [lunch]), null, 'every message matches: that is the whole chat');
  // WhatsApp finds messages by who sent them too: only the group has to be found by more than its name
  assert.equal(saves('riley', [[3, [1, 2]], [4, [101]]], [CLUB], WHATSAPP_SOURCE), 1, 'what Riley sent to the group');
  assert.equal(saves('riley', [[3, [1, 2]], [4, [101]]], [RILEY], WHATSAPP_SOURCE), null);
});

test('over the list, the search says what it narrows: the conversations, as an open one still shows every message', () => {
  const { SCOPED } = loadTs('src/components/explore/sections.ts');
  assert.deepEqual([SCOPED.messages.items, SCOPED.whatsapp.items], ['conversations', 'WhatsApp chats']);
});

test('new dates keep the chat being read, and come back to it once they have its messages', () => {
  const { chatForDates } = loadTs('src/components/explore/MessageExplorer.tsx');
  assert.equal(chatForDates(CHATS, 4, 4), 4);
  // Nothing from the book club in these dates: the first chat that has some
  assert.equal(chatForDates([RILEY], 4, 4), 3);
  // Then its other end is set, and the club has messages again
  assert.equal(chatForDates(CHATS, 4, 3), 4);
  // The chat being read is hidden (by a search, say): the open one stays
  assert.equal(chatForDates([RILEY], 4, 3), 3);
  assert.equal(chatForDates([], 4, 4), null);
});

test('an empty list says it is the dates that leave nothing', () => {
  const { emptyListText } = loadTs('src/components/explore/MessageExplorer.tsx');
  const base = { nouns: 'chats', total: 12, query: '', unreadableNote: null };
  assert.equal(emptyListText({ ...base, dates: 'on Jan 1, 2026' }), 'No chats with messages on Jan 1, 2026');
  assert.equal(emptyListText({ ...base, dates: '' }), 'No chats match');
  assert.equal(emptyListText({ ...base, query: 'soup', dates: 'on Jan 1, 2026' }), 'No messages match "soup"');
  assert.equal(emptyListText({ ...base, total: 0, dates: 'on Jan 1, 2026' }), 'No chats in this backup');
});

test("WhatsApp's list search ignores the chat's hidden address; Messages still matches its identifier", () => {
  const me = loadTs('src/components/explore/MessageExplorer.tsx');
  const { WHATSAPP_SOURCE } = loadTs('src/components/explore/WhatsAppExplorer.tsx');
  const opts = q => ({ query: q, hitsByChat: new Map(), listMatchFields: WHATSAPP_SOURCE.listMatchFields, keptChat: null, minMessageCount: 0, ...NO_DATES });
  for (const q of ['what', 'net', 'us', '120363']) assert.deepEqual(me.visibleChats(CHATS, opts(q)), [], q);
  assert.deepEqual(me.visibleChats(CHATS, opts('5550190')).map(c => c.chat_id), [3]);
  const sms = [{ ...RILEY, display_name: '', chat_identifier: 'riley@example.com' }];
  const smsOpts = { ...opts('example'), listMatchFields: me.MESSAGES_SOURCE.listMatchFields };
  assert.equal(me.visibleChats(sms, smsOpts).length, 1, 'a Messages row with no name shows (and matches) its address');
});

test('Messages shows its calm empty line for a backup without sms.db, and an error only for a bare error', () => {
  const me = loadTs('src/components/explore/MessageExplorer.tsx');
  const missing = me.readChatList({ conversations: [], error: 'sms.db not found', empty_reason: 'not_in_backup' });
  assert.equal(missing.listError, null, 'not in the backup is not a failure: no Report button');
  assert.equal(missing.unreadableNote, null);
  assert.equal(me.emptyListText({ nouns: 'conversations', total: 0, query: '', unreadableNote: missing.unreadableNote }), 'No conversations in this backup');
  assert.equal(me.readChatList({ conversations: [], empty_reason: 'no_records' }).listError, null);

  const broken = me.readChatList({ conversations: [], error: 'database disk image is malformed' });
  assert.equal(broken.listError, 'database disk image is malformed');
  const old = me.readChatList({ conversations: [], error: 'This backup is from iOS 5', empty_reason: 'unsupported_format' });
  assert.equal(old.listError, null);
  assert.equal(me.emptyListText({ nouns: 'conversations', total: 0, query: '', unreadableNote: old.unreadableNote }), 'This backup is from iOS 5');
  assert.equal(me.emptyListText({ nouns: 'chats', total: 4, query: 'tea', unreadableNote: null }), 'No messages match "tea"');
  assert.deepEqual(me.readChatList(null).conversations, []);
});

test("WhatsApp's screen explains chats left out of the backup, with no Report button", () => {
  const { WHATSAPP_SOURCE } = loadTs('src/components/explore/WhatsAppExplorer.tsx');
  const html = renderToStaticMarkup(WHATSAPP_SOURCE.emptyScreen('chats_left_out', null));
  assert.match(html, /WhatsApp&#x27;s chats aren&#x27;t in this backup/);
  assert.match(html, /end-to-end encrypted backup is turned on/);
  assert.doesNotMatch(html, /Report/);
});

test('Recover deleted says it looks for iMessages and texts, and why deleted WhatsApp messages aren\'t there, only when there is WhatsApp', () => {
  const { default: RecordRecoveryView } = loadTs('src/components/explore/RecordRecoveryView.tsx');
  const withWhatsApp = renderToStaticMarkup(createElement(RecordRecoveryView, { udid: 'u', query: '', whatsapp: true }));
  assert.match(withWhatsApp, /deleted iMessages and texts/);
  assert.match(withWhatsApp, /Deleted WhatsApp messages can&#x27;t be brought back/);
  const without = renderToStaticMarkup(createElement(RecordRecoveryView, { udid: 'u', query: '' }));
  assert.match(without, /deleted iMessages and texts/);
  assert.doesNotMatch(without, /WhatsApp/);
});

// ── Searching every chat past the index's limit ──────────────────────────────

/** The Messages or WhatsApp screen in the stand-in React, with this list of chats and this index. */
async function chatScreen(t, { list, index, whatsapp = false, query = '' }) {
  const bridge = fakeBridge({ call: async method => (/^list_/.test(method) ? list : { success: true, data: { messages: [], total: 0, next_offset: 0 } }) });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  // No page to put the keyboard's stop on (useListKeys): list-keys.test.mjs has one
  const react = { ...(await import('react')).default, ...R, useLayoutEffect() {}, useContext: c => c._currentValue, useSyncExternalStore: (_, get) => get(), useDeferredValue: v => v };
  const me = loadTs('src/components/explore/MessageExplorer.tsx', { stubs: { react } });
  const source = whatsapp ? loadTs('src/components/explore/WhatsAppExplorer.tsx').WHATSAPP_SOURCE : me.MESSAGES_SOURCE;
  const full = { entries: [], loading: true, loadingTypes: new Set(['message', 'whatsapp']), errors: {}, slowChats: { message: 0, whatsapp: 0 }, whatsappCap: null, ...index };
  const screen = mount(me.default, { udid: 'u', index: full, query, source });
  const settle = async () => { for (let i = 0; i < 5; i++) await tick(); screen.rerender(); };
  return { screen, settle };
}

test('what a search found can be saved as soon as its chat is read, and not when some may be missing', async (t) => {
  const list = { success: true, data: { conversations: [CLUB] } };
  const entries = [waEntry(101, CLUB, { text: 'see http://example.com' }), waEntry(102, CLUB, { text: 'thanks' })];
  const buttons = async (index) => {
    const { screen, settle } = await chatScreen(t, { list, index: { entries, ...index }, whatsapp: true, query: 'http' });
    await settle();
    const { label, opening, what, disabled } = find(find(screen.out, el => el.type?.name === 'PageHeader').props.actions, el => el.type?.name === 'SaveButtons').props;
    return opening ? [label] : [what, disabled ? 'off' : 'on'];
  };
  // Other chats are still being read: each comes whole, so this one has all its matches
  assert.deepEqual(await buttons({}), ['1 message', 'on']);
  // More messages than the index holds: not before the engine has searched them all
  assert.deepEqual(await buttons({ whatsappCap: { loaded: 2, total: 9 } }), ['1 message', 'off']);
  // Reading them stopped partway: some matches may be missing, so it's the whole chat or nothing
  assert.deepEqual(await buttons({ errors: { whatsapp: 'The engine stopped' } }), ['Save chat']);
});

test('Messages and WhatsApp show the loading sign until their list is there, then not', async (t) => {
  // A phone with a long list takes seconds to answer, and a blank screen was taken for an empty one
  const list = deferred();
  const both = [await chatScreen(t, { list: list.promise }), await chatScreen(t, { list: list.promise, whatsapp: true })];
  const screens = both.map(s => s.screen);
  const loading = screen => !!find(screen.out, el => el.type?.name === 'OrganicLoader');
  assert.deepEqual(screens.map(loading), [true, true]);
  assert.ok(screens.every(s => !find(s.out, el => /^No (conversations|chats)/.test(String(el.props?.children)))), 'and nothing says it is empty');
  list.resolve({ success: true, data: { conversations: [RILEY] } });
  for (const s of both) await s.settle();
  assert.deepEqual(screens.map(loading), [false, false]);
  assert.ok(screens.every(s => find(s.out, el => el.props?.['data-initials'] === 'RP')), 'the list is there');
});

test('"Save from all" opens its window for every chat and ticks none: Cancel leaves the screen as it was', async (t) => {
  for (const whatsapp of [false, true]) {
    const { screen, settle } = await chatScreen(t, { list: { success: true, data: { conversations: CHATS } }, whatsapp });
    await settle();
    find(screen.out, el => el.type === 'button' && el.props.children === 'Media').props.onClick();
    await settle();
    const header = () => find(screen.out, el => el.type?.name === 'PageHeader').props.actions;
    const all = () => find(header(), el => /^Save from all/.test(el.props?.label));
    const dialog = () => find(screen.out, el => el.type?.name === 'ChatSaveDialog')?.props;
    /** Whether there's a Select, which picks whole chats: not beside Media, where people took it for the pictures. And the chats ticked. */
    const ticked = () => [!!find(screen.out, el => el.type === 'button' && el.props.children === 'Select'), find(screen.out, el => el.props?.['aria-pressed'] === true && /^\d+$/.test(el.key))];
    assert.deepEqual(ticked(), [false, null]);

    all().props.onClick();
    await settle();
    assert.deepEqual([dialog().chats.map(c => c.chat_id), dialog().title, dialog().initial], [CHATS.map(c => c.chat_id), whatsapp ? 'Save 2 chats' : 'Save 2 conversations', 'pictures']);
    assert.deepEqual(ticked(), [false, null], 'nothing ticked behind it');

    dialog().onCancel();
    await settle();
    assert.equal(dialog(), undefined);
    assert.ok(all(), 'the button is still there');
    assert.deepEqual(ticked(), [false, null]);
  }
});

test('past the index limit WhatsApp searches the whole store through the engine; Messages is unchanged', async (t) => {
  const asked = [];
  let answer = { results: [{ message_id: 9, chat_id: 2, text: 'dinner plans', date: null, is_from_me: false, sender: 'Riley', chat_name: 'Old' }], query: 'dinner' };
  const bridge = fakeBridge({ call: async (method, params) => { asked.push([method, params]); return { success: true, data: answer }; } });
  t.after(bridge.restore);
  const { WHATSAPP_SOURCE, searchWholeStore } = loadTs('src/components/explore/WhatsAppExplorer.tsx');
  const { MESSAGES_SOURCE } = loadTs('src/components/explore/MessageExplorer.tsx');

  assert.equal(MESSAGES_SOURCE.fullSearch, undefined, 'Messages searches the index only, as before');
  const full = WHATSAPP_SOURCE.fullSearch;
  assert.equal(full.capped({ whatsappCap: { loaded: 200000, total: 350000 } }), true);
  assert.equal(full.capped({ whatsappCap: null }), false);
  assert.match(full.searched, /every chat/);
  assert.doesNotMatch(full.searched + full.searching, /index|engine|cap/i, 'plain words');

  const found = await searchWholeStore('udid-1', 'dinner plans');
  assert.deepEqual(asked, [['search_whatsapp_messages', { udid: 'udid-1', query: 'dinner' }]], 'one call, with the longest word');
  assert.equal(found.length, 1);
  assert.deepEqual([...full.merge(new Map(), found, parseQuery('dinner plans'))], [[2, [9]]]);

  assert.deepEqual(await searchWholeStore('udid-1', '   '), [], 'nothing to look for: no call');
  assert.equal(asked.length, 1);
  answer = { results: [], query: 'x', error: 'not here', empty_reason: 'not_in_backup' };
  assert.deepEqual(await searchWholeStore('udid-1', 'x'), [], 'WhatsApp not in the backup finds nothing');
  answer = { results: [], query: 'x', error: "WhatsApp's chats couldn't be read" };
  await assert.rejects(searchWholeStore('udid-1', 'x'), /couldn't be read/, 'an unreadable store is an error to show');
});

// ── Files handed to the computer ─────────────────────────────────────────────

function attachmentBridge(t, data) {
  const bridge = fakeBridge({
    call: async () => ({ success: true, data }),
    openPath: async () => '',
    showInFolder: async () => {},
  });
  t.after(bridge.restore);
  return bridge;
}

test('Open on a program shows it in its folder instead of running it, and says so (React StrictMode in development)', async (t) => {
  const bridge = attachmentBridge(t, { path: '/tmp/oe-wa/u/7/Invoice.exe', openable: false });
  const { R, mount } = hooksRuntime();
  const { useOpener } = loadTs('src/components/explore/WhatsAppAttachment.tsx', { stubs: { react: R } });
  const probe = mount(() => useOpener('u', 7), {}, { strict: true });
  await probe.out.open();
  probe.rerender();
  assert.deepEqual(bridge.calls.map(c => c[0]), ['call', 'showInFolder']);
  assert.equal(bridge.calls[1][1], '/tmp/oe-wa/u/7/Invoice.exe');
  assert.equal(probe.out.status, wa.SHOWN_IN_FOLDER, "what happened is shown, not a stuck 'Opening…'");
});

test('Open on a document opens it, and a failure to open is shown after StrictMode\'s second mount', async (t) => {
  const bridge = fakeBridge({
    call: async () => ({ success: true, data: { path: '/tmp/oe-wa/u/8/Lease.pdf', openable: true } }),
    openPath: async () => 'No app for this file',
    showInFolder: async () => {},
  });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const { useOpener } = loadTs('src/components/explore/WhatsAppAttachment.tsx', { stubs: { react: R } });
  const probe = mount(() => useOpener('u', 8), {}, { strict: true });
  await probe.out.open();
  probe.rerender();
  assert.deepEqual(bridge.calls.map(c => c[0]), ['call', 'openPath']);
  assert.equal(probe.out.status, "Couldn't open it: No app for this file");
});

test('nothing is set on an opener that has gone from the screen', async (t) => {
  attachmentBridge(t, { path: '/tmp/oe-wa/u/9/a.pdf', openable: true });
  const { R, mount } = hooksRuntime();
  const { useOpener } = loadTs('src/components/explore/WhatsAppAttachment.tsx', { stubs: { react: R } });
  const probe = mount(() => useOpener('u', 9), {});
  const opening = probe.out.open();
  probe.unmount();
  await opening;
  probe.rerender();
  assert.equal(probe.out.status, 'Opening…', 'the answer arrived after unmount and was dropped');
});

test("a document's name can't pose as another kind of file: invisible marks removed, real extension shown", () => {
  const { Document } = loadTs('src/components/explore/WhatsAppAttachment.tsx');
  const html = renderToStaticMarkup(createElement(Document, {
    udid: 'u', isMine: false,
    attachment: { attachment_id: 7, filename: 'Message/Media/x/Invoice.exe', mime_type: 'application/octet-stream', transfer_name: 'Invoice‮fdp.exe', total_bytes: 2048, available: true },
  }));
  assert.doesNotMatch(html, /[‪-‮⁦-⁩​-‏]/, 'no direction marks reach the screen');
  assert.match(html, /Invoicefdp<\/span><span class="flex-shrink-0">\.exe<\/span>/, 'the extension is kept in view');
  assert.match(html, /EXE file · 2 KB/);
});

// ── Voice messages ───────────────────────────────────────────────────────────

test("a voice message whose bubble goes away while it loads doesn't keep its sound in memory", async (t) => {
  const answer = deferred();
  const bridge = fakeBridge({ call: () => answer.promise });
  t.after(bridge.restore);
  const made = [], freed = [];
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = () => { const u = `blob:test/${made.length}`; made.push(u); return u; };
  URL.revokeObjectURL = u => { freed.push(u); };
  t.after(() => { URL.createObjectURL = createObjectURL; URL.revokeObjectURL = revokeObjectURL; });

  const { R, mount } = hooksRuntime();
  const { Sound } = loadTs('src/components/explore/WhatsAppAttachment.tsx', { stubs: { react: R } });
  const props = {
    udid: 'u', kind: 'voice', isMine: false,
    attachment: { attachment_id: 3, filename: 'Message/Media/a.opus', mime_type: 'audio/ogg', transfer_name: 'PTT.opus', duration: 4, available: true },
  };
  const bubble = mount(Sound, props);
  const playing = find(bubble.out, el => el.type === 'button').props.onClick();
  bubble.unmount(); // another chat picked while it loads
  answer.resolve({ success: true, data: { data: Buffer.from('OggS').toString('base64'), mime_type: 'audio/ogg' } });
  await playing;
  await tick();
  assert.deepEqual(made.filter(u => !freed.includes(u)), [], 'every sound read into memory is let go');

  // On screen, it plays, and the sound is let go once the bubble goes
  const again = deferred();
  bridge.api.call = () => again.promise;
  const shown = mount(Sound, props);
  const play2 = find(shown.out, el => el.type === 'button').props.onClick();
  again.resolve({ success: true, data: { data: Buffer.from('OggS').toString('base64'), mime_type: 'audio/ogg' } });
  await play2;
  assert.equal(find(shown.rerender(), el => el.type === 'audio')?.props.src, made[made.length - 1]);
  shown.unmount();
  assert.deepEqual(made.filter(u => !freed.includes(u)), []);
});

// ── The photo viewer ─────────────────────────────────────────────────────────

test('the photo viewer takes focus, keeps Tab inside, and gives focus back to the photo when it closes', async (t) => {
  const bridge = fakeBridge({ call: () => new Promise(() => {}), openPath: async () => '', showInFolder: async () => {} });
  t.after(bridge.restore);
  const page = fakePage(t);
  const thumbnail = page.body.add(page.el('button'));
  thumbnail.focus();

  const { R, mount } = hooksRuntime();
  const { Viewer } = loadTs('src/components/explore/WhatsAppAttachment.tsx', { stubs: { react: R } });
  const viewer = mount(Viewer, {
    udid: 'u', label: 'Photo', onClose: () => {},
    attachment: { attachment_id: 5, filename: 'Message/Media/p.jpg', mime_type: 'image/jpeg', transfer_name: 'Photo', available: true },
  }, { strict: true });
  const buttons = viewer.nodes.filter(n => n.tag === 'button');
  const close = buttons.find(n => n.props['aria-label'] === 'Close');
  assert.equal(globalThis.document.activeElement, close, 'focus moves into the dialog, onto Close');
  assert.equal(buttons[0], close, 'Close comes first, in the top corner');
  const last = buttons[buttons.length - 1];

  // Shift+Tab from the first button goes round to the last, Tab from the last to the first
  const press = shiftKey => page.press('Tab', { shiftKey });
  assert.equal(press(true), true);
  assert.equal(globalThis.document.activeElement, last);
  assert.equal(press(false), true);
  assert.equal(globalThis.document.activeElement, close);
  assert.equal(press(false), false, 'Tab between the buttons is left alone');
  // Focus that somehow got behind the dialog comes back into it
  thumbnail.focus();
  press(false);
  assert.ok(buttons.includes(globalThis.document.activeElement));

  viewer.unmount();
  await tick();
  assert.equal(globalThis.document.activeElement, thumbnail, 'closing gives focus back to the photo');
});

// ── Media from Messages and WhatsApp (MediaAttachment.tsx) ───────────────────
// One component draws both sources' files. Each file is asked for from its own
// source only (sms.db and WhatsApp number their files separately), pictures load
// small first, videos play in the app from a copy, and on a Timeline or People
// card a click on a file is the file's, not the card's.

const MEDIA = 'src/components/explore/MediaAttachment.tsx';
const photo = (id, extra = {}) => ({ attachment_id: id, filename: `~/Library/SMS/Attachments/ab/${id}/IMG_${id}.jpeg`, mime_type: 'image/jpeg', transfer_name: `IMG_${id}.jpeg`, total_bytes: 2048, ...extra });
const video = (id, extra = {}) => ({ attachment_id: id, filename: `~/Library/SMS/Attachments/cd/${id}/IMG_${id}.MOV`, mime_type: 'video/quicktime', transfer_name: `IMG_${id}.MOV`, total_bytes: 9_000_000, ...extra });
const JPEG = Buffer.from('jpeg').toString('base64');

/** A bridge whose engine answers by (method, params); every call is recorded. */
function mediaBridge(t, answer, extra = {}) {
  const bridge = fakeBridge({
    call: async (method, params) => ({ success: true, data: await answer(method, params) }),
    openPath: async () => '',
    showInFolder: async () => {},
    mediaThumbnail: async () => 'data:image/jpeg;base64,UE9TVEVS',
    ...extra,
  });
  bridge.api.platform = 'darwin';
  t.after(bridge.restore);
  return bridge;
}

const engineCalls = bridge => bridge.calls.filter(c => c[0] === 'call').map(([, method, params]) => [method, params]);

async function settle(times = 6) {
  for (let i = 0; i < times; i++) await tick();
}

/** All the words in a tree of elements. */
function textOf(tree) {
  if (tree == null || typeof tree === 'boolean') return '';
  if (typeof tree === 'string' || typeof tree === 'number') return String(tree);
  if (Array.isArray(tree)) return tree.map(textOf).join('');
  return textOf(tree.props?.children);
}

/** The window and document a viewer needs (focus, Escape) in node. */
const viewerGlobals = fakePage;

test('a file is asked for from its own source: Messages from get_attachment, WhatsApp from get_whatsapp_attachment', async (t) => {
  const bridge = mediaBridge(t, () => ({ path: '/tmp/openextract-messages-1-a/u/5/Lease.pdf', openable: true }));
  const { R, mount } = hooksRuntime();
  const { useOpener } = loadTs(MEDIA, { stubs: { react: R } });
  await mount(() => useOpener('u', 5, 'messages'), {}).out.open();
  await mount(() => useOpener('u', 5, 'whatsapp'), {}).out.open();
  await mount(() => useOpener('u', 5), {}).out.open();
  assert.deepEqual(engineCalls(bridge).map(([m]) => m), ['get_attachment', 'get_whatsapp_attachment', 'get_whatsapp_attachment'],
    'the same id goes to each source separately; the default is WhatsApp, as before');
  assert.ok(engineCalls(bridge).every(([, p]) => p.as_file === true && p.attachment_id === 5));
});

test('a Messages photo loads as the thumbnail the engine makes, then full size only in the viewer, each kept by source', async (t) => {
  const bridge = mediaBridge(t, (method, p) => (p.thumbnail
    ? { data: JPEG, mime_type: 'image/jpeg', width: 3024, height: 4032 }
    : { data: Buffer.from(`full ${method}`).toString('base64'), mime_type: 'image/jpeg' }));
  viewerGlobals(t);
  const { R, mount } = hooksRuntime();
  const { Picture, Viewer } = loadTs(MEDIA, { stubs: { react: R }, expose: ['Picture'] });
  const props = { source: 'messages', udid: 'u', attachment: photo(5), kind: 'image', onColour: false, tile: false };
  const bubble = mount(Picture, props);
  await settle();
  const img = find(bubble.rerender(), el => el.type === 'img');
  assert.equal(img?.props.src, `data:image/jpeg;base64,${JPEG}`);
  assert.deepEqual(engineCalls(bridge), [['get_attachment', { udid: 'u', attachment_id: 5, thumbnail: true }]]);
  const button = find(bubble.out, el => el.type === 'button');
  assert.deepEqual(button.props.style, { width: 220, height: 220 }, 'a fixed box before the shape is known, so the chat doesn\'t move');

  // Drawn again (scrolled back, chat reopened): the thumbnail is kept, and the box now has the photo's shape
  const again = mount(Picture, props);
  await settle();
  assert.equal(engineCalls(bridge).length, 1, 'not asked again');
  assert.deepEqual(find(again.out, el => el.type === 'button').props.style, { width: 192, height: 256 });

  // The viewer shows the kept thumbnail at once, then asks for the full photo
  const viewer = mount(Viewer, { source: 'messages', udid: 'u', attachment: photo(5), label: 'Photo', onClose: () => {} });
  assert.equal(find(viewer.out, el => el.type === 'img')?.props.src, `data:image/jpeg;base64,${JPEG}`);
  await settle();
  assert.equal(find(viewer.rerender(), el => el.type === 'img')?.props.src, `data:image/jpeg;base64,${Buffer.from('full get_attachment').toString('base64')}`);
  // WhatsApp's file 5 is somebody else's: not served from Messages' cache
  const wa = mount(Viewer, { source: 'whatsapp', udid: 'u', attachment: photo(5), label: 'Photo', onClose: () => {} });
  await settle();
  assert.equal(find(wa.rerender(), el => el.type === 'img')?.props.src, `data:image/jpeg;base64,${Buffer.from('full get_whatsapp_attachment').toString('base64')}`);
  assert.deepEqual(engineCalls(bridge).map(([m, p]) => `${m}${p.thumbnail ? ' thumbnail' : ''}`),
    ['get_attachment thumbnail', 'get_attachment', 'get_whatsapp_attachment']);
});

test('a WhatsApp photo\'s thumbnail is made from the photo, not WhatsApp\'s small stored one; videos and stickers keep theirs', async (t) => {
  const bridge = mediaBridge(t, (_m, p) => (p.thumbnail
    ? { data: JPEG, mime_type: 'image/jpeg', ...(p.from_photo ? { width: 1600, height: 1200 } : {}) }
    : { data: Buffer.from('full').toString('base64'), mime_type: 'image/jpeg' }));
  const { R, mount } = hooksRuntime();
  const { Picture } = loadTs(MEDIA, { stubs: { react: R }, expose: ['Picture'] });
  const wa = (id, extra) => photo(id, { filename: `Media/x/${id}.jpg`, ...extra });
  const shown = (props) => mount(Picture, { source: 'whatsapp', udid: 'u', onColour: false, tile: false, ...props });
  // With a stored thumbnail, and without one (no reason to load the whole photo into the chat)
  const stored = shown({ attachment: wa(11, { thumbnail_path: 'Media/x/11.thumb' }), kind: 'image' });
  const bare = shown({ attachment: wa(12), kind: 'image' });
  // A sticker keeps WhatsApp's stored one: a JPEG made of it would lose its see-through background
  const sticker = shown({ attachment: wa(13, { mime_type: 'image/webp', thumbnail_path: 'Media/x/13.thumb' }), kind: 'sticker' });
  await settle(12);
  for (const tile of [stored, bare, sticker]) assert.equal(find(tile.rerender(), el => el.type === 'img')?.props.src, `data:image/jpeg;base64,${JPEG}`);
  assert.deepEqual(engineCalls(bridge).map(([m, p]) => [m, p.attachment_id, !!p.thumbnail, !!p.from_photo]),
    [['get_whatsapp_attachment', 11, true, true], ['get_whatsapp_attachment', 12, true, true],
      ['get_whatsapp_attachment', 13, true, false]]);
});

test('a Messages file the engine has no thumbnail for is shown from the file itself; a missing one says so', async (t) => {
  const bridge = mediaBridge(t, (_m, p) => (p.attachment_id === 9
    ? { error: "This file isn't in the backup", empty_reason: 'not_in_backup' }
    : p.thumbnail ? { no_thumbnail: true, mime_type: 'image/gif', filename: 'a.gif', size: 10 } : { data: JPEG, mime_type: 'image/gif' }));
  const { R, mount } = hooksRuntime();
  const { Picture } = loadTs(MEDIA, { stubs: { react: R }, expose: ['Picture'] });
  const gif = mount(Picture, { source: 'messages', udid: 'u', attachment: photo(8, { mime_type: 'image/gif' }), kind: 'image', onColour: false, tile: false });
  await settle();
  assert.equal(find(gif.rerender(), el => el.type === 'img')?.props.src, `data:image/gif;base64,${JPEG}`);
  const gone = mount(Picture, { source: 'messages', udid: 'u', attachment: photo(9), kind: 'image', onColour: false, tile: false });
  await settle();
  const missing = gone.rerender();
  assert.equal(missing.props.kind, 'image', 'the Missing note, not an empty box');
  assert.deepEqual(engineCalls(bridge).map(([, p]) => [p.attachment_id, !!p.thumbnail]), [[8, true], [8, false], [9, true]],
    'a file not in the backup isn\'t asked for again in full');
});

test('a file the engine says isn\'t in the backup is never asked for', (t) => {
  const bridge = mediaBridge(t, () => assert.fail('nothing should be asked'));
  const { default: MediaAttachment } = loadTs(MEDIA);
  const html = renderToStaticMarkup(createElement(MediaAttachment, {
    source: 'messages', udid: 'u', isMine: false, messageType: 'attachment', attachment: photo(4, { available: false }),
  }));
  assert.match(html, /Photo not in this backup/);
  const tile = renderToStaticMarkup(createElement(MediaAttachment, {
    source: 'messages', size: 'tile', udid: 'u', isMine: true, messageType: 'attachment', attachment: video(4, { available: false }),
  }));
  assert.match(tile, /Not in backup/);
  assert.match(tile, /aria-label="Video not in this backup"/);
  assert.deepEqual(bridge.calls, []);
});

test('a video without a stored thumbnail gets a poster from a copy, one copy at a time, only for tiles still on screen', async (t) => {
  const copying = [];
  const bridge = mediaBridge(t, (_m, p) => new Promise(resolve => copying.push(() => resolve({ path: `/tmp/openextract-messages-1-a/u/${p.attachment_id}/IMG.MOV`, openable: true }))));
  const { R, mount } = hooksRuntime();
  const { VideoTile } = loadTs(MEDIA, { stubs: { react: R }, expose: ['VideoTile'] });
  const tile = id => mount(VideoTile, { source: 'messages', udid: 'u', attachment: video(id), kind: 'video', onColour: false, tile: false });
  const first = tile(1);
  const second = tile(2);
  const third = tile(3);
  await settle();
  assert.equal(copying.length, 1, 'one copy at a time');
  second.unmount(); // scrolled away (another chat opened) before its turn
  copying.shift()();
  await settle();
  assert.equal(find(first.rerender(), el => el.type === 'img')?.props.src, 'data:image/jpeg;base64,UE9TVEVS');
  assert.equal(copying.length, 1);
  copying.shift()();
  await settle();
  assert.equal(find(third.rerender(), el => el.type === 'img')?.props.src, 'data:image/jpeg;base64,UE9TVEVS');
  assert.deepEqual(engineCalls(bridge).map(([m, p]) => [m, p.attachment_id, p.as_file]), [['get_attachment', 1, true], ['get_attachment', 3, true]],
    'the tile that left before its turn was never copied');
  assert.deepEqual(bridge.calls.filter(c => c[0] === 'mediaThumbnail').map(c => c.slice(1)),
    [['/tmp/openextract-messages-1-a/u/1/IMG.MOV', 480], ['/tmp/openextract-messages-1-a/u/3/IMG.MOV', 480]]);
  // Kept: drawn again, it isn't copied again
  tile(1);
  await settle();
  assert.equal(engineCalls(bridge).length, 2);
});

test('no copy for a poster of a very big video, on Linux, or when WhatsApp stored a thumbnail', async (t) => {
  const bridge = mediaBridge(t, (_m, p) => (p.thumbnail ? { data: JPEG, mime_type: 'image/jpeg' } : { path: '/tmp/x.mov' }));
  const { R, mount } = hooksRuntime();
  const { VideoTile } = loadTs(MEDIA, { stubs: { react: R }, expose: ['VideoTile'] });
  mount(VideoTile, { source: 'messages', udid: 'u', attachment: video(1, { total_bytes: 400_000_000 }), kind: 'video', onColour: false, tile: false });
  const stored = mount(VideoTile, { source: 'whatsapp', udid: 'u', attachment: video(2, { thumbnail_path: 'Media/x.thumb', total_bytes: null }), kind: 'video', onColour: false, tile: false });
  await settle();
  assert.equal(find(stored.rerender(), el => el.type === 'img')?.props.src, `data:image/jpeg;base64,${JPEG}`);
  bridge.api.platform = 'linux';
  mount(VideoTile, { source: 'messages', udid: 'u', attachment: video(3), kind: 'video', onColour: false, tile: false });
  await settle();
  assert.deepEqual(engineCalls(bridge), [['get_whatsapp_attachment', { udid: 'u', attachment_id: 2, thumbnail: true }]]);
  assert.equal(bridge.calls.filter(c => c[0] === 'mediaThumbnail').length, 0);
});

test('a video plays in the app from its copy; one that can\'t play here offers another app', async (t) => {
  const copy = '/private/var/folders/T/openextract-messages-1-a/u/7/Clip #7.MOV';
  const bridge = mediaBridge(t, () => ({ path: copy, openable: true }));
  viewerGlobals(t);
  const { R, mount } = hooksRuntime();
  const { VideoViewer } = loadTs(MEDIA, { stubs: { react: R } });
  const viewer = mount(VideoViewer, { source: 'messages', udid: 'u', attachment: video(7), label: 'Video', onClose: () => {} });
  assert.match(textOf(viewer.out), /Getting the video ready…/, 'the copy can take a moment for a long video');
  await settle();
  const player = find(viewer.rerender(), el => el.type === 'video');
  assert.equal(player?.props.src, 'local-media://media/private/var/folders/T/openextract-messages-1-a/u/7/Clip%20%237.MOV');
  assert.equal(player.props.autoPlay, true);
  assert.equal(player.props.controls, true);
  assert.deepEqual(engineCalls(bridge), [['get_attachment', { udid: 'u', attachment_id: 7, as_file: true }]]);

  player.props.onError(); // a codec this computer doesn't have
  const out = viewer.rerender();
  assert.equal(find(out, el => el.type === 'video'), null);
  assert.match(textOf(out), /This video can't play here. Open it in another app to watch it./);
  const other = find(out, el => el.type === 'button' && textOf(el).includes('Open in another app'));
  await other.props.onClick();
  assert.deepEqual(bridge.calls.filter(c => c[0] === 'openPath').map(c => c[1]), [copy]);
});

test('an opened picture is saved from there; another app is offered only for what can\'t be shown', async (t) => {
  let picture = { data: JPEG, mime_type: 'image/jpeg' }, saved = { exported: 1, already_there: 0, not_in_backup: 0, errors: 0, folder: '/d/Tom media' };
  const bridge = mediaBridge(t, m => (m === 'save_chat_media' ? saved : picture));
  bridge.api.saveFolder = async () => '/d';
  viewerGlobals(t);
  const { R, mount } = hooksRuntime(), mounted = [];
  const save = { useSaveAction: () => ({ busy: false, run: fn => fn().catch(() => {}) }) };
  const { Viewer, VideoViewer, ChatOfFiles } = loadTs(MEDIA, { stubs: { react: R, '../../hooks/useSaveAction': save } });
  const open = async (Kind, id) => {
    const viewer = mount(Kind, { source: 'messages', udid: 'u', attachment: Kind === Viewer ? photo(id) : video(id), label: 'Photo', onClose() {} });
    mounted.push(viewer);
    await settle();
    const buttons = () => { const all = []; find(viewer.rerender(), el => { if (el.type === 'button' && textOf(el)) all.push([textOf(el), el.props]); return false; }); return new Map(all); };
    return { viewer, buttons, says: () => textOf(find(viewer.rerender(), el => el.props?.role === 'status')) };
  };
  ChatOfFiles.value = { chat_id: 4, name: 'Tom' };
  const shown = await open(Viewer, 5);
  assert.deepEqual([...shown.buttons().keys()], ['Save']);
  shown.buttons().get('Save').onClick();
  await settle();
  assert.deepEqual(engineCalls(bridge).at(-1), ['save_chat_media', { udid: 'u', source: 'messages', chat_id: 4, output_dir: '/d', chat_name: 'Tom', attachment_ids: [5] }]);
  assert.equal(shown.says(), 'Saved 1 file from Tom', 'the notice is behind it');
  saved = { ...saved, error: 'The disk is full' };
  shown.buttons().get('Save').onClick();
  await settle();
  assert.equal(shown.says(), "Couldn't save it: The disk is full");

  picture = { error: 'Unknown kind of picture' };
  assert.deepEqual([...(await open(Viewer, 6)).buttons().keys()], ['Open in another app', 'Save']);
  const film = await open(VideoViewer, 7);
  assert.deepEqual([...film.buttons().keys()], ['Open in another app', 'Save']);
  picture = { path: '/tmp/a.MOV' };
  const playing = await open(VideoViewer, 8);
  assert.deepEqual([...playing.buttons().keys()], ['Save']);
  find(playing.viewer.out, el => el.type === 'video').props.onError();
  assert.deepEqual([...playing.buttons().keys()], ['Open in another app', 'Save'], 'this computer can\'t play it');

  // Somewhere that doesn't say which chat it's from, there's no Save
  ChatOfFiles.value = null;
  picture = { data: JPEG, mime_type: 'image/jpeg' };
  assert.deepEqual([...(await open(Viewer, 9)).buttons().keys()], ['Open in another app']);
  for (const viewer of mounted) viewer.unmount();
  await tick();
});

test('the payment step over an opened picture has the keys: Escape is not for the picture under it', (t) => {
  t.after(fakeBridge({ call: () => new Promise(() => {}) }).restore);
  const page = fakePage(t), { R, mount } = hooksRuntime();
  const focus = loadTs('src/lib/focus.ts');
  const { Viewer } = loadTs(MEDIA, { stubs: { react: R, '../shared/Dialog': loadTs('src/components/shared/Dialog.tsx', { stubs: { react: R, '../../lib/focus': focus } }), '../../lib/focus': focus } });
  const closed = [];
  const viewer = mount(Viewer, { source: 'messages', udid: 'u', attachment: photo(5), label: 'Photo', onClose: () => closed.push('picture') });
  const step = page.body.add(page.el('div', { tabindex: -1 }, page.el('button')));
  const gone = focus.openOnTop(step, []);
  assert.equal(page.press('Escape'), false);
  assert.deepEqual(closed, []);
  gone();
  page.press('Escape');
  assert.deepEqual(closed, ['picture']);
  viewer.unmount();
  const above = file => Math.max(...[...readFileSync(file, 'utf-8').matchAll(/z-\[(\d+)\]/g)].map(m => Number(m[1])));
  assert.ok(above('src/components/shared/PriceStepHost.tsx') > above('src/components/explore/MediaAttachment.tsx'), 'and it can be seen');
});

test('on a card a file is a small square, and clicking it (or Enter on it) doesn\'t open the card; Escape still closes its viewer', () => {
  const { default: MediaAttachment } = loadTs(MEDIA);
  const html = renderToStaticMarkup(createElement(MediaAttachment, {
    source: 'messages', size: 'tile', udid: 'u', isMine: true, messageType: 'attachment', attachment: photo(3),
  }));
  assert.match(html, /style="width:72px;height:72px"/);
  assert.doesNotMatch(html, /text-white/, 'a card has no bubble colour behind it');
  const wrapper = MediaAttachment({ source: 'messages', size: 'tile', udid: 'u', isMine: false, messageType: 'attachment', attachment: photo(3) });
  const stopped = [];
  const event = key => ({ key, stopPropagation: () => stopped.push(key ?? 'click') });
  wrapper.props.onClick(event());
  wrapper.props.onKeyDown(event('Enter'));
  wrapper.props.onKeyDown(event(' '));
  wrapper.props.onKeyDown(event('Escape'));
  assert.deepEqual(stopped, ['click', 'Enter', ' ']);
  // In a chat bubble there's no wrapper: the file is the bubble's own
  const bubble = MediaAttachment({ source: 'messages', udid: 'u', isMine: false, messageType: 'attachment', attachment: photo(3) });
  assert.equal(bubble.props.onClick, undefined);
});

test('Messages voice messages, stickers and documents look like what they are', () => {
  const { default: MediaAttachment } = loadTs(MEDIA);
  const draw = (attachment, messageType = 'attachment', size = 'bubble') =>
    renderToStaticMarkup(createElement(MediaAttachment, { source: 'messages', size, udid: 'u', isMine: false, messageType, attachment }));
  const caf = { attachment_id: 1, filename: '~/Library/SMS/Attachments/a/1/Audio Message.caf', mime_type: 'audio/x-caf', transfer_name: 'Audio Message.caf', total_bytes: 9000 };
  assert.match(draw(caf, 'audio'), /Play voice message/);
  assert.match(draw({ ...caf, filename: 'x/Song.mp3', mime_type: 'audio/mpeg', transfer_name: 'Song.mp3' }), /Play audio/);
  assert.match(draw(photo(2, { is_sticker: true, mime_type: 'image/png', transfer_name: 'sticker.png' })), /style="width:128px;height:128px"/);
  const pdf = draw({ attachment_id: 3, filename: 'x/Lease.pdf', mime_type: 'application/pdf', transfer_name: 'Lease.pdf', total_bytes: 52_000 });
  assert.match(pdf, /Lease<\/span><span class="flex-shrink-0">\.pdf<\/span>/);
  assert.match(pdf, /PDF file · 51 KB/);
  assert.match(draw({ attachment_id: 3, filename: 'x/Lease.pdf', mime_type: 'application/pdf', transfer_name: 'Lease.pdf' }, 'attachment', 'tile'), />PDF</);
});

test('useNearScreen waits for the element to come near its scrolling pane, then stays true', (t) => {
  const made = [];
  const had = 'IntersectionObserver' in globalThis;
  globalThis.IntersectionObserver = class {
    constructor(cb, options) { Object.assign(this, { cb, options, watched: [], disconnected: false }); made.push(this); }
    observe(el) { this.watched.push(el); }
    disconnect() { this.disconnected = true; }
  };
  t.after(() => { if (!had) delete globalThis.IntersectionObserver; });
  const { R, mount } = hooksRuntime();
  const { useNearScreen } = loadTs('src/hooks/useNearScreen.ts', { stubs: { react: R } });
  const pane = { name: 'pane' };
  const asked = [];
  const ref = { current: { closest: sel => { asked.push(sel); return pane; } } };
  const probe = mount(() => useNearScreen(ref, 600), {});
  assert.equal(probe.out, false);
  assert.deepEqual(asked, ['[data-scroll-root],[data-thread-scroll]']);
  assert.equal(made[0].options.root, pane);
  assert.equal(made[0].options.rootMargin, '600px 0px');
  assert.deepEqual(made[0].watched, [ref.current]);
  made[0].cb([{ isIntersecting: false }]);
  assert.equal(probe.rerender(), false);
  made[0].cb([{ isIntersecting: true }]);
  assert.equal(probe.rerender(), true);
  assert.equal(made[0].disconnected, true, 'one look is enough');
  assert.equal(made.length, 1, 'no new watcher once near');

  // The default look-ahead, and no pane: the window
  const free = { current: { closest: () => null } };
  mount(() => useNearScreen(free), {});
  assert.equal(made[1].options.rootMargin, '800px 0px');
  assert.equal(made[1].options.root, null);
});

test('useInView says whether the element is near its pane right now, and keeps watching while it is drawn', (t) => {
  const made = fakeObservers(t);
  const { R, mount } = hooksRuntime();
  const { useInView } = loadTs('src/hooks/useNearScreen.ts', { stubs: { react: R } });
  const pane = { name: 'pane' };
  const asked = [];
  const ref = { current: { closest: sel => { asked.push(sel); return pane; } } };
  const probe = mount(() => useInView(ref, 600), {});
  assert.equal(probe.out, false, 'not near until the browser says so');
  assert.deepEqual(asked, ['[data-scroll-root],[data-thread-scroll]']);
  assert.equal(made[0].options.root, pane);
  assert.equal(made[0].options.rootMargin, '600px 0px');
  assert.deepEqual(made[0].watched, [ref.current]);
  made[0].cb([{ isIntersecting: true }]);
  assert.equal(probe.rerender(), true);
  made[0].cb([{ isIntersecting: false }]);
  assert.equal(probe.rerender(), false, 'scrolled away again: no longer near');
  made[0].cb([{ isIntersecting: false }, { isIntersecting: true }]);
  assert.equal(probe.rerender(), true, 'of several answers at once, the latest counts');
  made[0].cb([{ isIntersecting: true }, { isIntersecting: false }]);
  assert.equal(probe.rerender(), false);
  assert.equal(made[0].disconnected, false, 'still watching: a card scrolled past stays drawn');
  assert.equal(made.length, 1, 'one watcher for as long as it is drawn');
  probe.unmount();
  assert.equal(made[0].disconnected, true, 'let go when the element goes');

  // The default look-ahead, and no pane: the window
  mount(() => useInView({ current: { closest: () => null } }), {});
  assert.equal(made[1].options.rootMargin, '800px 0px');
  assert.equal(made[1].options.root, null);
});

test('useNearScreen and useInView are true at once where IntersectionObserver is missing', () => {
  assert.equal(typeof IntersectionObserver, 'undefined', 'node has none (the tests above put their fakes back)');
  const { R, mount } = hooksRuntime();
  const { useNearScreen, useInView } = loadTs('src/hooks/useNearScreen.ts', { stubs: { react: R } });
  assert.equal(mount(() => useNearScreen({ current: null }), {}).out, true);
  assert.equal(mount(() => useInView({ current: null }), {}).out, true);
});

// ── Pictures wait their turn, two at a time ──────────────────────────────────
// The engine answers one call at a time and an iPhone photo's thumbnail can take it a
// second, so the tiles' pictures queue in the renderer: two with the engine at once,
// tiles that go (or scroll out of the look-ahead) leave the line unsent, a picture
// already read shows at once, and a photo opened full size skips the line.

/** An engine whose answers wait until the test gives them; `answer(id)` gives photo `id`'s. */
function waitingEngine(t) {
  const asked = [];
  const bridge = mediaBridge(t, (_m, p) => new Promise(resolve => asked.push({ p, resolve })));
  const answer = id => {
    const call = asked.find(a => a.p.attachment_id === id && !a.answered);
    call.answered = true;
    call.resolve(call.p.as_file
      ? { path: `/tmp/openextract-messages-1-a/u/${id}/IMG_${id}.MOV`, openable: true }
      : { data: JPEG, mime_type: 'image/jpeg', width: 40, height: 30 });
  };
  const sent = () => engineCalls(bridge).map(([, p]) => `${p.attachment_id} ${p.thumbnail ? 'thumb' : p.as_file ? 'copy' : 'full'}`);
  return { bridge, answer, sent };
}

test('pictures go to the engine two at a time; a tile gone before its turn is never asked for; the full-size viewer skips the line', async (t) => {
  const { answer, sent } = waitingEngine(t);
  viewerGlobals(t);
  const { R, mount } = hooksRuntime();
  const { Picture, Viewer } = loadTs(MEDIA, { stubs: { react: R }, expose: ['Picture'] });
  const tile = id => mount(Picture, { source: 'messages', udid: 'u', attachment: photo(id), kind: 'image', onColour: false, tile: true });
  const tiles = [1, 2, 3, 4, 5, 5].map(tile);
  await settle();
  assert.deepEqual(sent(), ['1 thumb', '2 thumb'], 'two with the engine at once, the rest wait their turn');

  tiles[2].unmount(); // another person opened, or flicked past, before its turn
  // A photo clicked to see full size goes straight to the engine, ahead of the waiting thumbnails
  mount(Viewer, { source: 'messages', udid: 'u', attachment: photo(9), label: 'Photo', onClose: () => {} });
  assert.deepEqual(sent(), ['1 thumb', '2 thumb', '9 full']);

  answer(1);
  await settle();
  assert.deepEqual(sent(), ['1 thumb', '2 thumb', '9 full', '4 thumb'], "photo 3's tile went: it left the line unsent");
  assert.equal(find(tiles[0].rerender(), el => el.type === 'img')?.props.src, `data:image/jpeg;base64,${JPEG}`);
  answer(2);
  await settle();
  assert.deepEqual(sent().slice(4), ['5 thumb'], 'two tiles showing one photo share its turn');
  answer(4);
  answer(5);
  await settle();
  assert.equal(find(tiles[4].rerender(), el => el.type === 'img')?.props.src, `data:image/jpeg;base64,${JPEG}`);
  assert.equal(find(tiles[5].rerender(), el => el.type === 'img')?.props.src, `data:image/jpeg;base64,${JPEG}`);

  // Drawn again (scrolled back, the person opened again): shown at once, no wait and no call
  const again = tile(1);
  assert.equal(find(again.out, el => el.type === 'img')?.props.src, `data:image/jpeg;base64,${JPEG}`);
  // Photo 3, drawn again, joins the line now
  tile(3);
  await settle();
  assert.deepEqual(sent().slice(5), ['3 thumb']);
});

test("a picture whose tile scrolls out of the look-ahead before its turn leaves the line, and joins it again when it's back", async (t) => {
  const seen = fakeObservers(t);
  const { answer, sent } = waitingEngine(t);
  const { R, mount } = hooksRuntime();
  const { Picture } = loadTs(MEDIA, { stubs: { react: R }, expose: ['Picture'] });
  const tiles = [1, 2, 3, 4].map(id => {
    const tile = mount(Picture, { source: 'messages', udid: 'u', attachment: photo(id), kind: 'image', onColour: false, tile: true });
    return { tile, io: seen[seen.length - 1] };
  });
  const scroll = (i, near) => { tiles[i].io.cb([{ isIntersecting: near }]); return tiles[i].tile.rerender(); };
  await settle();
  assert.deepEqual(sent(), [], 'nothing asked for before the tiles come near the screen');

  [0, 1, 2, 3].forEach(i => scroll(i, true));
  await settle();
  assert.deepEqual(sent(), ['1 thumb', '2 thumb']);
  scroll(2, false); // flicked past while it waited
  answer(1);
  await settle();
  assert.deepEqual(sent(), ['1 thumb', '2 thumb', '4 thumb'], 'the tile that left the look-ahead was skipped');
  scroll(2, true); // scrolled back
  answer(2);
  await settle();
  assert.deepEqual(sent(), ['1 thumb', '2 thumb', '4 thumb', '3 thumb'], 'back near the screen, it joined the end of the line');
  answer(4);
  answer(3);
  await settle();

  // A tile that has its picture keeps it while it scrolls away and back: no second call
  scroll(0, false);
  const back = scroll(0, true);
  await settle();
  assert.equal(find(back, el => el.type === 'img')?.props.src, `data:image/jpeg;base64,${JPEG}`);
  assert.equal(sent().length, 4);
  assert.equal(find(scroll(2, true), el => el.type === 'img')?.props.src, `data:image/jpeg;base64,${JPEG}`);
});

test('a video poster is copied only while its tile is on or near the screen, checked again right before each copy, and kept once made', async (t) => {
  const seen = fakeObservers(t);
  const { bridge, answer, sent } = waitingEngine(t);
  const { R, mount } = hooksRuntime();
  const { VideoTile } = loadTs(MEDIA, { stubs: { react: R }, expose: ['VideoTile'] });
  const draw = id => {
    const tile = mount(VideoTile, { source: 'messages', udid: 'u', attachment: video(id), kind: 'video', onColour: false, tile: true });
    return { tile, io: seen[seen.length - 1] };
  };
  const tiles = [1, 2, 3].map(draw);
  const scroll = (i, near) => { tiles[i].io.cb([{ isIntersecting: near }]); return tiles[i].tile.rerender(); };
  const POSTER = 'data:image/jpeg;base64,UE9TVEVS';
  await settle();
  assert.deepEqual(sent(), [], 'no copy for tiles that have never been near the screen');

  [0, 1, 2].forEach(i => scroll(i, true));
  await settle();
  assert.deepEqual(sent(), ['1 copy'], 'one copy at a time');
  scroll(1, false); // scrolled past while it waited its turn (the card stays drawn)
  answer(1);
  await settle();
  assert.deepEqual(sent(), ['1 copy', '3 copy'], 'when its turn came the tile was off screen: not copied');
  assert.equal(find(scroll(0, true), el => el.type === 'img')?.props.src, POSTER);

  scroll(1, true); // scrolled back: it asks again
  answer(3);
  await settle();
  assert.deepEqual(sent(), ['1 copy', '3 copy', '2 copy']);
  answer(2);
  await settle();
  assert.equal(find(tiles[1].tile.rerender(), el => el.type === 'img')?.props.src, POSTER);

  // Made posters are kept: scrolled away and back, or drawn again, nothing is copied again
  scroll(0, false);
  scroll(0, true);
  const again = draw(1);
  assert.equal(find(again.tile.out, el => el.type === 'img')?.props.src, POSTER, 'shown at once');
  again.io.cb([{ isIntersecting: true }]);
  again.tile.rerender();
  await settle();
  assert.deepEqual(sent(), ['1 copy', '3 copy', '2 copy']);
  assert.equal(bridge.calls.filter(c => c[0] === 'mediaThumbnail').length, 3);
});

test('no poster copy for a video of unknown size or over 50 MB; playing one is still a click away', async (t) => {
  const bridge = mediaBridge(t, (_m, p) => ({ path: `/tmp/openextract-messages-1-a/u/${p.attachment_id}/IMG.MOV`, openable: true }));
  const { R, mount } = hooksRuntime();
  const { VideoTile, VideoViewer } = loadTs(MEDIA, { stubs: { react: R }, expose: ['VideoTile'] });
  const draw = (id, size) => mount(VideoTile, { source: 'messages', udid: 'u', attachment: video(id, { total_bytes: size }), kind: 'video', onColour: false, tile: false });
  const unknown = draw(1, null);
  draw(2, undefined);
  draw(3, 0);
  draw(4, 50 * 1024 * 1024 + 1);
  await settle();
  assert.deepEqual(engineCalls(bridge), [], 'nothing copied out of the backup');
  draw(5, 50 * 1024 * 1024);
  await settle();
  assert.deepEqual(engineCalls(bridge), [['get_attachment', { udid: 'u', attachment_id: 5, as_file: true }]], 'up to 50 MB it is');

  // A click plays the video of unknown size in the app as before (the viewer copies it then)
  find(unknown.out, el => el.type === 'button').props.onClick();
  const viewer = find(unknown.rerender(), el => el.type === VideoViewer);
  assert.equal(viewer?.props.attachment.attachment_id, 1);
});

test('Messages photos, videos and stickers sent on their own sit outside a bubble; text and other files keep it', () => {
  const { default: ChatBubble } = loadTs('src/components/explore/ChatBubble.tsx');
  const seen = [];
  const Attachment = ({ attachment, isMine }) => { seen.push([attachment.attachment_id, isMine]); return createElement('i', null, 'file'); };
  const msg = (id, text, attachments, type = 'attachment') => ({
    message_id: id, text, message_type: type, date: null, is_from_me: true, sender: 'Me', has_attachments: true, is_reaction: false, attachments,
  });
  const draw = m => renderToStaticMarkup(createElement(ChatBubble, { udid: 'u', variant: 'messages', message: m, Attachment }));
  assert.doesNotMatch(draw(msg(1, null, [photo(1), video(2)])), /--bubble-me/, 'photos and videos alone: no bubble');
  assert.match(draw(msg(2, 'Look!', [photo(3)], 'text')), /--bubble-me/, 'with words: in the bubble');
  assert.match(draw(msg(3, null, [{ attachment_id: 4, filename: 'x/Lease.pdf', mime_type: 'application/pdf', transfer_name: 'Lease.pdf' }])), /--bubble-me/);
  assert.deepEqual(seen, [[1, false], [2, false], [3, true], [4, true]], 'outside a bubble a file isn\'t drawn on the bubble\'s colour');
  // Without a source to read from (a recovered message), only the file's name, nothing fetched
  const plain = renderToStaticMarkup(createElement(ChatBubble, { udid: 'u', message: msg(5, 'x', [photo(6, { transfer_name: 'IMG‮gpj.exe' })], 'text') }));
  assert.match(plain, /IMG/);
  assert.doesNotMatch(plain, /‮/, 'without the marks that disguise a name');
});

// ── What screen readers hear ─────────────────────────────────────────────────

test('reaction chips are read out: who reacted with what', () => {
  const { default: ChatBubble } = loadTs('src/components/explore/ChatBubble.tsx');
  const r = (emoji, sender) => ({ emoji, sender, sender_handle: '', is_from_me: false, date: null });
  const html = renderToStaticMarkup(createElement(ChatBubble, {
    udid: 'u', variant: 'whatsapp',
    message: {
      message_id: 1, text: 'See you at 6', message_type: 'text', date: null, is_from_me: false, sender: 'Riley',
      has_attachments: false, is_reaction: false, reactions: [r('❤️', 'Riley'), r('❤️', 'Sam'), r('👍', 'Dana')],
    },
  }));
  assert.match(html, /<span class="sr-only">❤️ from Riley, Sam<\/span>/);
  assert.match(html, /<span class="sr-only">👍 from Dana<\/span>/);
  assert.doesNotMatch(html, /aria-label="❤️/, 'not a label on a plain span, which screen readers skip');
});

// ── Home ─────────────────────────────────────────────────────────────────────

test("the People tile's line says what a person's page holds and fits on the tile", () => {
  const { PEOPLE_LINE } = loadTs('src/components/explore/BackupHome.tsx');
  assert.equal(PEOPLE_LINE, 'Everything with each person');
  // The tile shows about two lines of 16 characters; a longer line is cut off
  assert.ok(PEOPLE_LINE.length <= 32);
});

test('while a viewer is open the Mac\'s window buttons are hidden, and its Close is where they were', async (t) => {
  const shownOrHidden = [];
  const bridge = mediaBridge(t, () => ({ data: JPEG, mime_type: 'image/jpeg' }), { showWindowButtons: v => shownOrHidden.push(v) });
  viewerGlobals(t);
  const { R, mount } = hooksRuntime();
  const { Viewer, VideoViewer } = loadTs(MEDIA, { stubs: { react: R } });
  let closed = 0;
  const viewer = mount(Viewer, { source: 'whatsapp', udid: 'u', attachment: photo(5), label: 'Photo', onClose: () => { closed++; } });
  assert.deepEqual(shownOrHidden, [false], 'the red button would close the window, and the backup with it');
  const close = find(viewer.out, el => el.type === 'button' && el.props['aria-label'] === 'Close');
  assert.match(close.props.className, /\babsolute top-3 left-3\b/, 'top left on a Mac, where the window\'s close was');
  const frame = find(viewer.out, el => el.props?.role === 'dialog');
  assert.match(frame.props.className, /\bno-drag\b/, 'over the title bar, a click is the viewer\'s, not a window drag');
  let stopped = false;
  close.props.onClick({ stopPropagation: () => { stopped = true; } });
  assert.deepEqual({ closed, stopped }, { closed: 1, stopped: true }, 'closed once, not again by the backdrop behind');

  // Stepping from a photo to a video in the Media view: one viewer in place of another, no flash
  viewer.unmount();
  const video = mount(VideoViewer, { source: 'whatsapp', udid: 'u', attachment: photo(6), label: 'Video', onClose: () => {} });
  await settle();
  assert.deepEqual(shownOrHidden, [false]);
  video.unmount();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(shownOrHidden, [false, true], 'shown again once no viewer is open');

  // Elsewhere the window's buttons are outside the app, top right on Windows: Close goes top right
  bridge.api.platform = 'win32';
  const onWindows = mount(Viewer, { source: 'whatsapp', udid: 'u', attachment: photo(5), label: 'Photo', onClose: () => {} });
  assert.match(find(onWindows.out, el => el.type === 'button' && el.props['aria-label'] === 'Close').props.className, /\bright-3\b/);
  onWindows.unmount();
  await new Promise(resolve => setTimeout(resolve, 5));
});

test("the Photos screen's and the Timeline's photo viewer hides the Mac's window buttons too", async (t) => {
  // The same red button sat over this dark viewer (TimelinePhotoLightbox), and closed the backup with the window
  const shownOrHidden = [];
  const bridge = mediaBridge(t, () => ({ data: JPEG, mime_type: 'image/jpeg' }), { showWindowButtons: v => shownOrHidden.push(v) });
  viewerGlobals(t);
  const { R, mount } = hooksRuntime();
  const AmrPlayer = props => ({ type: 'amr-player', props });
  const stubs = { react: { ...R, memo: component => component }, '../voicemail/AmrPlayer': { __esModule: true, default: AmrPlayer } };
  const { TimelinePhotoLightbox } = loadTs('src/components/timeline/TimelineEntryCard.tsx', { stubs });
  let closed = 0;
  const viewer = mount(TimelinePhotoLightbox, { fileHash: 'f1', udid: 'u', filename: 'IMG_0001.JPG', onClose: () => { closed++; } });
  assert.deepEqual(shownOrHidden, [false]);
  const close = find(viewer.out, el => el.type === 'button' && el.props['aria-label'] === 'Close');
  assert.deepEqual([close.props.style.left, close.props.style.right], [16, undefined], 'top left on a Mac, where the window\'s close was');
  const frame = find(viewer.out, el => el.props?.style?.position === 'fixed');
  assert.match(frame.props.className, /\bno-drag\b/, 'its Close is over the title bar: a click there is the viewer\'s, not a window drag');
  let stopped = false;
  close.props.onClick({ stopPropagation: () => { stopped = true; } });
  assert.deepEqual({ closed, stopped }, { closed: 1, stopped: true }, 'closed once, not again by the backdrop behind');
  viewer.unmount();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(shownOrHidden, [false, true], 'shown again once it closes');

  // On Windows the window's buttons are outside the app: Close stays top right
  bridge.api.platform = 'win32';
  const onWindows = mount(TimelinePhotoLightbox, { fileHash: 'f1', udid: 'u', filename: 'IMG_0001.JPG', onClose: () => {} });
  const closeOnWindows = find(onWindows.out, el => el.type === 'button' && el.props['aria-label'] === 'Close');
  assert.deepEqual([closeOnWindows.props.style.left, closeOnWindows.props.style.right], [undefined, 16]);
  onWindows.unmount();
  await new Promise(resolve => setTimeout(resolve, 5));
});

test('a viewer opened from a message view sits above it, and Escape closes only the viewer', async (t) => {
  mediaBridge(t, () => ({ data: JPEG, mime_type: 'image/jpeg' }));
  viewerGlobals(t);
  const listeners = [];
  globalThis.window.addEventListener = (type, fn, capture) => listeners.push({ type, fn, capture });
  const { R, mount } = hooksRuntime();
  const { Viewer } = loadTs(MEDIA, { stubs: { react: R } });
  let closed = 0;
  const viewer = mount(Viewer, { source: 'messages', udid: 'u', attachment: photo(5), label: 'Photo', onClose: () => { closed++; } });
  await settle();
  const frame = find(viewer.rerender(), el => el.props?.role === 'dialog');
  assert.match(frame.props.className, /z-\[10000\]/, 'above a message view (z-index 9999) it may be opened from');
  const keys = listeners.filter(l => l.type === 'keydown'), press = e => keys.forEach(l => l.fn(e));
  assert.ok(keys.length > 0 && keys.every(l => l.capture), 'heard before the message view underneath');
  let prevented = false, stopped = false;
  press({ key: 'Escape', preventDefault: () => { prevented = true; }, stopPropagation: () => { stopped = true; } });
  assert.deepEqual({ closed, prevented, stopped }, { closed: 1, prevented: true, stopped: true },
    'the message view behind ignores an Escape the viewer took (it checks defaultPrevented)');
  press({ key: 'a', preventDefault: () => assert.fail('other keys pass'), stopPropagation: () => assert.fail('other keys pass') });
  assert.equal(closed, 1);
});
