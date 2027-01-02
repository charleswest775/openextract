// Tests for the two ends of an open chat, in Messages and WhatsApp (MessageExplorer.tsx, ChatThread.tsx).
// Home went only to the first of the messages loaded, 200 at a time: 179 presses in a chat of 35,000. It
// goes to the chat's own first message now, and End to its last, each by reading that one page. And the
// "Load older messages" line, which took the keyboard with it when it went, is there only to try again.
// Keys in the real app: scripts/e2e/suites/thread.mjs and go-to-date.mjs.
// Run with: node --test scripts/chat-ends.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { fakeBridge, loadTs } from './test-helpers/load-ts.mjs';
import { find, hooksRuntime, settle, textOf } from './test-helpers/hooks-runtime.mjs';

const MANY = 35_000;
const CHATS = [1, 2].map(chat_id => ({
  chat_id, chat_identifier: `+1503555010${chat_id}`, display_name: `Ana ${chat_id}`, service: 'iMessage', message_count: MANY, last_message_date: '2026-08-30T02:22:34+00:00', last_message_preview: '', is_group: false,
}));
/** Message 1 is the oldest of a chat's; the engine's offsets count back from the newest. */
const said = id => ({ message_id: id, text: `message ${id}`, date: new Date(Date.UTC(2016, 0, 1, 0, id * 150)).toISOString(), is_from_me: id % 2 === 0, sender: '', message_type: 'text', has_attachments: false, is_reaction: false });

/** Messages or WhatsApp on the first of two long chats, and what it asked the engine for. */
async function screen(t, whatsapp) {
  const engine = { asked: [], broken: null, total: MANY };
  const bridge = fakeBridge({ call: async (method, params) => {
    if (/^list_/.test(method)) return { success: true, data: { conversations: CHATS } };
    if (/^count_/.test(method)) return { success: true, data: { counts: { 1: engine.total, 2: 0 } } };
    engine.asked.push([params.offset, params.limit]);
    if (engine.broken) return { success: false, error: engine.broken };
    const end = engine.total - params.offset, start = Math.max(0, end - params.limit);
    return { success: true, data: { messages: Array.from({ length: end - start }, (_, i) => said(start + i + 1)), total: engine.total, next_offset: params.offset + end - start } };
  } });
  t.after(bridge.restore);
  const { R, mount } = hooksRuntime();
  const { default: MessageExplorer, MESSAGES_SOURCE } = loadTs('src/components/explore/MessageExplorer.tsx', { stubs: { react: { ...R, useContext: () => () => {} } } });
  const source = whatsapp ? loadTs('src/components/explore/WhatsAppExplorer.tsx').WHATSAPP_SOURCE : MESSAGES_SOURCE;
  const index = { entries: [], loading: false, loadingTypes: new Set(), errors: {}, slowChats: { message: 0, whatsapp: 0 }, whatsappCap: null };
  const render = mount(MessageExplorer, { udid: 'u', index, query: '', source });
  const done = async () => { for (let i = 0; i < 3; i++) { await settle(); render(); } return render(); };
  const thread = () => find(render(), el => el.props?.onEnd)?.props;
  const loaded = () => { const ids = thread().messages.map(m => m.message_id); return [ids[0], ids.at(-1), ids.length]; };
  await done();
  engine.asked.length = 0;
  return { engine, done, thread, loaded, render };
}

for (const whatsapp of [false, true]) {
  const where = whatsapp ? 'WhatsApp' : 'Messages';

  test(`${where}: Home is the first message of a chat of 35,000, and End the last, with one page read for each`, async t => {
    const { engine, done, thread, loaded } = await screen(t, whatsapp);
    assert.deepEqual(loaded(), [34_801, 35_000, 200], 'opens at the newest');

    thread().onEnd(true);
    assert.deepEqual(loaded(), [34_801, 35_000, 200], "what's there stays until the page has come");
    await done();
    assert.deepEqual(engine.asked, [[34_800, 200]]);
    assert.deepEqual(loaded(), [1, 200, 200]);
    assert.deepEqual([thread().opened.at, thread().hasOlder, thread().hasNewer], ['first', false, true]);

    // Read on from there: what follows, with nothing left out
    thread().onNewer();
    await done();
    assert.deepEqual(loaded(), [1, 400, 400]);

    thread().onEnd(false);
    await done();
    assert.deepEqual(engine.asked.slice(2), [[0, 200]]);
    assert.deepEqual(loaded(), [34_801, 35_000, 200]);
    assert.deepEqual([thread().opened.at, thread().hasOlder, thread().hasNewer], [null, true, false]);
  });

  test(`${where}: an end that can't be read leaves the messages there, and says so where it can be tried again`, async t => {
    const { engine, done, thread, loaded, render } = await screen(t, whatsapp);
    engine.broken = 'disk I/O error';
    thread().onEnd(true);
    await done();
    assert.deepEqual(loaded(), [34_801, 35_000, 200]);
    assert.deepEqual([thread().stopped, thread().opened.at], ['older', 'first'], 'at the first of those loaded, where the words are');
    assert.match(textOf(find(render(), el => el.props?.role === 'alert')), /^Couldn't read more of this *(conversation|chat): *disk I\/O error/);

    engine.broken = null;
    thread().onOlder();
    await done();
    assert.deepEqual(loaded(), [34_601, 35_000, 400]);
    assert.equal(thread().stopped, null);
  });
}

test('with dates under Filter, Home is the first message from them', async t => {
  const { engine, done, thread, loaded, render } = await screen(t, false);
  find(render(), el => el.type === 'button' && textOf(el) === 'Filter').props.onClick();
  engine.total = 1_000;
  find(render(), el => el.props?.onChange && el.props.stacked).props.onChange({ from: '2016-01-01', to: '2016-03-01' });
  await done();
  engine.asked.length = 0;
  thread().onEnd(true);
  await done();
  assert.deepEqual([engine.asked, loaded()], [[[800, 200]], [1, 200, 200]]);
});

test('older messages that bring nothing are the last there are, not asked for over and over', async t => {
  const { engine, done, thread } = await screen(t, false);
  engine.total = 200; // it said 35,000 before
  thread().onOlder();
  await done();
  assert.equal(thread().hasOlder, false);
});

// ── The messages themselves ──

const props = more => ({
  messages: Array.from({ length: 200 }, (_, i) => said(i + 1)), opened: { at: null }, label: 'Messages with Ana', hidden: false, current: null, note: null,
  hasOlder: true, hasNewer: true, onOlder() {}, onNewer() {}, onEnd() {}, stopped: null, onQuoteClick() {}, udid: 'u', query: '', ...more,
});

/** ChatThread with a pane to scroll: no heights but those given. */
function thread(t, more, pane) {
  const had = { window: globalThis.window, Element: globalThis.Element };
  globalThis.window = { innerHeight: 800 };
  globalThis.Element = class { closest() { return null; } };
  t.after(() => Object.assign(globalThis, had));
  const { R, mount } = hooksRuntime();
  const react = { ...R, forwardRef: component => component, useLayoutEffect() {}, useImperativeHandle() {} };
  const { default: ChatThread } = loadTs('src/components/explore/ChatThread.tsx', { stubs: { react } });
  const at = Object.assign(new Element(), { clientHeight: 600, scrollHeight: 9_000, scrollTop: 4_000, contains: () => true, focus() { at.focused = true; }, ...pane });
  const given = props(more), render = mount(p => ChatThread(p, null), given);
  const draw = () => { const out = render(); out.ref.current = at; return out; };
  /** Presses a key in the messages; whether the app took it from the browser. */
  const press = (key, held = {}) => {
    const e = { key, target: at, shiftKey: false, altKey: false, metaKey: false, repeat: false, ...held, preventDefault() { e.taken = true; } };
    draw().props.onKeyDown(e);
    return !!e.taken;
  };
  return { at, draw, press, given };
}

test('Home and End ask for the chat\'s own ends while there is more than what is loaded', t => {
  const went = [];
  const { at, press, given } = thread(t, { onEnd: first => went.push(first ? 'first' : 'last') });
  assert.ok(press('Home') && press('End') && press('Home', { ctrlKey: true }) && press('ArrowUp', { metaKey: true }) && press('ArrowDown', { metaKey: true }));
  assert.deepEqual(went, ['first', 'last', 'first', 'first', 'last']);
  assert.ok(press('Home', { repeat: true }), 'held down');
  assert.equal(went.length, 5, 'asks once');
  assert.equal(at.scrollTop, 4_000, "and doesn't stop at the first of those loaded on the way");

  given.hasOlder = false;
  press('Home');
  assert.deepEqual([went.length, at.scrollTop], [5, 0], 'with the first message loaded, it scrolls there');
  given.hasNewer = false;
  press('End');
  assert.deepEqual([went.length, at.scrollTop], [5, 9_000]);
});

test('the next messages come by themselves when those there are too few to scroll', async t => {
  const asked = [];
  const more = { onOlder: () => asked.push('older'), onNewer: () => asked.push('newer') };
  const few = thread(t, { ...more, hasNewer: false }, { scrollHeight: 300, scrollTop: 0 });
  few.draw();
  await settle();
  assert.deepEqual(asked, ['older']);
  few.draw();
  await settle();
  assert.equal(asked.length, 1, 'not again until some have come');
  few.given.messages = [...few.given.messages];
  few.draw();
  await settle();
  assert.equal(asked.length, 2);

  asked.length = 0;
  thread(t, more).draw(); // plenty both ways
  thread(t, { ...more, stopped: 'older', hasNewer: false }, { scrollTop: 0 }).draw().props.onScroll();
  await settle();
  assert.deepEqual(asked, [], 'nor by itself once one could not be read');
});

test('"Load older messages" and "Load newer messages" are there only when those could not be read', t => {
  const { window: had } = globalThis;
  globalThis.window = { innerHeight: 800 };
  t.after(() => { globalThis.window = had; });
  const { default: ChatThread } = loadTs('src/components/explore/ChatThread.tsx');
  const draw = stopped => renderToStaticMarkup(createElement(ChatThread, props({ stopped }), stopped && 'Could not read more'))
    .match(/data-row|Could not read more|Load \w+ messages/g).filter((word, i, all) => word !== all[i - 1]);
  assert.deepEqual(draw(null), ['data-row']);
  assert.deepEqual(draw('older'), ['Could not read more', 'Load older messages', 'data-row']);
  assert.deepEqual(draw('newer'), ['data-row', 'Could not read more', 'Load newer messages']);
});

test('the button to try again leaves the keyboard with the messages: it goes once it is pressed', t => {
  const asked = [];
  const { at, draw } = thread(t, { stopped: 'older', onOlder: () => asked.push('older') });
  find(draw(), el => el.type === 'button').props.onClick();
  assert.deepEqual([asked, at.focused], [['older'], true]);
});
